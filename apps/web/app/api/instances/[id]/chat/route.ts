import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { prepareBotRequest } from '@/lib/bot-routing';
import { vectraBotFetch, vectraBotJson, vectraThread } from '@/lib/vectra-bot-api';

export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid request');
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  try {
    const botId = typeof body.botId === 'string' && body.botId ? body.botId : 'main';
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 64_000) {
      return NextResponse.json({ error: 'Message text is required' }, { status: 400 });
    }
    const clientId = typeof body.clientId === 'string' ? body.clientId : '';
    if (clientId && !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) return NextResponse.json({ error: 'Invalid message ID' }, { status: 400 });
    const missingChat = body.chatId == null || body.chatId === '';
    if (missingChat) body.chatId = await vectraThread(gate.inst, botId);
    body.botId = botId;
    const rejected = await prepareBotRequest(gate.inst, botId, body.chatId, { sync: true });
    if (rejected) return rejected;
    const res = await vectraBotFetch(gate.inst, `/api/bots/${encodeURIComponent(botId)}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: body.text.trim(), threadId: body.chatId, ...(clientId ? { clientId } : {}) }),
    });
    const data = await vectraBotJson<{ threadId?: string; queued?: boolean }>(res, 'Vectra could not accept the message');
    return NextResponse.json({ ...data, accepted: true });
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message || 'Inbox unreachable' },
      { status: 502 },
    );
  }
}
