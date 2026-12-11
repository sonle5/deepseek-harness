#!/usr/bin/env bash
# Build the app for the iOS Simulator and record labelled captures.
#
# Everything this script creates lives under $MOBILE_WORK (the workflow sets it
# to a directory in $RUNNER_TEMP); nothing outside it is started or removed.
# The captures are named for the commit they were taken from so a screenshot
# can be traced back to the build that produced it.
set -euo pipefail

: "${MOBILE_WORK:?set MOBILE_WORK to a writable directory under the runner temp}"
platform="${1:?usage: mobile-evidence.sh ios}"
out="$MOBILE_WORK/$platform"
mkdir -p "$out"

if [ "$platform" != ios ]; then
  echo "mobile-evidence: only the iOS Simulator is supported by this script" >&2
  exit 2
fi

app_root="$(cd "$(dirname "$0")/.." && pwd)"
commit="$(git -C "$app_root" rev-parse --short=12 HEAD)"
derived="$MOBILE_WORK/derived-$commit"
build_log="$out/build-$commit.log"
label="nexus-superharness-$commit"

# A device created for this commit only, so parallel evidence runs never share one.
device_name="Nexus Superharness $commit"
device_udid="$(xcrun simctl list devices available --json | /usr/bin/python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
for runtime, items in devices.items():
    for item in items:
        if item.get("name") == sys.argv[1] and item.get("isAvailable"):
            print(item["udid"])
            break
' "$device_name")"
if [ -z "$device_udid" ]; then
  runtime="$(xcrun simctl list runtimes available --json | /usr/bin/python3 -c '
import json, sys
runtimes = [r for r in json.load(sys.stdin)["runtimes"] if r.get("platform") == "iOS" and r.get("isAvailable")]
print(sorted(runtimes, key=lambda r: r.get("version", ""))[-1]["identifier"])
')"
  device_type="$(xcrun simctl list devicetypes --json | /usr/bin/python3 -c '
import json, sys
types = [t for t in json.load(sys.stdin)["devicetypes"] if t["identifier"].startswith("com.apple.CoreSimulator.SimDeviceType.iPhone")]
types.sort(key=lambda t: int("".join(c for c in t["identifier"].rsplit(".", 1)[-1][len("iPhone"):] if c.isdigit()) or 0))
print(types[0]["identifier"])
')"
  device_udid="$(xcrun simctl create "$device_name" "$device_type" "$runtime")"
  created="$device_udid"
fi

cleanup() {
  xcrun simctl shutdown "$device_udid" >/dev/null 2>&1 || true
  if [ -n "${created:-}" ]; then xcrun simctl delete "$created" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

xcodebuild \
  -workspace "$app_root/ios/NexusSuperharness.xcworkspace" \
  -scheme NexusSuperharness \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination "id=$device_udid" \
  -derivedDataPath "$derived" \
  build CODE_SIGNING_ALLOWED=NO >"$build_log" 2>&1

app="$(find "$derived/Build/Products" -maxdepth 3 -name '*.app' -type d | head -1)"
[ -n "$app" ] || { echo "mobile-evidence: no .app under $derived/Build/Products" >&2; exit 1; }

xcrun simctl boot "$device_udid"
xcrun simctl bootstatus "$device_udid" -b
xcrun simctl install "$device_udid" "$app"
xcrun simctl launch "$device_udid" com.onenexus.superharness
sleep 25
xcrun simctl io "$device_udid" screenshot "$out/1-launch-$label.png"
xcrun simctl spawn "$device_udid" log show --last 2m --predicate 'process == "Nexus Superharness"' >"$out/app-log-$label.txt" 2>/dev/null || true

echo "mobile-evidence: wrote captures to $out"
ls -1 "$out"
