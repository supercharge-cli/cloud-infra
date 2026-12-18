export class BotPolicyError extends Error {}

export function botModel(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new BotPolicyError('Model must be at most 200 characters');
  }
  return value.trim();
}

/** Any authenticated agent in the workspace may create a teammate. */
export function agentMayCreateTeammates(botId: string): boolean {
  return /^[A-Za-z0-9_-]{1,128}$/.test(botId);
}
