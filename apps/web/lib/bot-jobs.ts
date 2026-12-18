import { nanoid } from 'nanoid';
import { getDb } from './mongodb';
import { getBot, type Bot } from './bots';
import { vectraBotFetch, vectraBotJson, vectraThreadMessages } from './vectra-bot-api';
import { vectraThread } from './vectra-bot-api';
import type { Instance } from './store';

export type BotJob = {
  id: string;
  instanceId: string;
  userId: string;
  senderBotId: string;
  senderSessionId?: string;
  recipientBotId: string;
  sessionId: string;
  prompt: string;
  requestId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted' | 'stopped';
  reply?: string;
  error?: string;
  resultDeliveredAt?: string;
  createdAt: string;
  updatedAt: string;
};

export class BotJobInputError extends Error {}

export async function botJob(instance: Instance, jobId: string): Promise<BotJob | null> {
  const db = await getDb();
  return db.collection<BotJob>('bot_jobs').findOne({ instanceId: instance.id, id: jobId });
}

export async function createBotJob(
  instance: Instance, botId: string, prompt: unknown, requestId: unknown,
  sender: { botId: string; sessionId: string },
): Promise<{ bot: Bot; job: BotJob }> {
  const bot = await getBot(instance, botId);
  if (!bot || bot.id === sender.botId) throw new BotJobInputError('Choose a different available agent');
  if (!await getBot(instance, sender.botId) || !/^[A-Za-z0-9_-]{1,128}$/.test(sender.sessionId)) {
    throw new BotJobInputError('Invalid originating agent conversation');
  }
  if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt, 'utf8') > 12_000) {
    throw new BotJobInputError('Prompt must be 1–12,000 characters');
  }
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,120}$/.test(requestId)) {
    throw new BotJobInputError('Invalid request ID');
  }
  const db = await getDb();
  const collection = db.collection<BotJob>('bot_jobs');
  const existing = await collection.findOne({ instanceId: instance.id, requestId });
  if (existing) {
    if (existing.recipientBotId !== botId || existing.prompt !== prompt.trim() || existing.senderBotId !== sender.botId || existing.senderSessionId !== sender.sessionId) {
      throw new BotJobInputError('Request ID has already been used');
    }
    return { bot, job: existing };
  }
  const id = nanoid(18);
  const now = new Date().toISOString();
  const sessionId = await vectraThread(instance, botId);
  const job: BotJob = {
    id, instanceId: instance.id, userId: instance.userId, senderBotId: sender.botId, senderSessionId: sender.sessionId,
    recipientBotId: botId, sessionId, prompt: prompt.trim(), requestId,
    status: 'queued', createdAt: now, updatedAt: now,
  };
  try { await collection.insertOne(job); }
  catch (error) {
    if ((error as { code?: number }).code === 11000) {
      const prior = await collection.findOne({ instanceId: instance.id, requestId });
      if (prior && prior.recipientBotId === botId && prior.prompt === prompt.trim() && prior.senderBotId === sender.botId && prior.senderSessionId === sender.sessionId) return { bot, job: prior };
    }
    throw error;
  }
  return { bot, job };
}

/** Report prefix so a returned job result cannot start another /work turn. */
export const JOB_RESULT_MARKER = '[Vectra task report]';

export function jobResultText(recipientBotId: string, reply: string): string {
  let body = reply.trim();
  while (/^\/work(?:\s|$)/i.test(body)) body = body.replace(/^\/work\s*/i, '').trim();
  const text = `${JOB_RESULT_MARKER} Completed task for ${recipientBotId}:\n\n${body}`;
  return text.startsWith('/work') ? `${JOB_RESULT_MARKER}\n${body}` : text;
}

export async function deliverBotJob(instance: Instance, job: BotJob): Promise<void> {
  if (job.status !== 'queued') return;
  const res = await vectraBotFetch(instance, `/api/bots/${encodeURIComponent(job.recipientBotId)}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId: job.id, threadId: job.sessionId,
      text: `/work [Task from ${job.senderBotId} · ${job.id}]\n${job.prompt}` }),
  });
  await vectraBotJson(res, 'Bot job could not be queued');
  const db = await getDb();
  await db.collection<BotJob>('bot_jobs').updateOne(
    { instanceId: instance.id, id: job.id, status: 'queued' },
    { $set: { status: 'running', updatedAt: new Date().toISOString() } },
  );
}

export async function refreshBotJob(instance: Instance, job: BotJob): Promise<BotJob> {
  if (job.status !== 'queued' && job.status !== 'running' && !(job.status === 'succeeded' && job.senderSessionId && job.reply && !job.resultDeliveredAt)) return job;
  try {
    if (job.status === 'succeeded' && job.senderSessionId && job.reply && !job.resultDeliveredAt) {
      const delivery = await vectraBotFetch(instance, `/api/bots/${encodeURIComponent(job.senderBotId)}/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: `${job.id}-result`, threadId: job.senderSessionId,
          text: jobResultText(job.recipientBotId, job.reply) }),
      });
      await vectraBotJson(delivery, 'Task result could not be returned to the requesting agent');
      const db = await getDb();
      const deliveredAt = new Date().toISOString();
      const updated = await db.collection<BotJob>('bot_jobs').findOneAndUpdate(
        { instanceId: instance.id, id: job.id, resultDeliveredAt: { $exists: false } },
        { $set: { resultDeliveredAt: deliveredAt, updatedAt: deliveredAt } }, { returnDocument: 'after' },
      );
      return updated ?? { ...job, resultDeliveredAt: deliveredAt };
    }
    const [history, stateResponse] = await Promise.all([
      vectraThreadMessages(instance, job.sessionId),
      vectraBotFetch(instance, `/api/threads/${encodeURIComponent(job.sessionId)}/session`),
    ]);
    const state = await vectraBotJson<{ busy?: boolean; queued?: number }>(stateResponse, 'Bot job status unavailable');
    const rows = history.messages;
    const requestIndex = rows.findIndex((row) => row.clientId === job.id);
    if (requestIndex < 0 || state.busy || (state.queued || 0) > 0) return { ...job, status: 'running' };
    const replyRow = rows.slice(requestIndex + 1).reverse().find((row) => row.role === 'bot' && typeof row.text === 'string' && row.text.trim());
    if (!replyRow) return { ...job, status: 'failed', error: 'Worker finished without a reply.' };
    const reply = String(replyRow.text || '');
    const status: BotJob['status'] = replyRow.error === true ? 'failed' : 'succeeded';
    const db = await getDb();
    const updated = await db.collection<BotJob>('bot_jobs').findOneAndUpdate(
      { instanceId: instance.id, id: job.id, status: { $in: ['queued', 'running'] } },
      { $set: { status, reply: status === 'succeeded' ? reply : '', error: status === 'failed' ? reply : '',
        updatedAt: new Date().toISOString() } }, { returnDocument: 'after' },
    );
    const final = updated ?? await botJob(instance, job.id) ?? job;
    if (final.status === 'succeeded' && final.senderSessionId && final.reply) return refreshBotJob(instance, final);
    return final;
  } catch (error) {
    return { ...job, error: `Status could not be refreshed: ${(error as Error).message}` };
  }
}
