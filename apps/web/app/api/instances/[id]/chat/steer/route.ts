import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { prepareBotRequest } from '@/lib/bot-routing';
import { vectraBot, vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  const body = await req.json().catch(() => null) as { text?: unknown; botId?: unknown; chatId?: unknown } | null;
  if (!body || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 64_000 ||
      typeof body.botId !== 'string' || typeof body.chatId !== 'string') {
    return NextResponse.json({ error: 'Text, bot ID, and conversation ID are required' }, { status: 400 });
  }
  try {
    const rejected = await prepareBotRequest(gate.inst, body.botId, body.chatId);
    if (rejected) return rejected;
    const bot = await vectraBot(gate.inst, body.botId);
    if (!bot.tasks?.some((task) => task.threadId === body.chatId)) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    const res = await vectraBotFetch(gate.inst, `/api/bots/${encodeURIComponent(body.botId)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: body.text.trim(), threadId: body.chatId }),
    });
    const accepted = await vectraBotJson<{ queued?: boolean }>(res, 'Vectra did not accept the message');
    return NextResponse.json({ ok: true, steered: true, queued: accepted.queued === true });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 502 });
  }
}
