const routineId = String.raw`[A-Za-z0-9_-]{1,128}`;

/** The Vercel bridge may reach only the workspace host's chat, bot, and routine API. */
export function isVectrabotApiMethodAllowed(method: string, apiPath: string): boolean {
  if (!new RegExp(`^/api/(?:bots(?:/[^/]+(?:/(?:messages|interrupt|tasks(?:/[^/]+)?|profile|settings))?)?|threads/[^/]+/(?:messages|session|open|respond)|routines(?:/${routineId}(?:/run)?)?)$`).test(apiPath)) return false;
  const routine = new RegExp(`^/api/routines(?:/${routineId})?$`);
  const routineRun = new RegExp(`^/api/routines/${routineId}/run$`);
  return (method === 'GET' && (/^\/api\/bots(?:\/[^/]+)?$/.test(apiPath) || /^\/api\/threads\/[^/]+\/(?:messages|session)$/.test(apiPath) || routine.test(apiPath))) ||
    (method === 'POST' && (/^\/api\/bots$/.test(apiPath) || /^\/api\/bots\/[^/]+\/(?:messages|interrupt|tasks)$/.test(apiPath) || /^\/api\/threads\/[^/]+\/(?:open|respond)$/.test(apiPath) || apiPath === '/api/routines' || routineRun.test(apiPath))) ||
    ((method === 'PATCH' || method === 'PUT') && (/^\/api\/bots\/[^/]+(?:\/(?:profile|settings|tasks\/[^/]+))?$/.test(apiPath) || new RegExp(`^/api/routines/${routineId}$`).test(apiPath))) ||
    (method === 'DELETE' && new RegExp(`^/api/routines/${routineId}$`).test(apiPath));
}
