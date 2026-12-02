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
# Isolated profile: CoreFoundation reads CFFIXED_USER_HOME for appData, so set all three.
ROOT="$out/profile"
rm -rf "$ROOT"; mkdir -p "$ROOT/home/.dsh"
# A placeholder key skips the welcome screen; no model request is sent.
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$ROOT/home/.dsh/.env"
# Desktop adopts this directory as the first-use default Workspace, which gives the sidebar a project row.
mkdir -p "$ROOT/home/Documents/deepseek-harness/default-workspace"
# The after leg packages the evidence workflow's own revision; align the worktree with what is installed so first-use
# adoption matches (the packed repository points at the build machine's worktree).
if [ "$label" = after ]; then
  repo="$ROOT/home/Documents/deepseek-harness/default-workspace"
  (cd "$repo" && git init -q -b main && git fetch -q --depth 1 "https://github.com/$GITHUB_REPOSITORY.git" "$(cat "$out/source-sha.txt")" \
    && git checkout -q -B "evidence-$label" FETCH_HEAD) 2>/dev/null
fi
CFFIXED_USER_HOME="$ROOT/home" HOME="$ROOT/home" DSH_HOME="$ROOT/home/.dsh" \
  DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 >> "$out/app.log" 2>&1 &
sleep 20
osascript -e "tell application \"$proc\" to activate"
node "$scripts/capture.mjs" "$label" "$out" > "$out/capture.log" 2>&1
pkill -f "$proc"
exit 0
