#!/usr/bin/env bash
#
# Generate the iOS project, then put the app icon into it.
#
# `tauri ios init` writes `src-tauri/gen/apple/` from a template, and that
# template ships Tauri's own icon. The real one lives in `src-tauri/icons/ios/`
# (made by `tauri icon`, see the README), so it is copied over the template's
# here — the same names, so the generated `Contents.json` already lists them.
#
# Run it instead of `tauri ios init`, every time.
set -euo pipefail

cd "$(dirname "$0")/.."

npm run tauri ios init -- "$@"

ICONSET=src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset
if [ ! -d "$ICONSET" ]; then
  echo "no icon set at $ICONSET — did the init fail?" >&2
  exit 1
fi
cp src-tauri/icons/ios/*.png "$ICONSET/"
echo "copied the app icon into $ICONSET"
