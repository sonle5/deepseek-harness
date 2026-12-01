#!/bin/bash
# Temporary evidence capture for Issue 140: launch the packaged app, turn on Change requests & worktrees, and capture
# the worktree flow on a scratch Git repository.
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'
rm -rf "$HOME/.dsh"
mkdir -p "$HOME/.dsh"
# A placeholder key skips the welcome screen; the model request fails after the worktree is created.
printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$HOME/.dsh/.env"
# The scratch project: a Git repository with an ignored `.env` that `.worktreeinclude` asks to copy.
# Desktop adopts this existing directory as the first-use default Workspace.
repo="$HOME/Documents/deepseek-harness/default-workspace"
rm -rf "$repo"; mkdir -p "$repo"
git -C "$repo" init -q -b main
git -C "$repo" config user.email evidence@example.com
git -C "$repo" config user.name Evidence
printf '.env\n' > "$repo/.gitignore"
printf '.env\n' > "$repo/.worktreeinclude"
printf '# Evidence repo\n' > "$repo/README.md"
git -C "$repo" add .gitignore .worktreeinclude README.md
git -C "$repo" commit -qm 'Initial commit'
printf 'API_TOKEN=copied-by-worktreeinclude\n' > "$repo/.env"
repo=$(cd "$repo" && pwd -P)
launch() {
  DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 >> "$out/app.log" 2>&1 &
  sleep 20
}
launch
mode=$(node "$scripts/enable.mjs" "$label" "$out" 2> "$out/enable.log" | tail -1)
echo "enable: $mode" >> "$out/enable.log"
if [ "$mode" = restart ]; then
  osascript -e "tell application \"$proc\" to quit"
  sleep 10
  pkill -f "$proc"
  sleep 5
  launch
fi
osascript -e "tell application \"$proc\" to activate"
node "$scripts/capture.mjs" "$label" "$out" "$repo" > "$out/capture.log" 2>&1
git -C "$repo" worktree list > "$out/worktree-list.txt" 2>&1
git -C "$repo" branch --list > "$out/branches.txt" 2>&1
pkill -f "$proc"
exit 0
