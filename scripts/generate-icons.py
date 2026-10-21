"""Render the standalone SVG X into app icons; does not build or launch the app."""
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
LANCZOS = getattr(Image, "Resampling", Image).LANCZOS

# Render vector artwork directly; no browser or application is launched.
subprocess.run([
    "node", "-e",
    "require('./scripts/tool-dependencies').ensureToolDependencies('cloudflare').then(async tools=>{"
    "const sharp=require(tools.resolve('sharp'));"
    "await sharp('assets/tokenx.svg').resize(1024,820,{fit:'contain',"
    "background:{r:0,g:0,b:0,alpha:0}}).png().toFile('assets/tokenx-icon.png');})"
    ".catch(error=>{console.error(error.message);process.exit(1);});"
], cwd=ROOT, check=True)

# Match the existing macOS icon's white squircle and transparent Dock padding.
canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
ImageDraw.Draw(canvas).rounded_rectangle((100, 100, 923, 923), 185, fill="white")
mark = Image.open(ASSETS / "tokenx-icon.png").convert("RGBA")
mark.thumbnail((660, 660), LANCZOS)
canvas.alpha_composite(mark, ((1024 - mark.width) // 2, (1024 - mark.height) // 2))
canvas.save(ASSETS / "tokenx-app-icon.png")
canvas.save(
    ASSETS / "tokenx-icon.ico",
    sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
with tempfile.TemporaryDirectory(prefix="tokenx-icon-") as temporary:
    iconset = Path(temporary) / "TokenX.iconset"
    iconset.mkdir()
    for size in (16, 32, 128, 256, 512):
        for multiplier, suffix in ((1, ""), (2, "@2x")):
            pixels = size * multiplier
            canvas.resize((pixels, pixels), LANCZOS).save(
                iconset / f"icon_{size}x{size}{suffix}.png"
            )
    subprocess.run(
        ["iconutil", "-c", "icns", str(iconset), "-o", str(ASSETS / "tokenx-icon.icns")],
        check=True,
    )
print("Updated TokenX PNG, ICO and macOS ICNS assets; no app bundle was built.")
