import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { botsEnabled, syncBots, validBot } from '@/lib/bot-service';
import { vectraBot, vectraBotFetch, vectraBotJson, vectraThreadMessages } from '@/lib/vectra-bot-api';
import type { Instance } from '@/lib/store';

async function groupThread(instance: Instance): Promise<string> {
  let main: Awaited<ReturnType<typeof vectraBot>>;
  try { main = await vectraBot(instance, 'main'); }
  catch { await syncBots(instance); main = await vectraBot(instance, 'main'); }
  const existing = main.tasks?.find((task) => task.title === 'Agent group' && !task.archivedAt);
  if (existing) return existing.threadId;
  const created = await vectraBotFetch(instance, '/api/bots/main/tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Agent group' }),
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
    const threadId = await groupThread(gate.inst);
    const data = await vectraThreadMessages(gate.inst, threadId);
    const sessionRes = await vectraBotFetch(gate.inst, `/api/threads/${encodeURIComponent(threadId)}/session`);
    const session = await vectraBotJson<{ busy?: boolean; queued?: number }>(sessionRes, 'Vectra group status unavailable');
    return NextResponse.json({
      messages: (data.messages || []).map((row) => ({
        id: String(row.id || ''), text: typeof row.text === 'string' ? row.text : '',
        senderBotId: row.role === 'user' ? null : 'main', sessionId: threadId,
        createdAt: typeof row.at === 'number' ? row.at : 0,
      })).filter((row) => row.id && row.text),
      activity: session.busy ? [{ botId: 'main', sessionId: threadId, state: 'working' }] : [],
      threadId,
    }, { headers: { 'cache-control': 'no-store' } });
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
    const threadId = await groupThread(gate.inst);
    const mentionNames: string[] = [];
    for (const mention of (body.mentions as string[] | undefined) || []) {
      if (await validBot(gate.inst, mention)) {
        const bot = await vectraBot(gate.inst, mention);
        mentionNames.push(bot.name);
      }
    }
    const text = mentionNames.length
      ? `${body.text.trim()}\n\nTagged agents: ${mentionNames.join(', ')}.`
      : body.text.trim();
    const response = await vectraBotFetch(gate.inst, '/api/bots/main/messages', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, threadId, clientId: body.requestId }),
    });
    const accepted = await vectraBotJson<{ queued?: boolean }>(response, 'Vectra could not accept the group message');
    return NextResponse.json({ ok: true, threadId, queued: accepted.queued === true }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Message could not be confirmed. Retry to check the same message without duplicating it.' }, { status: 502 });
  }
}
