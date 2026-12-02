#!/bin/bash
# Temporary evidence capture for Issue 150: launch the packaged app and capture the composer, a menu and a dialog
# in the dark theme.
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'
rm -rf "$HOME/.dsh"
mkdir -p "$HOME/.dsh"
# A placeholder key skips the welcome screen; no model request is sent.
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$HOME/.dsh/.env"
# Desktop adopts this directory as the first-use default Workspace, which gives the sidebar a project row.
mkdir -p "$HOME/Documents/deepseek-harness/default-workspace"
# The after leg packages the evidence workflow's own revision; align the worktree with what is installed so first-use
# adoption matches (the packed repository points at the build machine's worktree).
if [ "$label" = after ]; then
  repo="$HOME/Documents/deepseek-harness/default-workspace"
  git -C "$repo" fetch -q --depth 1 origin "$(cat "$out/source-sha.txt")" 2>/dev/null \
    && git -C "$repo" checkout -q -B "evidence-$label" "$(cat "$out/source-sha.txt")"
fi
DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 >> "$out/app.log" 2>&1 &
sleep 20
osascript -e "tell application \"$proc\" to activate"
node "$scripts/capture.mjs" "$label" "$out" > "$out/capture.log" 2>&1
pkill -f "$proc"
exit 0
