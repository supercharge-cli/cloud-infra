import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { botsEnabled, syncBots } from '@/lib/bot-service';
import { listBots } from '@/lib/bots';
import { groupMessageView, resolveGroupTargets } from '@/lib/group-routing';
import { vectraBot, vectraBotFetch, vectraBotJson, vectraThreadMessages } from '@/lib/vectra-bot-api';
import type { Instance } from '@/lib/store';

const GROUP_TITLE = 'Agent group';

async function groupThread(instance: Instance, botId: string): Promise<string> {
  let record: Awaited<ReturnType<typeof vectraBot>>;
  try { record = await vectraBot(instance, botId); }
  catch {
    if (botId === 'main') { await syncBots(instance); record = await vectraBot(instance, botId); }
    else throw new Error('Vectra agent is unavailable');
  }
  const existing = record.tasks?.find((task) => task.title === GROUP_TITLE && !task.archivedAt);
  if (existing) return existing.threadId;
  const created = await vectraBotFetch(instance, `/api/bots/${encodeURIComponent(botId)}/tasks`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: GROUP_TITLE }),
  });
  const data = await vectraBotJson<{ threadId?: string }>(created, 'Could not open the Vectra group thread');
  if (!data.threadId) throw new Error('Could not open the Vectra group thread');
  return data.threadId;
}

type GroupCtx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: GroupCtx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  if (!botsEnabled(gate.inst)) return NextResponse.json({ error: 'Shared agents require Supercharge E2B' }, { status: 404 });
  try {
    const threadId = await groupThread(gate.inst, 'main');
    const directory = await listBots(gate.inst);
    const listed = await vectraBotFetch(gate.inst, '/api/bots');
    const host = await vectraBotJson<{ bots?: Array<{ id: string; name?: string; busy?: boolean; tasks?: Array<{ threadId: string; title?: string; archivedAt?: number; busy?: boolean }> }> }>(listed, 'Vectra group status unavailable');
    const names = new Map(directory.map((bot) => [bot.id, bot.name]));
    const seen = new Set<string>();
    const messages: Array<{ id: string; text: string; senderBotId: string | null; senderName: string | null; sessionId: string; createdAt: number }> = [];
    const activity: Array<{ botId: string; sessionId: string; state: string }> = [];
    const speakers = host.bots?.length ? host.bots : [{ id: 'main', tasks: [{ threadId, title: GROUP_TITLE }] }];
    for (const bot of speakers) {
      const task = bot.tasks?.find((item) => item.title === GROUP_TITLE && !item.archivedAt);
      if (!task?.threadId) continue;
      const name = names.get(bot.id) || bot.name || bot.id;
      if (bot.busy || task.busy) activity.push({ botId: bot.id, sessionId: task.threadId, state: 'working' });
      let rows: Array<Record<string, unknown>> = [];
      try { rows = (await vectraThreadMessages(gate.inst, task.threadId)).messages || []; }
      catch { if (bot.id === 'main') throw new Error('Vectra group chat is unavailable'); }
      for (const row of rows) {
        const id = String(row.id || '');
        const text = typeof row.text === 'string' ? row.text : '';
        if (!id || !text) continue;
        const key = row.role === 'user' && typeof row.clientId === 'string' && row.clientId ? `user:${row.clientId}` : `${bot.id}:${id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const speaker = groupMessageView(row.role, { id: bot.id, name });
        messages.push({ id, text, ...speaker, sessionId: task.threadId, createdAt: typeof row.at === 'number' ? row.at : 0 });
      }
    }
    messages.sort((a, b) => a.createdAt - b.createdAt);
    return NextResponse.json({ messages, activity, threadId }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Vectra group chat is reconnecting. Your messages remain in the workspace.' }, { status: 502 });
  }
}

export async function POST(req: Request, ctx: GroupCtx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  if (!botsEnabled(gate.inst)) return NextResponse.json({ error: 'Shared agents require Supercharge E2B' }, { status: 404 });
  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: 'Invalid message' }, { status: 400 }); }
  if (!body || typeof body.text !== 'string' || !body.text.trim() || Buffer.byteLength(body.text, 'utf8') > 16_000 ||
      typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(body.requestId) ||
      (body.mentions !== undefined && (!Array.isArray(body.mentions) || body.mentions.length > 64 || body.mentions.some((value) => typeof value !== 'string')))) {
    return NextResponse.json({ error: 'Write a message up to 16,000 bytes and select valid agent mentions' }, { status: 400 });
  }
  try {
    await syncBots(gate.inst);
    const directory = await listBots(gate.inst);
    const targets = resolveGroupTargets(body.text.trim(), body.mentions, directory.map((bot) => ({ id: bot.id, name: bot.name })));
    let threadId = '';
    let queued = false;
    for (const botId of targets) {
      const targetThread = await groupThread(gate.inst, botId);
      if (!threadId) threadId = targetThread;
      const response = await vectraBotFetch(gate.inst, `/api/bots/${encodeURIComponent(botId)}/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: body.text.trim(), threadId: targetThread, clientId: body.requestId }),
      });
      const accepted = await vectraBotJson<{ queued?: boolean }>(response, 'Vectra could not accept the group message');
      queued = queued || accepted.queued === true;
    }
    return NextResponse.json({ ok: true, threadId, targets, queued }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Message could not be confirmed. Retry to check the same message without duplicating it.' }, { status: 502 });
  }
}
