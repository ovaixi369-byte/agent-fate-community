"""Generate launcher icons from assets/icon.b64 (the exact user-supplied image, no redraw).

Legacy icons: five mipmap densities (48..192px) for pre-Android-8 launchers.
Adaptive icons (Android 8+, required by HyperOS/modern launchers or they fall
back to the default Android icon): mipmap-anydpi-v26/ic_launcher{,_round}.xml
with a foreground layer (original image scaled to 78% and centred on the
image's own edge colour, so the circular/rounded mask safe zone never cuts
the cabin) and a solid background layer in that same edge colour.
"""
import base64
import io
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DENSITIES = [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]
# Adaptive icon layers are 108dp; px size per density:
ADAPTIVE = [("mdpi", 108), ("hdpi", 162), ("xhdpi", 216), ("xxhdpi", 324), ("xxxhdpi", 432)]
FOREGROUND_SCALE = 0.78  # keep subject inside the 66dp safe-zone circle


def edge_colour(im):
    """Average colour of the image border (the deep-navy night sky)."""
    w, h = im.size
    px = im.load()
    samples = []
    for x in range(0, w, 16):
        samples.append(px[x, 0])
        samples.append(px[x, h - 1])
    for y in range(0, h, 16):
        samples.append(px[0, y])
        samples.append(px[w - 1, y])
    n = len(samples)
    return tuple(sum(c[i] for c in samples) // n for i in range(3))


def foreground(im, size, bg):
    canvas = Image.new("RGB", (size, size), bg)
    inner = round(size * FOREGROUND_SCALE)
    canvas.paste(im.resize((inner, inner), Image.LANCZOS),
                 ((size - inner) // 2, (size - inner) // 2))
    return canvas


ADAPTIVE_XML = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
"""


def main():
    raw = base64.b64decode(open(os.path.join(ROOT, "assets/icon.b64")).read())
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    assert im.size == (1600, 1600), im.size
    im.save(os.path.join(ROOT, "assets/icon.png"))
    bg = edge_colour(im)
    for name, size in DENSITIES:
        d = os.path.join(ROOT, "android/res", "mipmap-" + name)
        os.makedirs(d, exist_ok=True)
        im.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"))
        im.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher_round.png"))
    for name, size in ADAPTIVE:
        d = os.path.join(ROOT, "android/res", "mipmap-" + name)
        os.makedirs(d, exist_ok=True)
        foreground(im, size, bg).save(os.path.join(d, "ic_launcher_foreground.png"))
    anydpi = os.path.join(ROOT, "android/res", "mipmap-anydpi-v26")
    os.makedirs(anydpi, exist_ok=True)
    for fname in ("ic_launcher.xml", "ic_launcher_round.xml"):
        with open(os.path.join(anydpi, fname), "w") as f:
            f.write(ADAPTIVE_XML)
    values = os.path.join(ROOT, "android/res", "values")
    os.makedirs(values, exist_ok=True)
    with open(os.path.join(values, "ic_launcher_background.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
                '    <color name="ic_launcher_background">#%02X%02X%02X</color>\n'
                '</resources>\n' % bg)
    im.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, "electron/icon.png"))
    im.save(os.path.join(ROOT, "electron/icon.ico"),
            sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons generated from exact source image; adaptive background #%02X%02X%02X" % bg)


if __name__ == "__main__":
    main()
