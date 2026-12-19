// Builds the vectrabot E2B template on top of the Supercharge desktop image.
//   E2B_API_KEY=... [VECTRABOT_TEMPLATE_CPU=16 VECTRABOT_TEMPLATE_MEMORY_MB=16384] node build.mjs [name]
// vCPU and RAM are fixed here at build time (default 4 vCPU / 8192 MiB, the size
// of the production alias). Disk: the plan default is 20 GiB free on Pro, and the
// build targets 40 GiB free on this project. VECTRABOT_TEMPLATE_MIN_FREE_DISK_MB
// asks for more (Pro maximum 51200 MiB) and needs e2b >= 2.49.
// E2B Pro caps a sandbox at 16 vCPU / 16384 MiB.
// Needs ./sandbox-host: the Linux amd64 workspace host from the vectrabot repo
// (cd backend && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o <here>/sandbox-host .).
import { Template, waitForURL } from "e2b";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const name = process.argv[2] || "vectrabot-workspace";
const base = process.env.VECTRABOT_BASE_TEMPLATE || "supercharge-full-sandbox";
if (!existsSync(`${here}/sandbox-host`)) throw new Error("build ./sandbox-host first");

const template = Template({ fileContextPath: here })
  .fromTemplate(base)
  .copy("sandbox-host", "/opt/vectrabot/sandbox-host", { user: "root", mode: 0o755, forceUpload: true })
  .copy(["lockdown.sh", "run-host.sh", "start.sh"], "/opt/vectrabot/", { user: "root", mode: 0o755, forceUpload: true })
  .runCmd(
    [
      "printf 'user ALL=(root) NOPASSWD: /opt/vectrabot/lockdown.sh\\n' > /etc/sudoers.d/vectrabot-lockdown",
      "chmod 440 /etc/sudoers.d/vectrabot-lockdown",
      "curl -fsSL --retry 5 -o /usr/local/bin/supercharge https://github.com/supercharge-cli/supercharge-releases/releases/download/v1.4.87/supercharge-linux-x86_64",
      "chmod 755 /usr/local/bin/supercharge",
      "ln -sfn supercharge /usr/local/bin/sc",
      "/usr/local/bin/supercharge --version",
      // Every rebuilt sandbox needs X11 mouse, keyboard, and screenshot tools.
      "command -v xdotool >/dev/null && command -v scrot >/dev/null || (apt-get update && apt-get install -y --no-install-recommends xdotool scrot && rm -rf /var/lib/apt/lists/*)",
    ],
    { user: "root" },
  )
  .setStartCmd("/opt/vectrabot/start.sh", waitForURL("http://127.0.0.1:8790/health"));

const MAX_CPU = 16;
const MAX_MEMORY_MB = 16384;
const cpuCount = Number(process.env.VECTRABOT_TEMPLATE_CPU || 4);
const memoryMB = Number(process.env.VECTRABOT_TEMPLATE_MEMORY_MB || 8192);
if (!(cpuCount >= 1 && cpuCount <= MAX_CPU) || !(memoryMB >= 512 && memoryMB <= MAX_MEMORY_MB)) {
  throw new Error(`size ${cpuCount} vCPU / ${memoryMB} MiB is outside the E2B Pro cap (${MAX_CPU} vCPU / ${MAX_MEMORY_MB} MiB)`);
}

const minFreeDiskMb = Number(process.env.VECTRABOT_TEMPLATE_MIN_FREE_DISK_MB || 0);

const info = await Template.build(template, name, {
  cpuCount,
  memoryMB,
  ...(minFreeDiskMb > 0 ? { minFreeDiskMb } : {}),
  onBuildLogs: (entry) => console.log(String(entry)),
});
console.log("BUILT", JSON.stringify(info));
