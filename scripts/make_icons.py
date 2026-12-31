"""Generate launcher icons from assets/icon.b64 (the exact user-supplied image, no redraw)."""
import base64
import io
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    raw = base64.b64decode(open(os.path.join(ROOT, "assets/icon.b64")).read())
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    assert im.size == (1600, 1600), im.size
    im.save(os.path.join(ROOT, "assets/icon.png"))
    for name, size in [("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)]:
        d = os.path.join(ROOT, "android/res", "mipmap-" + name)
        os.makedirs(d, exist_ok=True)
        im.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher.png"))
        im.resize((size, size), Image.LANCZOS).save(os.path.join(d, "ic_launcher_round.png"))
    im.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, "electron/icon.png"))
    im.save(os.path.join(ROOT, "electron/icon.ico"),
            sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons generated from exact source image")


if __name__ == "__main__":
    main()
