import { NextResponse } from 'next/server';
import { authenticateBotCapability } from '@/lib/bot-service';
import { MirrorInputError, mirrorEnabled, mirrorMessages } from '@/lib/chat-mirror';

export const maxDuration = 60;

// The sandbox host pushes chat frames here so the cloud keeps a read model
// of chat that apps can browse while the sandbox is paused. The bot
// capability authenticates the host; the host stays the source of truth.
export async function POST(req: Request) {
  if (!mirrorEnabled()) {
    return NextResponse.json({ error: 'Mirror not configured' }, { status: 503 });
  }
  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
  const instanceId = typeof body.instanceId === 'string' ? body.instanceId : '';
  const capability = req.headers.get('x-vectra-bot-capability') || '';
  const instance = await authenticateBotCapability(instanceId, capability);
  if (!instance) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const { stored } = await mirrorMessages(instance, body.frames);
    return NextResponse.json({ ok: true, stored });
  } catch (error) {
    if (error instanceof MirrorInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('[chat-mirror] ingest failed:', (error as Error).message);
    return NextResponse.json({ error: 'Mirror unavailable' }, { status: 502 });
  }
}
