#!/usr/bin/env bash
# Puts the third-party payloads listed in payloads.lock into this checkout.
#
# The files live in a separate, private repository because their redistribution
# rights are not documented. Every file is checked against its SHA-256 in
# payloads.lock before and after it is copied.
#
# Source, in order of preference:
#   CHIMERA_PAYLOADS_DIR   an existing checkout or copy of the payload files
#   CHIMERA_PAYLOADS_REPO  a Git URL of the payload repository
#   otherwise              the origin remote of this checkout with its last path
#                          segment "chimera" replaced by "chimera-payloads"
#
# Usage: scripts/fetch-payloads.sh [--check]
#   --check  only verify the files already in place; download nothing.
set -Eeuo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
lock="$root/payloads.lock"
cache="$root/.cache/chimera-payloads"
mode="fetch"
case "${1:-}" in
  "") ;;
  --check) mode="check" ;;
  *) echo "Usage: $0 [--check]" >&2; exit 2 ;;
esac

if command -v sha256sum >/dev/null 2>&1; then
  hash_file() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  hash_file() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  echo "Neither sha256sum nor shasum is available" >&2
  exit 1
fi

# A Windows checkout may add CR line endings; ignore them.
lock_lines() { tr -d '\r' < "$lock"; }

revision="$(lock_lines | sed -n 's/^# revision \([0-9a-f]\{40\}\)$/\1/p')"
if [[ -z "$revision" ]]; then
  echo "payloads.lock has no '# revision <commit>' line" >&2
  exit 1
fi

entries() { lock_lines | grep -E '^[0-9a-f]{64}  '; }

check_tree() {
  local base="$1" missing=0 expected path actual
  while read -r expected path; do
    if [[ ! -f "$base/$path" ]]; then
      echo "missing  $path"
      missing=1
      continue
    fi
    actual="$(hash_file "$base/$path")"
    if [[ "$actual" != "$expected" ]]; then
      echo "mismatch $path"
      missing=1
    fi
  done < <(entries)
  return "$missing"
}

if [[ "$mode" == "check" ]]; then
  if check_tree "$root"; then
    echo "All $(entries | wc -l | tr -d ' ') payloads are in place."
    exit 0
  fi
  echo "Some payloads are missing or differ. Run: npm run payloads:fetch" >&2
  exit 1
fi

if [[ -n "${CHIMERA_PAYLOADS_DIR:-}" ]]; then
  source_dir="$CHIMERA_PAYLOADS_DIR"
else
  url="${CHIMERA_PAYLOADS_REPO:-}"
  if [[ -z "$url" ]]; then
    origin="$(git -C "$root" remote get-url origin 2>/dev/null || true)"
    if [[ "$origin" =~ ^(.*[/:])chimera(\.git)?$ ]]; then
      url="${BASH_REMATCH[1]}chimera-payloads.git"
    else
      echo "Set CHIMERA_PAYLOADS_REPO or CHIMERA_PAYLOADS_DIR; the origin remote does not end in 'chimera'." >&2
      exit 1
    fi
  fi
  if [[ ! -d "$cache/.git" ]]; then
    mkdir -p "$(dirname "$cache")"
    git -c core.autocrlf=false clone --quiet --no-checkout "$url" "$cache"
  fi
  git -C "$cache" config core.autocrlf false
  if ! git -C "$cache" cat-file -e "$revision^{commit}" 2>/dev/null; then
    git -C "$cache" fetch --quiet origin
  fi
  git -C "$cache" -c advice.detachedHead=false checkout --quiet --force "$revision"
  source_dir="$cache"
fi

if ! check_tree "$source_dir" >&2; then
  echo "The payload source does not match payloads.lock" >&2
  exit 1
fi

copied=0
while read -r expected path; do
  target="$root/$path"
  if [[ -f "$target" && "$(hash_file "$target")" == "$expected" ]]; then
    continue
  fi
  mkdir -p "$(dirname "$target")"
  cp "$source_dir/$path" "$target.partial"
  mv -f "$target.partial" "$target"
  copied=$((copied + 1))
done < <(entries)

check_tree "$root" >&2
echo "Payloads ready ($copied copied, revision ${revision:0:12})."
