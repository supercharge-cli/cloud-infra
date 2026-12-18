import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { botsEnabled } from '@/lib/bot-service';
import { vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string; routineId: string }> };

export async function POST(_req: Request, ctx: Ctx) {
  const { id, routineId } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(routineId)) return NextResponse.json({ error: 'Invalid routine' }, { status: 400 });
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;
  if (!botsEnabled(gate.inst)) return NextResponse.json({ error: 'Routines require a Supercharge workspace' }, { status: 404 });
  try {
    const response = await vectraBotFetch(gate.inst, `/api/routines/${encodeURIComponent(routineId)}/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    return NextResponse.json(await vectraBotJson(response, 'Routine could not be run'));
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 502 });
  }
}
