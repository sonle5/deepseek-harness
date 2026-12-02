#!/bin/bash
# Temporary evidence capture for Issue 149: launch the packaged app on a fresh home against a stub model
# endpoint and capture the dark-theme surfaces.
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'
node "$scripts/fake-llm.mjs" 18149 > "$out/fake-llm.log" 2>&1 &
rm -rf "$HOME/.dsh"
mkdir -p "$HOME/.dsh"
# A placeholder key skips the welcome screen; model requests go to the local stub.
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\nDEEPSEEK_BASE_URL=http://127.0.0.1:18149\n' > "$HOME/.dsh/.env"
mkdir -p "$HOME/Documents/deepseek-harness/default-workspace"
"$app/Contents/MacOS/$proc" --remote-debugging-port=9222 >> "$out/app.log" 2>&1 &
sleep 25
osascript -e "tell application \"$proc\" to activate"
node "$scripts/capture.mjs" cdp "$out" > "$out/capture.log" 2>&1
pkill -f "$proc"
exit 0
