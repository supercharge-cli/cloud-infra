export function computerBotId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return 'main';
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
}

export function computerBotQuery(botId: string): string {
  return `botId=${encodeURIComponent(botId)}`;
}

function sharedDesktop(value: { desktopShared?: unknown; sharedDesktop?: unknown; desktop?: { desktopShared?: unknown; sharedDesktop?: unknown } }): boolean {
  return value.desktopShared === true || value.sharedDesktop === true ||
    value.desktop?.desktopShared === true || value.desktop?.sharedDesktop === true;
}

/** Non-main desktops are reachable when status names that bot or the host says the desktop is shared. */
export function matchesComputerBot(status: unknown, botId: string): boolean {
  if (botId === 'main') return true;
  if (!status || typeof status !== 'object') return false;
  const value = status as { botId?: unknown; desktopShared?: unknown; sharedDesktop?: unknown; desktop?: { botId?: unknown; desktopShared?: unknown; sharedDesktop?: unknown } };
  if (value.botId === botId || value.desktop?.botId === botId) return true;
  return sharedDesktop(value);
}
