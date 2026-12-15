import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { prepareBotRequest } from '@/lib/bot-routing';
import { vectraBot, vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  const body = await req.json().catch(() => ({})) as { botId?: string; chatId?: string };
  try {
    const botId = body.botId || 'main';
    const rejected = await prepareBotRequest(gate.inst, botId, body.chatId);
    if (rejected) return rejected;
    if (!body.chatId) return NextResponse.json({ error: 'Conversation ID is required' }, { status: 400 });
    const bot = await vectraBot(gate.inst, botId);
    if (!bot.tasks?.some((task) => task.threadId === body.chatId)) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    const res = await vectraBotFetch(gate.inst, `/api/bots/${encodeURIComponent(botId)}/interrupt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: body.chatId }),
    });
    return NextResponse.json(await vectraBotJson(res, 'Could not stop the Vectra turn'));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
