"""Regenerate every app icon in src-tauri/icons from app-icon.png.

    uv run --with pillow scripts/make-icons.py

`tauri icon` does most of it, and two things are fixed up afterwards:

- **iOS icons are flattened to opaque RGB.** `tauri icon` leaves an alpha
  channel on them, and App Store Connect rejects an icon that has one.
- **The Android foreground is shrunk into the safe zone.** An adaptive icon's
  foreground is a 108dp layer of which launchers show only the middle, masked
  to as little as a 66dp circle. `tauri icon` fills the whole layer, so the
  sticker came out cropped and zoomed in on the home screen.
"""

import glob
import subprocess
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri" / "icons"
BACKGROUND = (255, 255, 255)
# Sticker width as a fraction of the 108dp foreground layer. 0.54 keeps its
# corners inside the 66dp circle with a small margin; 0.58 touches the edge.
ANDROID_FOREGROUND_WIDTH = 0.54

subprocess.run(
    ["npx", "tauri", "icon", "app-icon.png", "--ios-color", "#{:02x}{:02x}{:02x}".format(*BACKGROUND)],
    cwd=ROOT,
    check=True,
)

for path in glob.glob(str(ICONS / "ios" / "*.png")):
    image = Image.open(path).convert("RGBA")
    flat = Image.new("RGB", image.size, BACKGROUND)
    flat.paste(image, mask=image.split()[3])
    flat.save(path)

sticker = Image.open(ROOT / "app-icon.png").convert("RGBA")
sticker = sticker.crop(sticker.getbbox())
for path in glob.glob(str(ICONS / "android" / "mipmap-*" / "ic_launcher_foreground.png")):
    size = Image.open(path).size[0]
    width = round(size * ANDROID_FOREGROUND_WIDTH)
    scaled = sticker.resize((width, round(sticker.height * width / sticker.width)), Image.LANCZOS)
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    layer.paste(scaled, ((size - scaled.width) // 2, (size - scaled.height) // 2), scaled)
    layer.save(path)

print("icons regenerated")
