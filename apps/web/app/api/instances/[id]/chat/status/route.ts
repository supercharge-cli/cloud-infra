import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  try {
    const conversation = new URL(req.url).searchParams.get('sessionId');
    const listingRes = await vectraBotFetch(gate.inst, '/api/bots');
    const listing = await vectraBotJson<{ bots: Array<{ id: string; busy?: boolean; tasks?: Array<{ threadId: string; busy?: boolean }> }> }>(listingRes, 'Vectra status unavailable');
    const rows = listing.bots.flatMap((bot) => (bot.tasks || []).map((task) => ({ botId: bot.id, sessionId: task.threadId, busy: task.busy === true, queued: false })));
    if (conversation) {
      const selected = rows.find((row) => row.sessionId === conversation);
      if (!selected) return NextResponse.json({ conversations: [] });
      const stateRes = await vectraBotFetch(gate.inst, `/api/threads/${encodeURIComponent(conversation)}/session`);
      const state = await vectraBotJson<{ busy?: boolean; queued?: number }>(stateRes, 'Vectra status unavailable');
      selected.busy = state.busy === true;
      selected.queued = (state.queued || 0) > 0;
      return NextResponse.json({ conversations: [selected] });
    }
    return NextResponse.json({ conversations: rows });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
