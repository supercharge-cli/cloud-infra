import { getDb } from './mongodb';
import type { Instance } from './store';

// The chat mirror is a read model of the sandbox host's chat stream, kept in
// Mongo so apps can browse threads while the sandbox is paused. The host is
// the source of truth; mirrored rows are append-or-replace by host message id.

export type MirrorMessage = {
  instanceId: string;
  threadId: string;
  botId: string;
  id: string;
  kind: string;
  role: string;
  at: number;
  seq: number;
  payload: Record<string, unknown>;
};

const mirrorMessageMax = 512 * 1024;

export function mirrorEnabled(): boolean {
  return Boolean(process.env.MONGODB_URI?.trim() || process.env.MONGO_URI?.trim());
}

async function messagesCollection() {
  const db = await getDb();
  return db.collection<MirrorMessage>('chat_mirror_messages');
}

// nextMirrorSeq hands out a per-instance, monotonically increasing frame
// number so clients can resume a mirror tail with ?since=<seq>.
export async function nextMirrorSeq(instanceId: string): Promise<number> {
  const db = await getDb();
  const doc = await db.collection('chat_mirror_counters').findOneAndUpdate(
    { instanceId },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  if (!doc || typeof doc.seq !== 'number') throw new Error('mirror counter unavailable');
  return doc.seq;
}

export class MirrorInputError extends Error {}

// mirrorMessages validates and stores a batch of frames from the sandbox
// host. A frame upserts by (instanceId, threadId, id): replays of a message
// the host re-emits replace the stored row, mirroring host patch behavior.
export async function mirrorMessages(
  instance: Instance,
  frames: unknown,
): Promise<{ stored: number }> {
  if (!Array.isArray(frames) || frames.length === 0) throw new MirrorInputError('frames required');
  if (frames.length > 200) throw new MirrorInputError('too many frames in one batch');
  const docs: MirrorMessage[] = [];
  for (const frame of frames) {
    if (!frame || typeof frame !== 'object') throw new MirrorInputError('invalid frame');
    const record = frame as Record<string, unknown>;
    const threadId = typeof record.threadId === 'string' ? record.threadId : '';
    const id = typeof record.id === 'string' ? record.id : '';
    const kind = typeof record.kind === 'string' ? record.kind : '';
    if (!threadId || !id || !kind) throw new MirrorInputError('threadId, id and kind required');
    const encoded = JSON.stringify(frame);
    if (encoded.length > mirrorMessageMax) throw new MirrorInputError('frame too large');
    let seq: number;
    try {
      seq = await nextMirrorSeq(instance.id);
    } catch (e) {
      throw new MirrorInputError((e as Error).message);
    }
    docs.push({
      instanceId: instance.id,
      threadId,
      botId: typeof record.botId === 'string' ? record.botId : '',
      id,
      kind,
      role: typeof record.role === 'string' ? record.role : '',
      at: typeof record.at === 'number' ? record.at : 0,
      seq,
      payload: record,
    });
  }
  const collection = await messagesCollection();
  let stored = 0;
  for (const doc of docs) {
    const { upsertedId } = await collection.replaceOne(
      { instanceId: doc.instanceId, threadId: doc.threadId, id: doc.id },
      doc,
      { upsert: true },
    );
    if (upsertedId) stored += 1;
  }
  return { stored };
}

export type MirrorPage = {
  messages: MirrorMessage[];
  hasMore: boolean;
  nextBefore: number | null;
};

// listMirrorMessages returns one page of a thread, newest-first like the
// host's own history endpoint, for clients that read chat from the cloud.
export async function listMirrorMessages(
  instance: Instance,
  threadId: string,
  options: { limit?: number; before?: number } = {},
): Promise<MirrorPage> {
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const filter: Record<string, unknown> = { instanceId: instance.id, threadId };
  if (typeof options.before === 'number' && Number.isFinite(options.before)) {
    filter.seq = { $lt: options.before };
  }
  const collection = await messagesCollection();
  const cursor = collection.find(filter).sort({ seq: -1 }).limit(limit + 1);
  const rows = await cursor.toArray();
  const hasMore = rows.length > limit;
  const messages = hasMore ? rows.slice(0, limit) : rows;
  return {
    messages,
    hasMore,
    nextBefore: hasMore && messages.length ? messages[messages.length - 1].seq : null,
  };
}

// listMirrorFrames returns every stored frame after a cursor, oldest-first,
// so a client can catch up after a missed live stream without the sandbox.
export async function listMirrorFrames(
  instance: Instance,
  since: number,
): Promise<MirrorMessage[]> {
  const collection = await messagesCollection();
  return collection
    .find({ instanceId: instance.id, seq: { $gt: since } })
    .sort({ seq: 1 })
    .limit(1000)
    .toArray();
}
