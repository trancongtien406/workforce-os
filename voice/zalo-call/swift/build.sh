#!/bin/bash
# Builds the two Swift helpers into $1 (default ~/wfos-cua/zalo-call/bin). Needs Xcode or the Command Line Tools.
set -euo pipefail
OUT="${1:-$HOME/wfos-cua/zalo-call/bin}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"
swiftc -O -target arm64-apple-macos14.2 -o "$OUT/zalo-tap" "$HERE/ZaloTap.swift"
swiftc -O -target arm64-apple-macos14.2 -o "$OUT/zalo-ax" "$HERE/ZaloAX.swift"
codesign -s - -f "$OUT/zalo-tap" "$OUT/zalo-ax" 2>/dev/null || true
echo "built $OUT/zalo-tap $OUT/zalo-ax"
