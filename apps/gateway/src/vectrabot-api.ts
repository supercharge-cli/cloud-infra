/** The Vercel bridge may reach only the workspace host's chat/bot API. */
export function isVectrabotApiMethodAllowed(method: string, apiPath: string): boolean {
  if (!/^\/api\/(?:bots(?:\/[^/]+(?:\/(?:messages|interrupt|tasks(?:\/[^/]+)?|profile|settings))?)?|threads\/[^/]+\/(?:messages|session|open|respond))$/.test(apiPath)) return false;
  return (method === 'GET' && (/^\/api\/bots(?:\/[^/]+)?$/.test(apiPath) || /^\/api\/threads\/[^/]+\/(?:messages|session)$/.test(apiPath))) ||
    (method === 'POST' && (/^\/api\/bots$/.test(apiPath) || /^\/api\/bots\/[^/]+\/(?:messages|interrupt|tasks)$/.test(apiPath) || /^\/api\/threads\/[^/]+\/(?:open|respond)$/.test(apiPath))) ||
    (method === 'PATCH' && /^\/api\/bots\/[^/]+(?:\/(?:profile|settings|tasks\/[^/]+))?$/.test(apiPath));
}
