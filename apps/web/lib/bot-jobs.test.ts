import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

function fixture() {
  const jobs: any[] = [];
  let seq = 0;
  const collection = { async findOne(query: any) { return jobs.find((row) => Object.entries(query).every(([key, value]) => row[key] === value)) ?? null; },
    async insertOne(row: any) { jobs.push(row); },
    async updateOne(query: any, update: any) { const row = jobs.find((item) => Object.entries(query).every(([key, value]) => item[key] === value)); if (row) Object.assign(row, update.$set); } };
  const source = readFileSync(new URL('./bot-jobs.ts', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '').replace(/export /g, '');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const deliveries: any[] = [];
  const api = new Function('getDb', 'getBot', 'nanoid', 'vectraThread', 'vectraBotFetch', 'vectraBotJson', `${js};return {createBotJob, deliverBotJob, jobResultText, JOB_RESULT_MARKER};`)(
    async () => ({ collection: () => collection }), async (_: unknown, id: string) => ['main', 'github', 'alpha', 'beta'].includes(id) ? { id } : null,
    () => `job-${++seq}`, async (_: unknown, id: string) => `thread-${id}`,
    async (_: unknown, path: string, init: any) => { deliveries.push({path,...JSON.parse(init.body)}); return { ok: true }; },
    async (res: any) => res,
  );
  return { api, jobs, deliveries };
}
const instance = { id: 'instance', userId: 'owner' };

test('delegation records exact sender conversation and sends callback identity', async () => {
  const { api, deliveries } = fixture();
  const { job } = await api.createBotJob(instance, 'alpha', 'research this', 'request-one', { botId: 'main', sessionId: 'private-original' });
  await api.deliverBotJob(instance, job);
  assert.equal(job.senderSessionId, 'private-original');
  assert.equal(job.sessionId, 'thread-alpha');
  assert.equal(deliveries[0].path, '/api/bots/alpha/messages');
  assert.equal(deliveries[0].threadId, 'thread-alpha');
  assert.match(deliveries[0].text, /^\/work/);
});

test('Chief delegates to GitHub with a durable return to the originating conversation', async () => {
  const { api, deliveries } = fixture();
  const { job } = await api.createBotJob(instance, 'github', 'Review issue 12', 'chief-github-1',
    { botId: 'main', sessionId: 'chief-direct-chat' });
  await api.deliverBotJob(instance, job);
  assert.equal(job.recipientBotId,'github');
  assert.equal(job.senderSessionId,'chief-direct-chat');
  assert.equal(deliveries[0].path,'/api/bots/github/messages');
  assert.equal(deliveries[0].threadId,'thread-github');
  assert.match(deliveries[0].text,/Review issue 12/);
});

test('specialist may delegate to Main and duplicate IDs cannot cross origins', async () => {
  const { api, jobs } = fixture();
  const sender = { botId: 'alpha', sessionId: 'alpha-group' };
  const first = await api.createBotJob(instance, 'main', 'synthesize', 'request-two', sender);
  const same = await api.createBotJob(instance, 'main', 'synthesize', 'request-two', sender);
  assert.equal(first.job.id, same.job.id); assert.equal(jobs.length, 1);
  await assert.rejects(api.createBotJob(instance, 'main', 'synthesize', 'request-two', { botId: 'beta', sessionId: 'beta-group' }), /already been used/);
  await assert.rejects(api.createBotJob(instance, 'alpha', 'self loop', 'request-self', sender), /different/);
});

test('job results are marked reports and cannot start with /work', () => {
  const { api } = fixture();
  const plain = api.jobResultText('scout', 'Done looking.');
  const nested = api.jobResultText('scout', '/work /work dig deeper');
  assert.equal(plain.startsWith(api.JOB_RESULT_MARKER), true);
  assert.equal(nested.startsWith('/work'), false);
  assert.match(plain, /Completed task for scout/);
  assert.equal(nested.includes('/work'), false);
  assert.match(nested, /dig deeper/);
});
