import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { botsEnabled } from '@/lib/bot-service';
import { vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string }> };

async function gateInstance(id: string) {
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate;
  if (!botsEnabled(gate.inst)) return { ok: false as const, response: NextResponse.json({ error: 'Routines require a Supercharge workspace' }, { status: 404 }) };
  return gate;
}

export async function GET(_req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await gateInstance(id);
  if (!gate.ok) return gate.response;
  try {
    const response = await vectraBotFetch(gate.inst, '/api/routines');
    return NextResponse.json(await vectraBotJson(response, 'Routines are unavailable'), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 502 });
  }
}

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const gate = await gateInstance(id);
  if (!gate.ok) return gate.response;
  const body = await req.text();
  try {
    const response = await vectraBotFetch(gate.inst, '/api/routines', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: body || '{}',
    });
    return NextResponse.json(await vectraBotJson(response, 'Routine could not be created'));
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 400 });
  }
}
