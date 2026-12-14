import { NextResponse } from 'next/server';
import { requireChatInstance } from '@/lib/app-chat';
import { mirrorEnabled, listMirrorFrames, listMirrorMessages } from '@/lib/chat-mirror';

export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

// Reads chat history from the cloud mirror, no sandbox involved, so threads
// open instantly even while the sandbox is paused. The sandbox host remains
// the source of truth; a non-mirrored instance answers 503 so clients fall
// back to the direct host path.
export async function GET(req: Request, ctx: Ctx) {
  if (!mirrorEnabled()) {
    return NextResponse.json({ error: 'Mirror not configured' }, { status: 503 });
  }
  const { id } = await ctx.params;
  const gate = await requireChatInstance(id);
  if (!gate.ok) return gate.response;

  const url = new URL(req.url);
  const threadId = url.searchParams.get('threadId') || '';
  const sinceRaw = url.searchParams.get('since');
  const beforeRaw = url.searchParams.get('before');
  const limitRaw = url.searchParams.get('limit');

  if (threadId) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    const before = beforeRaw ? Number(beforeRaw) : undefined;
    if ((limit !== undefined && (!Number.isFinite(limit) || limit < 1)) ||
        (before !== undefined && (!Number.isFinite(before) || before < 1))) {
      return NextResponse.json({ error: 'Invalid pagination' }, { status: 400 });
    }
    const page = await listMirrorMessages(gate.inst, threadId, { limit, before });
    return NextResponse.json({
      messages: page.messages.map((m) => m.payload),
      hasMore: page.hasMore,
      nextBefore: page.nextBefore,
    });
  }

  const since = sinceRaw ? Number(sinceRaw) : 0;
  if (sinceRaw && (!Number.isFinite(since) || since < 0)) {
    return NextResponse.json({ error: 'Invalid since' }, { status: 400 });
  }
  const frames = await listMirrorFrames(gate.inst, since);
  return NextResponse.json({
    frames: frames.map((m) => ({ ...m.payload, mirrorSeq: m.seq })),
  });
}
