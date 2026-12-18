import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { botsEnabled } from '@/lib/bot-service';
import { vectraBotFetch, vectraBotJson } from '@/lib/vectra-bot-api';

type Ctx = { params: Promise<{ id: string; routineId: string }> };

function routinePath(routineId: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(routineId)) return null;
  return `/api/routines/${encodeURIComponent(routineId)}`;
}

async function gateInstance(id: string) {
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate;
  if (!botsEnabled(gate.inst)) return { ok: false as const, response: NextResponse.json({ error: 'Routines require a Supercharge workspace' }, { status: 404 }) };
  return gate;
}

async function forward(req: Request, ctx: Ctx, method: 'GET' | 'PATCH' | 'PUT' | 'DELETE') {
  const { id, routineId } = await ctx.params;
  const path = routinePath(routineId);
  if (!path) return NextResponse.json({ error: 'Invalid routine' }, { status: 400 });
  const gate = await gateInstance(id);
  if (!gate.ok) return gate.response;
  // The workspace host updates routines with PATCH. PUT is accepted here and sent as PATCH.
  const hostMethod = method === 'PUT' ? 'PATCH' : method;
  try {
    const response = await vectraBotFetch(gate.inst, path, {
      method: hostMethod,
      headers: hostMethod === 'GET' || hostMethod === 'DELETE' ? undefined : { 'content-type': 'application/json' },
      body: hostMethod === 'PATCH' ? (await req.text()) || '{}' : undefined,
    });
    return NextResponse.json(await vectraBotJson(response, 'Routine could not be updated'), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 502 });
  }
}

export function GET(req: Request, ctx: Ctx) { return forward(req, ctx, 'GET'); }
export function PATCH(req: Request, ctx: Ctx) { return forward(req, ctx, 'PATCH'); }
export function PUT(req: Request, ctx: Ctx) { return forward(req, ctx, 'PUT'); }
export function DELETE(req: Request, ctx: Ctx) { return forward(req, ctx, 'DELETE'); }
