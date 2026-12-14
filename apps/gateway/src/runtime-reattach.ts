export type ReattachedRuntime = 'supercharge' | 'xibecode';

/** E2B's template identity outlives the gateway's in-memory session map. */
export function resolveReattachedRuntime(
  templateId: unknown,
  requested: ReattachedRuntime,
  templates: Record<ReattachedRuntime, readonly string[]>,
): ReattachedRuntime {
  if (typeof templateId !== 'string' || !templateId) return requested;
  const supercharge = templates.supercharge.includes(templateId);
  const xibecode = templates.xibecode.includes(templateId);
  if (supercharge === xibecode) return requested;
  return supercharge ? 'supercharge' : 'xibecode';
}
