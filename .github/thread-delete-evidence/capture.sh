#!/bin/bash
# Temporary evidence capture for Issue 160 PR 2: launch the packaged app, delete a thread, then relaunch.
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'
rm -rf "$HOME/.dsh"
mkdir -p "$HOME/.dsh"
# A placeholder key skips the welcome screen; each model request fails, and the thread stays listed.
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$HOME/.dsh/.env"
mkdir -p "$HOME/Documents/deepseek-harness/default-workspace"
DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 >> "$out/app.log" 2>&1 &
sleep 20
osascript -e "tell application \"$proc\" to activate"
node "$scripts/capture.mjs" "$label" "$out" > "$out/capture.log" 2>&1
# Relaunch from the same storage root: a deleted thread must not come back.
DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 >> "$out/app.log" 2>&1 &
sleep 20
osascript -e "tell application \"$proc\" to activate"
node "$scripts/relaunch.mjs" "$label" "$out" > "$out/relaunch.log" 2>&1
pkill -f "$proc"
exit 0
