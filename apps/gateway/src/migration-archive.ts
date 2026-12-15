const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const excludes = [
  "workspace/node_modules", "workspace/**/node_modules", "workspace/.next",
  "workspace/dist", "workspace/build", "workspace/.turbo", "workspace/.cache",
  "workspace/**/.venv", "workspace/**/__pycache__", ".xibecode/file-history",
  ".superagent/file-history", ".superagent/lifecycle",
];

/** Shell statements must stay separate so a failed archive cannot report success. */
export function migratePackCommand(archive: string, home = "/home/user"): string {
  const dirs = ["workspace", ".xibecode", ".superagent", ".supercharge"];
  return [
    "set -eu",
    "umask 077",
    `rm -f -- ${quote(archive)}`,
    `mkdir -p -- ${dirs.map((dir) => quote(`${home}/${dir}`)).join(" ")}`,
    `tar -C ${quote(home)} -czf ${quote(archive)} ${excludes.map((p) => `--exclude=${quote(p)}`).join(" ")} -- ${dirs.join(" ")}`,
    `wc -c < ${quote(archive)}`,
  ].join("; ");
}
