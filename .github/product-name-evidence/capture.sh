#!/bin/bash
# Launch the packaged app twice: without a key for the Welcome API-key step, then with a placeholder key for Settings.
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'

rm -rf "$HOME/.dsh"
unset DEEPSEEK_API_KEY
"$app/Contents/MacOS/$proc" --remote-debugging-port=9222 > "$out/app-welcome.log" 2>&1 &
sleep 20
node "$scripts/capture.mjs" welcome "$label" "$out" > "$out/capture-welcome.log" 2>&1
pkill -f "$proc"; sleep 5; pkill -9 -f "$proc"; sleep 2

# A placeholder key skips the welcome screen; no model request is sent.
mkdir -p "$HOME/.dsh"
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$HOME/.dsh/.env"
DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 > "$out/app-main.log" 2>&1 &
sleep 20
node "$scripts/capture.mjs" main "$label" "$out" > "$out/capture-main.log" 2>&1
screencapture -x "$out/screen-final.png"
pkill -f "$proc"
exit 0
