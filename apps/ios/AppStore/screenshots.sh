#!/bin/sh
# App Store screenshots (6.9", 1320x2868) against the App Review demo; see review-demo/README.md.
#   sh apps/ios/AppStore/screenshots.sh '<invite link>' <output folder>
# The demo password comes from the macOS keychain (ownshell-review / demo_password).
set -eu
invite=$1 out=$2
export DEVELOPER_DIR=${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}
cd "$(dirname "$0")/.."
device=$(xcrun simctl list devices available | grep -m1 'iPhone .* Pro Max' | grep -oE '[0-9A-F-]{36}')
xcrun simctl boot "$device" 2>/dev/null || true
xcrun simctl bootstatus "$device" -b >/dev/null
xcrun simctl status_bar "$device" override --time 9:41 --dataNetwork wifi --wifiBars 3 --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100
result=$(mktemp -d)/shots.xcresult
TEST_RUNNER_OWNSHELL_INVITE=$invite \
TEST_RUNNER_OWNSHELL_DEMO_PASSWORD=$(security find-generic-password -s ownshell-review -a demo_password -w) \
  xcodebuild test -project OwnShell.xcodeproj -scheme OwnShell -destination "id=$device" -parallel-testing-enabled NO \
  -only-testing:OwnShellUITests/StoreScreenshotsUITests -resultBundlePath "$result" -skipPackagePluginValidation -quiet
mkdir -p "$out"
xcrun xcresulttool export attachments --path "$result" --output-path "$out"
# Name the files after the screenshot names in the test.
python3 - "$out" <<'PY'
import json, os, sys
out = sys.argv[1]
for test in json.load(open(os.path.join(out, 'manifest.json'))):
    for a in test['attachments']:
        os.replace(os.path.join(out, a['exportedFileName']), os.path.join(out, a['suggestedHumanReadableName'].split('_')[0] + '.png'))
os.remove(os.path.join(out, 'manifest.json'))
PY
ls "$out"  # store order: the file names (1 = first on the store page)
