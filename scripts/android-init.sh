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
#
# The template already carries the attribute, but as a placeholder that its
# Gradle file sets to "true" for debug and "false" for release. Seeing the
# attribute is therefore not the same as cleartext being permitted: a debug APK
# would work and the Play build would not, so the placeholder is replaced with a
# literal for every build type.
if grep -q 'usesCleartextTraffic="${usesCleartextTraffic}"' "$MANIFEST"; then
  sed -i.bak 's/usesCleartextTraffic="${usesCleartextTraffic}"/usesCleartextTraffic="true"/' "$MANIFEST" && rm -f "$MANIFEST.bak"
  echo "patched $MANIFEST to permit cleartext in every build type, release included"
elif grep -q 'usesCleartextTraffic' "$MANIFEST"; then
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

# **Release signing, from the environment.**
#
# Play takes only an AAB signed with the app's upload key (see
# KEY_ROTATION.md). The key is never in this repo: Gradle reads where it is and
# its passwords from these variables, which CI fills from secrets and a person
# sets by hand for a local release build:
#
#   ANDROID_KEYSTORE_PATH      the upload keystore (.jks)
#   ANDROID_KEYSTORE_PASSWORD  its password
#   ANDROID_KEY_ALIAS          the key's alias inside it
#   ANDROID_KEY_PASSWORD       optional; defaults to the keystore's, which is
#                              what keytool's PKCS12 keystores use anyway
#
# Unset, a release build still builds and comes out unsigned, which Play
# refuses at upload. Debug builds are untouched: they keep Gradle's own debug
# key, as the APK CI hands to testers always has.
GRADLE=src-tauri/gen/android/app/build.gradle.kts
if grep -q 'ANDROID_KEYSTORE_PATH' "$GRADLE"; then
  echo "release signing already wired"
else
  python3 - "$GRADLE" <<'PY3'
import sys
path = sys.argv[1]
text = open(path).read()

signing = '''    signingConfigs {
        create("release") {
            System.getenv("ANDROID_KEYSTORE_PATH")?.let { keystore ->
                storeFile = file(keystore)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: storePassword
            }
        }
    }
    buildTypes {'''
use = '''getByName("release") {
            if (System.getenv("ANDROID_KEYSTORE_PATH") != null) {
                signingConfig = signingConfigs.getByName("release")
            }'''

for old, new in (('    buildTypes {', signing), ('getByName("release") {', use)):
    if text.count(old) != 1:
        sys.exit(f"expected exactly one {old!r} in {path}; the template has changed")
    text = text.replace(old, new)
open(path, "w").write(text)
PY3
  echo "patched $GRADLE to sign release builds from ANDROID_KEYSTORE_*"
fi

# **A compileSdk floor for the plugins' Android libraries.**
#
# `tauri-android` requires everything that depends on it to compile against API
# 36 or later, and two of the plugins say 34: `tauri-plugin-blec` (0.14, not
# ours to edit) and `tauri-plugin-duck-bond`. A debug build never runs the check
# that catches this; a release build does, so without the floor the AAB fails at
# `checkReleaseAarMetadata`. compileSdk is only the API a library is compiled
# against — minSdk, and so which phones can install the app, is unchanged.
#
# `finalizeDsl` runs after each plugin's own build script, which is what lets it
# win over the `compileSdk = 34` written there.
ROOT_GRADLE=src-tauri/gen/android/build.gradle.kts
if grep -q 'compileSdk floor' "$ROOT_GRADLE"; then
  echo "plugin compileSdk floor already set"
else
  cat >> "$ROOT_GRADLE" <<'KTS'

// compileSdk floor for plugin libraries; added by scripts/android-init.sh.
subprojects {
    plugins.withId("com.android.library") {
        extensions.configure<com.android.build.api.variant.LibraryAndroidComponentsExtension> {
            finalizeDsl { android ->
                if ((android.compileSdk ?: 0) < 36) {
                    android.compileSdk = 36
                }
            }
        }
    }
}
KTS
  echo "patched $ROOT_GRADLE to compile plugin libraries against API 36 or later"
fi

# **Keep ML Kit whole under R8.**
#
# The QR scanner (`tauri-plugin-barcode-scanner`) reads frames with Google's
# ML Kit, which finds its own internal components by reflection. R8 cannot see
# that, so a minified release build loses them, and the first analysed frame
# crashes the app with a NullPointerException inside
# `com.google.android.gms.internal.mlkit_vision_common` (0.9.3 from Play,
# 2026-12-04: the camera opened, then the app died). Debug builds are not
# minified and never showed it. Any `*.pro` under `app/` is picked up by the
# template's `proguardFiles(fileTree(...))`, so the rules go in a file of their own.
RULES=src-tauri/gen/android/app/microduck-rules.pro
cat > "$RULES" <<'PRO'
# Written by scripts/android-init.sh; edit it there.
# ML Kit (QR scanner) looks its components up by reflection.
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_** { *; }
-keep class * implements com.google.firebase.components.ComponentRegistrar { *; }
PRO
echo "wrote $RULES to keep ML Kit through R8"

# **The app icon.**
#
# The template ships Tauri's own launcher icon. The real one lives in
# `src-tauri/icons/android/` (made by `tauri icon`, see the README), laid out
# like `res/`, so it is copied over the template's as is.
RES=src-tauri/gen/android/app/src/main/res
cp -R src-tauri/icons/android/. "$RES/"
echo "copied the app icon into $RES"
