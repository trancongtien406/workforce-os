#!/bin/bash
# Sets up the prototype in ~/wfos-cua/zalo-call (override with ZALO_CALL_HOME): venv, Python app, Swift helpers.
# BlackHole needs an admin password to install (brew asks for it); this script never types one.
set -euo pipefail
HOME_DIR="${ZALO_CALL_HOME:-$HOME/wfos-cua/zalo-call}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME_DIR/logs" "$HOME_DIR/app"
[ -d "$HOME_DIR/venv" ] || /opt/homebrew/bin/python3.12 -m venv "$HOME_DIR/venv"
"$HOME_DIR/venv/bin/pip" install -q -r "$HERE/python/requirements.txt"
rsync -a --delete --exclude tests --exclude __pycache__ "$HERE/python/" "$HOME_DIR/app/"
"$HERE/swift/build.sh" "$HOME_DIR/bin"
[ -f "$HOME_DIR/.env" ] || { cp "$HERE/.env.example" "$HOME_DIR/.env"; chmod 600 "$HOME_DIR/.env"; }
system_profiler SPAudioDataType 2>/dev/null | grep -q "BlackHole 2ch" && echo "BlackHole 2ch: present" || echo "BlackHole 2ch: missing — run: brew install blackhole-2ch (asks for your admin password)"
echo "installed in $HOME_DIR"
