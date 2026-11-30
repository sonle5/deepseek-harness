#!/bin/bash
# Seed two recorded edit Sessions, then capture the packaged app's edit diff cards (Issue 101).
set +e -x
label=$1; out=$2; scripts=$3
mkdir -p "$out"
find apps/desktop/.desktop-build -maxdepth 8 -name 'Nexus Superharness.app' -print > "$out/found.txt" 2>/dev/null
app=$(head -1 "$out/found.txt")
[ -n "$app" ] || { echo "no packaged app" > "$out/error.txt"; exit 0; }
proc='Nexus Superharness'

project="$HOME/Projects/demo-app"
mkdir -p "$HOME/.dsh/sessions" "$project/src/settings"
printf 'mode=RELEASE\nlevel=info\n' > "$project/config.txt"
cp "$project/config.txt" "$project/src/settings/large.txt"
cp "$scripts/seed.ts" apps/web/tests/zz-evidence-seed.ts
pnpm exec tsx apps/web/tests/zz-evidence-seed.ts "$HOME/.dsh/sessions" \
  "snapshots/web/diff-bounded/session.v3.jsonl::$project::Bounded diff example" \
  "snapshots/session/fs-edit/session.v3.jsonl::$project::Switch config to release" > "$out/seed.log" 2>&1

printf 'DEEPSEEK_API_KEY=sk-evidence-placeholder\n' > "$HOME/.dsh/.env"
DEEPSEEK_API_KEY=sk-evidence-placeholder "$app/Contents/MacOS/$proc" --remote-debugging-port=9222 > "$out/app.log" 2>&1 &
sleep 20
node "$scripts/drive.mjs" "$label" "$out" > "$out/capture.log" 2>&1
screencapture -x "$out/screen-final.png"
pkill -f "$proc"
exit 0
