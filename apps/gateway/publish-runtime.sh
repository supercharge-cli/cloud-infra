#!/usr/bin/env bash
# Run from release CI after a successful template canary.
set -euo pipefail
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
python3 - "${1:?runtime directory required}" "$stage/runtime.zip" <<'PY'
from pathlib import Path
import stat, sys, zipfile
root = Path(sys.argv[1]).resolve(strict=True)
assert (root/"health").is_file() and (root/"health").stat().st_mode & stat.S_IXUSR
with zipfile.ZipFile(sys.argv[2],"w",zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(root.rglob("*")):
        name=path.relative_to(root)
        if path.is_symlink() or any(part.startswith(".") for part in name.parts):
            raise ValueError("runtime directory must contain only release files")
        if path.is_dir():
            continue
        if not path.is_file() or path.suffix in (".pem",".key",".env"):
            raise ValueError("unsupported release file")
        archive.write(path,name)
PY
node "$here/sign-runtime.mjs" "${VECTRA_RUNTIME_VERSION:?}" "$stage/runtime.zip" "${VECTRA_RUNTIME_SIGNING_KEY_FILE:?}" >"$stage/release.json"
if [[ -n "${VECTRA_RUNTIME_UPLOAD_URL:-}" ]]; then
  node --input-type=module - "$stage/release.json" <<'JS'
import { readFileSync } from 'node:fs';
const url = new URL(process.env.VECTRA_RUNTIME_UPLOAD_URL);
if (url.protocol !== 'https:') throw Error("HTTPS required");
const response = await fetch(url, {method:"PUT", redirect:"error", body:readFileSync(process.argv[2]), signal:AbortSignal.timeout(120000)}).catch(()=>null);
if (!response?.ok) throw Error("Release upload failed");
JS
else
  cat "$stage/release.json"
fi
