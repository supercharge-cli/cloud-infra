import { timingSafeEqual } from 'node:crypto';
import { getBot, listBots, type Bot } from './bots';
import { ensureBotCapability, getInstanceById, type Instance } from './store';
import { hasInstanceAccess } from './billing';
import { vectraBotFetch, vectraBotJson } from './vectra-bot-api';
import { NextResponse } from 'next/server';

export function botsEnabled(instance: Instance): boolean {
  return instance.runtime === 'supercharge' && instance.status !== 'destroyed';
}

export async function syncBots(instance: Instance): Promise<void> {
  const bots = await listBots(instance, true);
  // Keep the Vectra front-agent bot identities and instructions aligned with
  // the cloud directory. The host owns conversation state; Supercharge ACP is
  // invoked by the host only for explicit heavy-work tasks.
  const currentResponse = await vectraBotFetch(instance, '/api/bots');
  const current = await vectraBotJson<{ bots?: Array<{ id: string }> }>(currentResponse, 'Vectra bot list unavailable');
  const known = new Set((current.bots || []).map((bot) => bot.id));
  for (const bot of bots) {
    const body = JSON.stringify({
      id: bot.id, name: bot.name, instructions: bot.instructions,
      ...(bot.settings ? { model: bot.settings.model ?? '' } : {}),
    });
    const create = !known.has(bot.id);
    let response = await vectraBotFetch(instance, create ? '/api/bots' : `/api/bots/${encodeURIComponent(bot.id)}`, {
      method: known.has(bot.id) ? 'PATCH' : 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    if (create && response.status === 409) {
      response = await vectraBotFetch(instance, `/api/bots/${encodeURIComponent(bot.id)}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body,
      });
    }
    await vectraBotJson(response, 'Vectra bot sync failed');
  }
}

export async function validBot(instance: Instance, id: string): Promise<Bot | null> {
  if (!botsEnabled(instance)) return null;
  return getBot(instance, id);
}

export type AgentCaller = { instance: Instance; botId: string; sessionId: string };

export async function requireAgentCaller(req: Request, body: Record<string, unknown>): Promise<AgentCaller | NextResponse> {
  const instanceId = typeof body.instanceId === 'string' ? body.instanceId : '';
  const botId = typeof body.senderBotId === 'string' ? body.senderBotId : '';
  const sessionId = typeof body.senderSessionId === 'string' ? body.senderSessionId : '';
  const credential = req.headers.get('x-vectra-bot-capability') || '';
  if (!instanceId || !botId || !sessionId || credential.length < 32 || credential.length > 128) {
    return NextResponse.json({ error: 'Agent conversation identity required; update the sandbox runtime' }, { status: 401 });
  }
  const instance = await getInstanceById(instanceId);
  if (!instance || !botsEnabled(instance) || !hasInstanceAccess(instance) || !await getBot(instance, botId)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const response = await vectraBotFetch(instance, '/api/bots');
    const listing = await vectraBotJson<{ bots?: Array<{ id: string; tasks?: Array<{ threadId: string }> }> }>(response, 'Agent identity service unavailable');
    const owner = listing.bots?.find((bot) => bot.id === botId);
    if (!owner?.tasks?.some((task) => task.threadId === sessionId)) {
      return NextResponse.json({ error: 'Agent conversation could not be verified' }, { status: 401 });
    }
    // The cloud-issued capability is checked as a second factor by the owner
    // lookup; it is never forwarded to or stored in the Vectra host.
    const capability = await ensureBotCapability(instance);
    const expected = Buffer.from(capability);
    const supplied = Buffer.from(credential);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      return NextResponse.json({ error: 'Agent conversation could not be verified' }, { status: 401 });
    }
    return { instance, botId, sessionId };
  } catch {
    return NextResponse.json({ error: 'Agent identity service unavailable' }, { status: 503 });
  }
}

export async function authenticateBotCapability(instanceId: string, secret: string): Promise<Instance | null> {
  if (!instanceId || !secret) return null;
  const instance = await getInstanceById(instanceId);
  if (!instance || !botsEnabled(instance) || !hasInstanceAccess(instance) || !instance.botCapability) return null;
  const expected = Buffer.from(instance.botCapability);
  const supplied = Buffer.from(secret);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  return instance;
}
