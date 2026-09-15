#!/usr/bin/env bash
#
# Generate the Android project, then put back the one thing generating it
# removes.
#
# `tauri android init` writes `src-tauri/gen/android/` from a template, so
# anything hand-edited there is lost the next time anybody runs it — and the
# symptom is not a build failure but a feature that silently stops working. So
# the patch lives here and this script is the only documented way to init.
#
# Run it instead of `tauri android init`, every time.
set -euo pipefail

cd "$(dirname "$0")/.."

npm run tauri android init -- "$@"

MANIFEST=src-tauri/gen/android/app/src/main/AndroidManifest.xml
if [ ! -f "$MANIFEST" ]; then
  echo "no manifest at $MANIFEST — did the init fail?" >&2
  exit 1
fi

# **Cleartext traffic, for the robot's own address.**
#
# Android has blocked plaintext HTTP by default since API 28, and `mediad`
# signals over `ws://` on a private address that cannot have a certificate.
# This is the counterpart of `NSAllowsLocalNetworking` in `Info.ios.plist`, and
# it is blunter: Android's network security config matches on domains, and the
# robot's address is whatever DHCP gave it, so there is no narrower rule to
# write that would still work.
#
# Without it the drive screen fails with a WebSocket error and no other clue.
if grep -q 'usesCleartextTraffic' "$MANIFEST"; then
  echo "cleartext already permitted"
else
  # The BLE permissions need no patch: `tauri-plugin-blec` declares
  # BLUETOOTH_SCAN, BLUETOOTH_CONNECT and the location ones in its own
  # manifest, and Android's manifest merger folds them in.
  python3 - "$MANIFEST" <<'PY'
import re, sys
path = sys.argv[1]
text = open(path).read()
patched, count = re.subn(
    r'(<application\b)',
    r'\1\n        android:usesCleartextTraffic="true"',
    text,
    count=1,
)
if count != 1:
    sys.exit("could not find the <application> tag to patch")
open(path, "w").write(patched)
PY
  echo "patched $MANIFEST to permit cleartext to the robot"
fi
