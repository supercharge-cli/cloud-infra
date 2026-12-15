import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { syncBots, validBot } from '@/lib/bot-service';
import { vectraBot, vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  const botId = new URL(req.url).searchParams.get('botId');
  if (botId && !await validBot(gate.inst, botId)) return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
  try {
    const selectedBot = botId || 'main';
    if (!await validBot(gate.inst, selectedBot)) return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
    let bot: Awaited<ReturnType<typeof vectraBot>>;
    try { bot = await vectraBot(gate.inst, selectedBot); }
    catch { await syncBots(gate.inst); bot = await vectraBot(gate.inst, selectedBot); }
    const conversations = (bot.tasks || []).filter((row) => !row.archivedAt).map((row) => ({
      sessionId: row.threadId, title: row.title || '', source: row.title === 'Agent group' ? 'group' : 'direct',
    }));
    const active = conversations.find((row) => row.sessionId === bot.threadId && row.source !== 'group')?.sessionId || conversations.find((row) => row.source !== 'group')?.sessionId;
    return NextResponse.json({ active, conversations });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  const body = await req.json().catch(() => ({})) as { botId?: string };
  if (body.botId !== undefined && (typeof body.botId !== 'string' || !await validBot(gate.inst, body.botId))) {
    return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
  }
  try {
    const botId = body.botId || 'main';
    await syncBots(gate.inst);
    const res = await vectraBotFetch(gate.inst, `/api/bots/${encodeURIComponent(botId)}/tasks`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
    });
    const data = await vectraBotJson<{ threadId?: string }>(res, 'Could not create a Vectra conversation');
    if (!data.threadId) throw new Error('Could not create a Vectra conversation');
    return NextResponse.json({ active: data.threadId, conversations: [{ sessionId: data.threadId, source: 'vectra' }] });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
