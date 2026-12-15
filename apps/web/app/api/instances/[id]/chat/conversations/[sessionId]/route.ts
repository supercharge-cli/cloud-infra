import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { validBot } from '@/lib/bot-service';
import { tokenMessages } from '@/lib/github-token-chat';
import { vectraBot, vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string; sessionId: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id, sessionId } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  const botId = new URL(req.url).searchParams.get('botId');
  if (botId && !await validBot(gate.inst, botId)) return NextResponse.json({ error: 'Bot not found' }, { status: 404 });
  try {
    const selectedBot = botId || 'main';
    const bot = await vectraBot(gate.inst, selectedBot);
    if (!bot.tasks?.some((task) => task.threadId === sessionId)) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    const res = await vectraBotFetch(gate.inst, `/api/threads/${encodeURIComponent(sessionId)}/messages?limit=200`);
    const data = await vectraBotJson<{ messages?: Array<Record<string, unknown>>; hasMore?: boolean }>(res, 'Vectra conversation unavailable');
    const conversation: {
      botId: string; sessionId: string; hasMore: boolean;
      messages: Array<{ id: string; role: string; content: string; kind?: unknown; tool?: unknown; request?: unknown; createdAt?: unknown; sensitive?: boolean; clientId?: string; messageIndex?: number }>;
    } = {
      botId: selectedBot,
      sessionId,
      messages: (data.messages || []).map((row) => ({
        id: String(row.id || ''), role: row.role === 'user' ? 'user' : 'assistant',
        content: typeof row.text === 'string' ? row.text : typeof row.kind === 'string' && row.kind === 'tool'
          ? `[${String((row.tool as Record<string, unknown> | undefined)?.title || 'Tool result')}]` : '',
        kind: row.kind, tool: row.tool, request: row.request, createdAt: row.at,
        clientId: typeof row.clientId === 'string' ? row.clientId : undefined,
      })).filter((row) => row.id && row.content),
      hasMore: data.hasMore === true,
    };
    if (selectedBot !== 'github') return NextResponse.json(conversation, { headers: { 'cache-control': 'no-store' } });
    const messages = await tokenMessages(gate.inst.id, gate.inst.userId, sessionId);
    messages.forEach((message, index) => conversation.messages.splice(Math.min(message.messageIndex + index, conversation.messages.length), 0, message));
    return NextResponse.json(conversation, { headers: { 'cache-control': 'no-store, private' } });
  } catch {
    return NextResponse.json({ error: 'Conversation is temporarily unavailable.' }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
