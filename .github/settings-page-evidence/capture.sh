#!/bin/bash
# Launch the packaged app with a placeholder key and capture Settings over CDP.
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'
rm -rf "$HOME/.dsh"
# A placeholder key skips the welcome screen; no model request is sent.
mkdir -p "$HOME/.dsh"
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$HOME/.dsh/.env"
DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 > "$out/app.log" 2>&1 &
sleep 20
DSH_APP_PROCESS="$proc" node "$scripts/capture.mjs" "$label" "$out" > "$out/capture.log" 2>&1
pkill -f "$proc"
exit 0
