#!/bin/bash
# WorkforceOS Zalo call: the ONE persistent watch job (launchd LaunchAgent com.workforceos.zalo-call-watch, KeepAlive).
# Loop: while <home>/watch.json says enabled, run `run.py watch` (auto-play the clip when a call connects; --answer when
# watch.json says auto_answer). While disabled (the in-app switch), wait and check again. Settings are re-read every 2 s,
# so flipping the in-app switch or the auto-answer checkbox takes effect without touching launchd.
HOME_DIR="${ZALO_CALL_HOME:-$HOME/wfos-cua/zalo-call}"
SETTINGS="$HOME_DIR/watch.json"
PY="$HOME_DIR/venv/bin/python"
RUN="$HOME_DIR/app/run.py"
child=""

setting() { # key default
  if [ -f "$SETTINGS" ]; then
    "$PY" -c 'import json,sys
try: v=json.load(open(sys.argv[1])).get(sys.argv[2])
except Exception: v=None
print(sys.argv[3] if v is None else ("1" if v is True else "0" if v is False else v))' "$SETTINGS" "$1" "$2"
  else echo "$2"; fi
}

stop_child() { [ -n "$child" ] && kill -TERM "$child" 2>/dev/null; wait "$child" 2>/dev/null; child=""; }
trap 'stop_child; exit 0' TERM INT

echo "$(date '+%FT%T%z') supervisor start pid $$"
while true; do
  enabled="$(setting enabled 1)"; answer="$(setting auto_answer 1)"; clip="$(setting clip mau-mac-dinh.wav)"
  if [ "$enabled" = "1" ]; then
    if [ -z "$child" ] || ! kill -0 "$child" 2>/dev/null; then
      args=(watch --clip "$clip"); [ "$answer" = "1" ] && args+=(--answer)
      echo "$(date '+%FT%T%z') start run.py ${args[*]}"
      "$PY" "$RUN" "${args[@]}" >/dev/null 2>&1 &
      child=$!; started_answer="$answer"
    elif [ "$answer" != "$started_answer" ]; then
      echo "$(date '+%FT%T%z') auto_answer changed -> restart watch"; stop_child; continue
    fi
  elif [ -n "$child" ]; then
    echo "$(date '+%FT%T%z') disabled by the in-app switch -> stop watch"; stop_child
  fi
  sleep 2 & wait $!
done
