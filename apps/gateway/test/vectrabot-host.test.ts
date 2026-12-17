import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HOST_DIR, HOST_MAX_SESSIONS, hostReuseProbeScript, hostStartScript, loadChatBinary, loadHostBinary, validLabel, validSessionToken } from "../src/vectrabot-host";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** The real script, pointed at a temp dir and port so it can run on any machine. */
function localize(script: string, dir: string, port: number): string {
  // Never let the test stop real processes on the machine running it.
  return "pkill() { :; }\n" + script
    .replaceAll(HOST_DIR, dir)
    .replaceAll("/home/user/workspace", join(dir, "workspace"))
    .replaceAll("/tmp/supercharge-daemon.pid", join(dir, "daemon.pid"))
    .replaceAll(":8790", `:${port}`)
    .replaceAll("0.0.0.0:8790", `127.0.0.1:${port}`);
}

function localScript(dir: string, port: number): string {
  return localize(hostStartScript(), dir, port);
}

function run(script: string, env: Record<string, string>) {
  return spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, ...env }, timeout: 30_000 });
}

test("the start script is valid shell and keeps secrets out of its text", () => {
  const script = hostStartScript();
  assert.equal(spawnSync("bash", ["-n"], { input: script }).status, 0);
  assert.doesNotMatch(script, /Bearer|[A-Za-z0-9_-]{40,}/);
  assert.match(script, /\$VECTRABOT_NEW_SESSION/);
  assert.match(script, /VECTRABOT_HOST_ADDR=0\.0\.0\.0:8790/);
  assert.match(script, /VECTRABOT_RUST_NORMAL_CHAT=1/);
  assert.match(script, /CHATBIN="\$D\/bin\/vectra-chat"/);
  assert.match(script, /VECTRABOT_RUST_CHAT_BIN="\$CHATBIN"/);
  assert.match(script, /VECTRABOT_RUST_CHAT_DB=/);
  assert.doesNotMatch(script, /VECTRABOT_ALLOW_SUPERCHARGE_CHAT=1/);
  assert.doesNotMatch(script, /8788/, "the wake doorbell port stays untouched");
});

test("sessions rotate, the host starts once, and a healthy current host is reused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-host-"));
  const port = await freePort();
  mkdirSync(join(dir, "bin"), { recursive: true });
  // Stand-in host: answers /health like the real one and records its environment.
  const fake = join(dir, "bin", "sandbox-host");
  writeFileSync(fake, `#!/usr/bin/env bash
env | grep '^VECTRABOT_' | sed 's/=.*//' | sort > ${dir}/host-env-names
exec python3 -c 'import http.server,sys
class H(http.server.BaseHTTPRequestHandler):
  def do_GET(self):
    self.send_response(200); self.end_headers(); self.wfile.write(b"{\\"service\\":\\"sandbox-host\\"}")
  def log_message(self,*a): pass
http.server.HTTPServer(("127.0.0.1", ${port}), H).serve_forever()'
`);
  chmodSync(fake, 0o755);
  const script = localScript(dir, port).replaceAll(`${dir}/bin/sandbox-host`, fake);
  const env = (n: number) => ({ VECTRABOT_NEW_SESSION: `${"s".repeat(40)}${n}`, VECTRABOT_NEW_LABEL: `dev${n}`, VECTRABOT_CLOUD_TOKEN: "cloud-token-value", VECTRABOT_WANT_SHA: "abc" });
  try {
    const first = run(script, env(0));
    assert.match(first.stdout, /HOST_STARTED/, first.stdout + first.stderr);
    const second = run(script, env(1));
    assert.match(second.stdout, /HOST_REUSED/, second.stdout + second.stderr);
    for (let i = 2; i < HOST_MAX_SESSIONS + 3; i++) run(script, env(i));
    const lines = readFileSync(join(dir, "sessions"), "utf8").trim().split("\n");
    assert.equal(lines.length, HOST_MAX_SESSIONS);
    assert.equal(lines.at(-1), `${"s".repeat(40)}${HOST_MAX_SESSIONS + 2} dev${HOST_MAX_SESSIONS + 2}`);
    assert.equal(readFileSync(join(dir, "cloud-token"), "utf8"), "cloud-token-value");
    assert.equal((readFileSync(join(dir, "sessions")).length > 0), true);
    assert.deepEqual(readFileSync(join(dir, "host-env-names"), "utf8").trim().split("\n"), [
      "VECTRABOT_CLOUD_TOKEN", "VECTRABOT_HOST_ADDR", "VECTRABOT_PIDFILE", "VECTRABOT_RUST_CHAT_BIN",
      "VECTRABOT_RUST_CHAT_DB", "VECTRABOT_RUST_NORMAL_CHAT", "VECTRABOT_SESSION_FILE", "VECTRABOT_UPDATE_LOCK", "VECTRABOT_WORKSPACE",
    ]);
    const upgraded = run(script, { ...env(99), VECTRABOT_WANT_SHA: "def" });
    assert.match(upgraded.stdout, /HOST_STARTED/, "a new binary digest restarts the host");
  } finally {
    const pid = readFileSync(join(dir, "host.pid"), "utf8").trim();
    try { process.kill(Number(pid)); } catch { /* already gone */ }
  }
});

test("the reuse probe is one script, reuses a healthy host, and does not kill on a miss", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-reuse-"));
  const script = hostReuseProbeScript();
  assert.equal(spawnSync("bash", ["-n"], { input: script }).status, 0);
  assert.doesNotMatch(script, /Bearer|[A-Za-z0-9_-]{40,}/);
  assert.match(script, /\$VECTRABOT_NEW_SESSION/);
  assert.match(script, /\$VECTRABOT_CLOUD_TOKEN/);
  assert.match(script, /\$VECTRABOT_WANT_SHA/);
  assert.match(script, /VECTRABOT_WANT_CHAT_SHA/);
  assert.doesNotMatch(script, /(^|\n)kill /);
  assert.match(hostStartScript({ skipSessionAppend: true }), /HOST_REUSED/);
  assert.doesNotMatch(hostStartScript({ skipSessionAppend: true }), /sessions\.next/);

  const child = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  child.unref();
  const pid = String(child.pid);
  writeFileSync(join(dir, "host.pid"), `${pid}\n`);
  writeFileSync(join(dir, "host.sha"), "abc");
  writeFileSync(join(dir, "chat.sha"), "def");
  const withCurl = (body: string) => `curl() { printf '%s' '{"service":"sandbox-host"}'; }\n${body}`;
  const localized = withCurl(localize(script, dir, 9));
  const env = {
    VECTRABOT_NEW_SESSION: "s".repeat(43),
    VECTRABOT_NEW_LABEL: "pc",
    VECTRABOT_CLOUD_TOKEN: "cloud-token-value",
    VECTRABOT_WANT_SHA: "abc",
    VECTRABOT_WANT_CHAT_SHA: "def",
  };
  try {
    const reused = run(localized, env);
    assert.equal(reused.status, 0, reused.stderr);
    assert.match(reused.stdout, /HOST_REUSED/);
    assert.match(reused.stdout, /HOST_OK/);
    assert.equal(readFileSync(join(dir, "sessions"), "utf8").trim(), `${"s".repeat(43)} pc`);
    assert.equal(readFileSync(join(dir, "cloud-token"), "utf8"), "cloud-token-value");
    const mode = spawnSync("stat", ["-c", "%a", join(dir, "sessions")], { encoding: "utf8" });
    assert.equal(mode.stdout.trim(), "600");

    const miss = run(localized, { ...env, VECTRABOT_NEW_SESSION: "t".repeat(43), VECTRABOT_WANT_CHAT_SHA: "nope" });
    assert.equal(miss.status, 0, miss.stderr);
    assert.match(miss.stdout, /HOST_MISS/);
    assert.match(miss.stdout, /HOST_MISS_REASON=chat-sha/);
    assert.doesNotMatch(miss.stdout, /HOST_REUSED/);
    assert.equal(readFileSync(join(dir, "sessions"), "utf8").trim().split("\n").length, 2);
    assert.equal(spawnSync("kill", ["-0", pid]).status, 0, "a miss must not kill the host");

    const skipped = run(withCurl(localize(hostStartScript({ skipSessionAppend: true }), dir, 9)), {
      ...env,
      VECTRABOT_NEW_SESSION: "u".repeat(43),
    });
    assert.match(skipped.stdout, /HOST_REUSED/, skipped.stdout + skipped.stderr);
    assert.equal(readFileSync(join(dir, "sessions"), "utf8").trim().split("\n").length, 2, "fallback must not append the session twice");
  } finally {
    try { process.kill(Number(pid)); } catch { /* already gone */ }
  }
});

test("only generated session tokens and safe labels are accepted", () => {
  assert.equal(validSessionToken("a".repeat(43)), true);
  assert.equal(validSessionToken("short"), false);
  assert.equal(validSessionToken("a".repeat(40) + "' ;rm"), false);
  assert.equal(validLabel("pc; rm -rf"), "pcrm-rf");
  assert.equal(validLabel(undefined), "device");
});

test("the binary must be a Linux executable and match a pinned digest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-bin-"));
  const elf = Buffer.concat([Buffer.from("\x7fELF", "latin1"), Buffer.alloc(2048, 1)]);
  writeFileSync(join(dir, "ok"), elf);
  writeFileSync(join(dir, "script"), "#!/bin/sh\n".padEnd(2048, "x"));
  const ok = await loadHostBinary({ VECTRABOT_HOST_BINARY: join(dir, "ok") });
  assert.equal(ok.sha256.length, 64);
  await assert.rejects(loadHostBinary({ VECTRABOT_HOST_BINARY: join(dir, "script") }), /Linux executable/);
  await assert.rejects(loadHostBinary({ VECTRABOT_HOST_BINARY: join(dir, "ok"), VECTRABOT_HOST_SHA256: "0".repeat(64) }), /does not match/);
  await assert.rejects(loadHostBinary({ VECTRABOT_HOST_URL: "https://example.invalid/host" }), /SHA256 is required/);
  const fetched = await loadHostBinary(
    { VECTRABOT_HOST_URL: "https://example.invalid/host2", VECTRABOT_HOST_SHA256: ok.sha256 },
    (async () => new Response(elf)) as typeof fetch,
  );
  assert.equal(fetched.sha256, ok.sha256);
  await assert.rejects(loadHostBinary({}, fetch, join(dir, "missing")), /not configured/);
  // With no env, the copy baked into the image is used.
  const baked = await loadHostBinary({}, fetch, join(dir, "ok"));
  assert.equal(baked.sha256, ok.sha256);
});

test("the chat engine is loaded from the gateway image, and missing means null", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-chat-"));
  const elf = Buffer.concat([Buffer.from("\x7fELF", "latin1"), Buffer.alloc(2048, 2)]);
  writeFileSync(join(dir, "vectra-chat"), elf);
  const baked = await loadChatBinary({}, join(dir, "vectra-chat"));
  assert.equal(baked?.bytes.length, elf.length);
  assert.equal(await loadChatBinary({}, join(dir, "missing")), null);
  writeFileSync(join(dir, "script"), "#!/bin/sh\n".padEnd(2048, "x"));
  await assert.rejects(loadChatBinary({ VECTRA_CHAT_BINARY: join(dir, "script") }), /Linux executable/);
});
