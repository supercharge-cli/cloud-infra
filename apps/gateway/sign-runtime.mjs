import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const [versionArg, archivePath, keyPath] = process.argv.slice(2);
const version = Number(versionArg);
if (!Number.isSafeInteger(version) || version < 1 || !keyPath)
  throw new Error("Usage: node sign-runtime.mjs VERSION bundle.zip private.pem > release.json");
const key = createPrivateKey(readFileSync(keyPath));
const bytes = readFileSync(archivePath);
if (key.asymmetricKeyType !== "ed25519" || !bytes.length || bytes.length > 64 * 1024 * 1024)
  throw new Error("Expected Ed25519 key and archive up to 64 MiB");
const digest = createHash("sha256").update(bytes).digest("hex");
const signature = sign(null, Buffer.from(`vectra-runtime-v1:${version}:${digest}`), key);
process.stdout.write(JSON.stringify({ version, signature: signature.toString("base64"), archive: bytes.toString("base64") }));
