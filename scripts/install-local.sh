#!/bin/sh
set -eu
root=$(CDPATH= cd "$(dirname "$0")/.." && pwd)
bin_dir="${T3_SYNC_BIN_DIR:-$HOME/.local/bin}"
replace=false
[ "$#" -le 1 ] || { echo 'Usage: install-local.sh [--replace]' >&2; exit 2; }
case "${1:-}" in '' ) ;; --replace) replace=true ;; *) echo 'Usage: install-local.sh [--replace]' >&2; exit 2 ;; esac
(cd "$root" && bun run build:js && bun scripts/portable-bin.ts)
mkdir -p "$bin_dir"
for name in t3-sync t3-codex-sync; do
  case "$name" in t3-sync) target="$root/lib/cli-unix.js" ;; *) target="$root/lib/legacy-unix.js" ;; esac
  dest="$bin_dir/$name"
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$target" ]; then continue; fi
  if [ -d "$dest" ] || { { [ -e "$dest" ] || [ -L "$dest" ]; } && [ "$replace" = false ]; }; then
    echo "Refusing to replace existing $dest. Use --replace after reviewing it." >&2
    exit 1
  fi
done
backup="${XDG_DATA_HOME:-$HOME/.local/share}/t3-sync/backups/$(date +%Y%m%d-%H%M%S)-$$"
for name in t3-sync t3-codex-sync; do
  case "$name" in t3-sync) target="$root/lib/cli-unix.js" ;; *) target="$root/lib/legacy-unix.js" ;; esac
  dest="$bin_dir/$name"
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$target" ]; then echo "$name is already installed."; continue; fi
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    mkdir -p "$backup"; cp -Pp "$dest" "$backup/$name"; echo "Backed up $dest to $backup/$name"
  fi
  temp="$dest.t3-sync-install-$$"
  ln -s "$target" "$temp"
  mv -f "$temp" "$dest"
  echo "Installed $name at $target"
done
case ":$PATH:" in *":$bin_dir:"*) ;; *) echo "Add $bin_dir to PATH to use these commands." ;; esac
