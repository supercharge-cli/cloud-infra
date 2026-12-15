import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runtimeHasWork } from "./runtime-activity.js";

type Release = { digest: string; bytes: Buffer; version: number };
const maxSize = 64 * 1024 * 1024;

export function parseRelease(data: string, pem: string): Release {
  const { version, signature, archive } = JSON.parse(data);
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519" || !Number.isSafeInteger(version) || version < 1)
    throw new Error("Invalid runtime release metadata");
  const bytes = Buffer.from(archive, "base64");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (!bytes.length || bytes.length > maxSize ||
      !verify(null, Buffer.from(`vectra-runtime-v1:${version}:${digest}`), key, Buffer.from(signature, "base64")))
    throw new Error("Runtime verification failed");
  return { bytes, digest, version };
}

let cached: Release | undefined;
let nextCheck = 0;
let fetching: Promise<Release> | undefined;

async function loadRelease(url: string, key: string) {
  if (new URL(url).protocol !== "https:") throw new Error("HTTPS required");
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Runtime feed unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxSize * 1.4) throw new Error("Runtime feed too large");
    chunks.push(chunk);
  }
  const release = parseRelease(Buffer.concat(chunks).toString(), key);
  if (cached && (release.version < cached.version ||
      (release.version === cached.version && release.digest !== cached.digest)))
    throw new Error("Runtime version conflict");
  cached = release;
  return release;
}

type Target = {
  id: string;
  idle: () => Promise<boolean>;
  run: (command: string) => Promise<string>;
  write: (path: string, data: Buffer) => Promise<void>;
};

export function updateIdle(status: unknown) {
  const state = status as { runtimeUpdates?: number; turn?: { busy?: boolean }; backgroundTasks?: unknown[] };
  return state?.runtimeUpdates === 1 && state.turn?.busy === false &&
    Array.isArray(state.backgroundTasks) && !runtimeHasWork(status);
}

const active = new Set<string>();
const checked = new Map<string, number>();

export async function reconcileRuntime(target: Target) {
  const url = process.env.VECTRA_RUNTIME_FEED;
  const key = process.env.VECTRA_RUNTIME_PUBLIC_KEY?.replaceAll("\\n", "\n");
  const scope = process.env.VECTRA_RUNTIME_TARGETS?.split(",").map(id => id.trim());
  if (!url || !key || !(scope?.includes("*") || scope?.includes(target.id))) return;
  if (active.size >= 2 || active.has(target.id) || (checked.get(target.id) || 0) > Date.now()) return;
  active.add(target.id);
  try {
    if (Date.now() >= nextCheck && !fetching) {
      nextCheck = Date.now() + 60000;
      fetching = loadRelease(url, key).finally(() => { fetching = undefined; });
    }
    const release = await fetching || cached;
    if (!release) return;
    const { digest, version, bytes } = release;
    const state = await target.run("cd ~/.vectrabot && (cat runtime/version 2>/dev/null || echo 0) && (readlink runtime/current || echo none) && (cat runtime/rejected 2>/dev/null || echo 0)");
    const [installed, path, rejected] = state.trim().split("\n");
    if (!/^\d+$/.test(installed) || Number(installed) > version || Number(rejected) >= version) return;
    if (Number(installed) === version && path?.endsWith("/" + digest)) return;
    if (Number(installed) === version) throw new Error("Conflicting runtime version");
    const manager = await readFile(new URL("../runtime-manager.py", import.meta.url), "base64");
    const file = "/tmp/vectra-" + randomUUID() + ".zip";
    if (!await target.idle()) return;
    await target.write(file, bytes);
    if (!await target.idle()) {
      await target.run("rm -f " + file);
      return;
    }
    const result = await target.run(`echo ${manager} | base64 -d | python3 -I - ${file} ${digest} ${version}`);
    console.info("[runtime]", target.id, version, ["installed","current","busy","rolled-back","stale","rejected"].includes(result.trim()) ? result.trim() : "failed");
  } finally {
    active.delete(target.id);
    checked.set(target.id, Date.now() + 60000);
    for (const [id, expiry] of checked) if (expiry < Date.now()) checked.delete(id);
  }
}
