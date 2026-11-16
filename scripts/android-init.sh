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

# **No Auto Backup.**
#
# Android backs an app's files up to the user's Google account by default and restores them on
# reinstall. Here that restores half an app: the remembered robots (`remembered.rs`, under
# app_data_dir) come back, while the setup codes do not — they live in the Android Keystore, which
# is never backed up. An uninstall/reinstall then starts out believing it knows a robot it can no
# longer authenticate to, and a tester's "fresh install" is not one (cream-dvt, 2026-11-12: the
# reinstalled app proposed the robot's old name during setup). Nothing the app stores is worth
# restoring without its key, so nothing is backed up.
if grep -q 'android:allowBackup' "$MANIFEST"; then
  sed -i.bak -E 's/android:allowBackup="[^"]*"/android:allowBackup="false"/' "$MANIFEST" && rm -f "$MANIFEST.bak"
  echo "backup already declared; forced off"
else
  python3 - "$MANIFEST" <<'PY2'
import re, sys
path = sys.argv[1]
text = open(path).read()
patched, count = re.subn(
    r'(<application\b)',
    r'\1\n        android:allowBackup="false"\n        android:fullBackupContent="false"',
    text,
    count=1,
)
if count != 1:
    sys.exit("could not find the <application> tag to patch")
open(path, "w").write(patched)
PY2
  echo "patched $MANIFEST to disable Auto Backup"
fi

# **The app icon.**
#
# The template ships Tauri's own launcher icon. The real one lives in
# `src-tauri/icons/android/` (made by `tauri icon`, see the README), laid out
# like `res/`, so it is copied over the template's as is.
RES=src-tauri/gen/android/app/src/main/res
cp -R src-tauri/icons/android/. "$RES/"
echo "copied the app icon into $RES"
