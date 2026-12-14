#!/usr/bin/env bash
# Install already-built, trusted executables; never read or copy credentials.
set -euo pipefail
umask 077
if [[ $# != 2 ]]; then
  printf 'Usage: %s /absolute/path/to/vectra-chat /absolute/path/to/supercharge-with-vectra-bridge\n' "$0" >&2
  exit 2
fi
client=$1
companion=$2
for file in "$client" "$companion"; do
  [[ "$file" = /* && -f "$file" && -x "$file" ]] || {
    printf 'Both arguments must be absolute paths to executable files.\n' >&2
    exit 2
  }
done
target_dir="$HOME/.local/opt/vectra-chat"
bin_dir="$HOME/.local/bin"
digest=$(sha256sum < "$client")
digest=${digest%% *}
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
mkdir -p -- "$target_dir/$digest" "$bin_dir"
target="$target_dir/$digest/vectra-chat"
launcher="$bin_dir/vectra-chat"
tmp_bin=$(mktemp "$target_dir/$digest/.vectra-chat.XXXXXX")
tmp_launcher=""
cleanup() {
  rm -f -- "$tmp_bin"
  [[ -z "$tmp_launcher" ]] || rm -f -- "$tmp_launcher"
}
trap cleanup EXIT
install -m 0700 -- "$client" "$tmp_bin"
if [[ ! -e "$target" && ! -L "$target" ]]; then
  ln -- "$tmp_bin" "$target"
fi
[[ -f "$target" && ! -L "$target" ]] && cmp -s "$target" "$tmp_bin"
tmp_launcher=$(mktemp "$bin_dir/.vectra-chat.XXXXXX")
{
  printf '#!/usr/bin/env bash\n'
  printf 'if [[ -z ${VECTRA_SUPERCHARGE_BIN:-} ]]; then export VECTRA_SUPERCHARGE_BIN=%q; fi\n' "$companion"
  printf 'exec %q "$@"\n' "$target"
} > "$tmp_launcher"
chmod 0700 -- "$tmp_launcher"
if [[ ! -e "$launcher" && ! -L "$launcher" ]]; then
  ln -- "$tmp_launcher" "$launcher"
elif [[ -L "$launcher" ]] || ! cmp -s "$launcher" "$tmp_launcher"; then
  printf 'A different %s already exists; left it untouched. Test the versioned binary at %s.\n' "$launcher" "$target" >&2
  exit 1
fi
printf '%s\n' "$launcher"
