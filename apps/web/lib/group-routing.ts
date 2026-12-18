export type GroupBotRef = { id: string; name: string };

function boundary(next: string | undefined): boolean {
  return !next || !/[A-Za-z0-9_-]/.test(next);
}

/** Bot ids tagged by id or name, or main when the message tags nobody. */
export function resolveGroupTargets(text: string, mentions: unknown, bots: GroupBotRef[]): string[] {
  const roster = bots.filter((bot) => /^[A-Za-z0-9_-]{1,128}$/.test(bot.id) && bot.name.trim());
  const labels = roster.flatMap((bot) => [
    { id: bot.id, label: bot.id },
    { id: bot.id, label: bot.name.trim() },
  ]).sort((a, b) => b.label.length - a.label.length);
  const found: string[] = [];
  const add = (id: string) => { if (!found.includes(id)) found.push(id); };
  const matchLabel = (raw: string) => {
    const value = raw.trim().toLowerCase();
    if (!value) return;
    const hit = labels.find((item) => item.label.toLowerCase() === value);
    if (hit) add(hit.id);
  };
  if (Array.isArray(mentions)) {
    for (const mention of mentions) if (typeof mention === 'string') matchLabel(mention);
  }
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '@') continue;
    const rest = text.slice(i + 1);
    const hit = labels.find((item) => rest.length >= item.label.length &&
      rest.slice(0, item.label.length).toLowerCase() === item.label.toLowerCase() &&
      boundary(rest[item.label.length]));
    if (hit) add(hit.id);
  }
  return found.length ? found : ['main'];
}

export function groupMessageView(role: unknown, bot: GroupBotRef): { senderBotId: string | null; senderName: string | null } {
  if (role === 'user') return { senderBotId: null, senderName: null };
  return { senderBotId: bot.id, senderName: bot.name };
}
