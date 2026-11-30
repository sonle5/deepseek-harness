#!/bin/bash
# Temporary evidence capture for Issue 124: launch the packaged app, open its app menu and Services submenu, and screenshot them.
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
# Wait for the workspace so the menu reflects the entered-workspace state.
node "$scripts/wait.mjs" "$label" > "$out/wait.log" 2>&1
sleep 3
ui() { osascript -e "tell application \"System Events\" to tell process \"$proc\"" -e "$1" -e 'end tell'; }
osascript -e "tell application \"$proc\" to activate"
sleep 2
ui 'get name of every menu bar item of menu bar 1' > "$out/menu-bar.txt" 2>&1
# Clicking a menu bar item blocks until the menu closes, so open it from a background osascript.
ui 'click menu bar item 2 of menu bar 1' > "$out/open-menu.log" 2>&1 &
sleep 3
screencapture -x "$out/app-menu.png"
ui 'get name of every menu item of menu 1 of menu bar item 2 of menu bar 1' > "$out/app-menu-items.txt" 2>&1
ui 'get enabled of every menu item of menu 1 of menu bar item 2 of menu bar 1' > "$out/app-menu-enabled.txt" 2>&1
# Highlight Services and open its submenu, which AppKit fills when it opens.
if grep -q 'Services' "$out/app-menu-items.txt"; then
  ui 'click menu item "Services" of menu 1 of menu bar item 2 of menu bar 1' > "$out/open-services.log" 2>&1 &
  sleep 3
  screencapture -x "$out/services-submenu.png"
  ui 'get name of every menu item of menu 1 of menu item "Services" of menu 1 of menu bar item 2 of menu bar 1' > "$out/services-items.txt" 2>&1
fi
osascript -e 'tell application "System Events" to key code 53' -e 'delay 0.5' -e 'tell application "System Events" to key code 53'
pkill -f "$proc"
exit 0
