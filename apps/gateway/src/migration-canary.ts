/** Operator-only target override. Never accept template IDs from HTTP clients. */
export function migrationCanaryTemplate(
  runtime: string,
  sessionId: string,
  authenticatedGateway: boolean,
  config: { sessionId?: string; templateId?: string },
): string | undefined {
  const allowedSession = config.sessionId?.trim();
  const templateId = config.templateId?.trim();
  if (!authenticatedGateway || runtime !== "supercharge" ||
      !allowedSession || sessionId !== allowedSession ||
      !templateId || !/^[a-z0-9]{16,32}$/.test(templateId)) return undefined;
  return templateId;
}

export const migrationCanaryPreflight = [
  "set -eu",
  "command -v vectra-chat >/dev/null",
  "vectra-chat --version >/dev/null",
  "supercharge --version >/dev/null",
  "curl -fsS --max-time 4 http://127.0.0.1:8790/health >/dev/null",
  "test -w /home/user/workspace",
].join("; ");
