#!/usr/bin/env bash
#
# Generate the iOS project, then put the app icon and the privacy manifest
# into it.
#
# `tauri ios init` writes `src-tauri/gen/apple/` from a template, and that
# template ships Tauri's own icon. The real one lives in `src-tauri/icons/ios/`
# (made by `tauri icon`, see the README), so it is copied over the template's
# here — the same names, so the generated `Contents.json` already lists them.
#
# The privacy manifest (`src-tauri/PrivacyInfo.xcprivacy`) is a new file, not a
# replacement, so copying it is not enough: the Xcode project is generated from
# `project.yml` by XcodeGen, which only lists the files it found. It goes into
# `microduck-app_iOS/`, a folder `project.yml` already names as a source, and
# XcodeGen is run again so the file lands in the app's resources.
#
# Run it instead of `tauri ios init`, every time.
set -euo pipefail

cd "$(dirname "$0")/.."

npm run tauri ios init -- "$@"

APPLE=src-tauri/gen/apple
ICONSET=$APPLE/Assets.xcassets/AppIcon.appiconset
if [ ! -d "$ICONSET" ]; then
  echo "no icon set at $ICONSET — did the init fail?" >&2
  exit 1
fi
cp src-tauri/icons/ios/*.png "$ICONSET/"
echo "copied the app icon into $ICONSET"

cp src-tauri/PrivacyInfo.xcprivacy "$APPLE/microduck-app_iOS/"
xcodegen generate --quiet --spec "$APPLE/project.yml" --project "$APPLE"
if ! grep -q 'PrivacyInfo.xcprivacy in Resources' "$APPLE/microduck-app.xcodeproj/project.pbxproj"; then
  echo "PrivacyInfo.xcprivacy is not in the app's resources" >&2
  exit 1
fi
echo "added the privacy manifest to the app's resources"
