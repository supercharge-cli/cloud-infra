import { ensureInbox } from './app-chat';
import { gatewaySessionFetch } from './gateway-client';
import type { Instance } from './store';

const apiPath = /^\/api\/(?:bots(?:\/[^/?#]+(?:\/(?:messages|interrupt|tasks(?:\/[^/?#]+)?|profile|settings))?)?|threads\/[^/?#]+\/(?:messages|session|open|respond)|routines(?:\/[A-Za-z0-9_-]{1,128}(?:\/run)?)?)$/;

/** Authenticated server-to-server access to the Vectra host inside an E2B workspace. */
export async function vectraBotFetch(
  instance: Instance,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  if (instance.runtime !== 'supercharge') throw new Error('Vectra bot chat requires a Supercharge workspace');
  const [pathname, query = ''] = path.split('?', 2);
  if (!apiPath.test(pathname) || query.length > 2048) throw new Error('Invalid Vectra bot API route');
  await ensureInbox(instance);
  const suffix = `${pathname}${query ? `?${query}` : ''}`;
  return gatewaySessionFetch(instance.sessionId, `/vectrabot-api${suffix}`, {
    ...init,
    headers: { accept: 'application/json', ...(init.headers || {}) },
    signal: init.signal || AbortSignal.timeout(310_000),
  }, { sandboxId: instance.sandboxId, runtime: instance.runtime });
}

export async function vectraBotJson<T>(response: Response, fallback: string): Promise<T> {
  const text = await response.text();
  let data: unknown;
  try { data = text ? JSON.parse(text) : {}; }
  catch { throw new Error(fallback); }
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error : fallback;
    throw new Error(message);
  }
  return data as T;
}

export type VectraBotRecord = {
  id: string;
  name: string;
  threadId: string;
  busy?: boolean;
  tasks?: Array<{ threadId: string; title?: string; updatedAt?: number; archivedAt?: number; busy?: boolean }>;
};

export async function vectraBot(instance: Instance, botId: string): Promise<VectraBotRecord> {
  const response = await vectraBotFetch(instance, `/api/bots/${encodeURIComponent(botId)}`);
  const data = await vectraBotJson<{ bot?: VectraBotRecord }>(response, 'Vectra agent is unavailable');
  if (!data.bot?.id) throw new Error('Vectra agent is unavailable');
  return data.bot;
}

export async function vectraThread(instance: Instance, botId: string, threadId?: string): Promise<string> {
  const bot = await vectraBot(instance, botId);
  const active = threadId && bot.tasks?.some((task) => task.threadId === threadId && !task.archivedAt)
    ? threadId
    : bot.tasks?.find((task) => !task.archivedAt && !(botId === 'main' && task.title === 'Agent group'))?.threadId ||
      (botId === 'main' && bot.tasks?.find((task) => !task.archivedAt && task.threadId === bot.threadId)?.title !== 'Agent group' ? bot.threadId : '');
  if (active) return active;
  const response = await vectraBotFetch(instance, `/api/bots/${encodeURIComponent(botId)}/tasks`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  const data = await vectraBotJson<{ threadId?: string }>(response, 'Could not create a Vectra conversation');
  if (!data.threadId) throw new Error('Could not create a Vectra conversation');
  return data.threadId;
}

export async function vectraThreadMessages(instance: Instance, threadId: string) {
  const response = await vectraBotFetch(instance, `/api/threads/${encodeURIComponent(threadId)}/messages?limit=200`);
  return vectraBotJson<{ messages: Array<Record<string, unknown>>; hasMore?: boolean; session?: Record<string, unknown> }>(response, 'Vectra conversation is unavailable');
}
