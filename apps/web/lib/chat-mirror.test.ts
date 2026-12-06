import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

function load(deps: Record<string, unknown>) {
  let source = readFileSync(new URL('./chat-mirror.ts', import.meta.url), 'utf8');
  source = source.replace(/^import .*;\n/gm, '').replace(/export /g, '');
  const js = ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
  return new Function(...Object.keys(deps), `${js}; return {mirrorMessages,listMirrorMessages,listMirrorFrames,nextMirrorSeq,MirrorInputError,mirrorEnabled};`)(...Object.values(deps));
}

const instance = {id:'instance-a',userId:'user-a',runtime:'supercharge'};

function fixture() {
  const messages = new Map<string, any>();
  const counters = new Map<string, any>();
  const matches = (row:any, query:any) => Object.entries(query).every(([field,value]) =>
    typeof value === 'object' && value !== null && !(value instanceof RegExp)
      ? Object.entries(value).every(([op,v]) => op === '$lt' ? row[field] < v : op === '$gt' ? row[field] > v : true)
      : row[field] === value);
  const messagesCol = {
    async replaceOne(query:any, doc:any, options:any) {
      const key = `${query.instanceId}:${query.threadId}:${query.id}`;
      const existed = messages.has(key);
      if (existed || options?.upsert) messages.set(key, doc);
      return {upsertedId: existed ? null : doc.id};
    },
    find(query:any) {
      const rows = [...messages.values()].filter((row) => matches(row, query));
      return {
        sort(spec:any) {
          const field = Object.keys(spec)[0];
          const dir = spec[field];
          rows.sort((a,b) => (a[field] - b[field]) * dir);
          return {limit(n:number) { return {async toArray() { return rows.slice(0, n); }}; }};
        },
      };
    },
  };
  const countersCol = {
    async findOneAndUpdate(query:any, update:any, options:any) {
      const row = counters.get(query.instanceId) ?? {instanceId: query.instanceId, seq: 0};
      row.seq += update.$inc.seq;
      counters.set(query.instanceId, row);
      return options?.returnDocument === 'after' ? row : null;
    },
  };
  const api = load({getDb: async () => ({collection: (name:string) => name === 'chat_mirror_counters' ? countersCol : messagesCol})});
  return {api, messages};
}

test('mirrorMessages stores frames and upserts by host message id', async () => {
  const {api, messages} = fixture();
  const first = await api.mirrorMessages(instance, [
    {threadId:'t1', id:'m1', kind:'message', role:'user', at:1, payload:{text:'hi'}},
    {threadId:'t1', id:'m2', kind:'message', role:'bot', at:2},
  ]);
  assert.equal(first.stored, 2);
  assert.equal(messages.size, 2);

  // re-emit of m2 (host patch behavior) replaces, does not duplicate
  const second = await api.mirrorMessages(instance, [
    {threadId:'t1', id:'m2', kind:'message', role:'bot', at:2, text:'final'},
  ]);
  assert.equal(second.stored, 0);
  assert.equal(messages.size, 2);
  const seqs = [...messages.values()].map((m:any) => m.seq).sort((a,b) => a-b);
  assert.equal(seqs.length, 2);
  assert.ok(seqs[1] > seqs[0], 'seq must be monotonic');
});

test('mirrorMessages rejects malformed batches', async () => {
  const {api} = fixture();
  await assert.rejects(() => api.mirrorMessages(instance, []), api.MirrorInputError);
  await assert.rejects(() => api.mirrorMessages(instance, 'nope'), api.MirrorInputError);
  await assert.rejects(() => api.mirrorMessages(instance, [{threadId:'t1'}]), api.MirrorInputError);
  const frames = Array.from({length: 201}, () => ({threadId:'t1', id:'x', kind:'message'}));
  await assert.rejects(() => api.mirrorMessages(instance, frames), api.MirrorInputError);
});

test('listMirrorMessages pages newest-first and reports hasMore', async () => {
  const {api} = fixture();
  for (let i = 1; i <= 5; i++) {
    await api.mirrorMessages(instance, [{threadId:'t1', id:`m${i}`, kind:'message', at:i}]);
  }
  const page = await api.listMirrorMessages(instance, 't1', {limit: 3});
  assert.equal(page.messages.length, 3);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.messages.map((m:any) => m.id), ['m5','m4','m3']);
  assert.equal(page.nextBefore, page.messages[page.messages.length-1].seq);

  const older = await api.listMirrorMessages(instance, 't1', {limit: 3, before: page.nextBefore});
  assert.deepEqual(older.messages.map((m:any) => m.id), ['m2','m1']);
  assert.equal(older.hasMore, false);

  const other = await api.listMirrorMessages(instance, 't2', {});
  assert.equal(other.messages.length, 0);
});

test('listMirrorFrames returns everything after a cursor, oldest-first', async () => {
  const {api} = fixture();
  for (let i = 1; i <= 3; i++) {
    await api.mirrorMessages(instance, [{threadId:'t1', id:`m${i}`, kind:'message'}]);
    await api.mirrorMessages(instance, [{threadId:'t2', id:`x${i}`, kind:'message'}]);
  }
  const all = await api.listMirrorFrames(instance, 0);
  assert.equal(all.length, 6);
  const seqs = all.map((m:any) => m.seq);
  assert.deepEqual(seqs, [...seqs].sort((a,b) => a-b));

  const after = await api.listMirrorFrames(instance, seqs[3]);
  assert.equal(after.length, 2);
  assert.ok(after[0].seq > seqs[3]);
});
