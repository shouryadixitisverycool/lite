"""Builds assets/fonts/LiteSymbols.ttf, the few Material Symbols the app uses.

Reads the icon list from src/ui/icon-glyphs.ts and cuts Google's variable font
down to those glyphs at one weight and optical size. Caches the pinned upstream
files under $ICON_CACHE (or $XDG_CACHE_HOME/lite-icons). Needs fonttools:

    python3 -m venv /tmp/icons && /tmp/icons/bin/pip install fonttools==4.69.1
    /tmp/icons/bin/python scripts/build-icon-font.py

Then run `pnpm icons`, which draws the header's back arrow from the font.
"""

import hashlib
import io
import os
import re
import secrets
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

COMMIT = "10ecc14790612ca8fd164e3f4ffe9c16fc50d5b7"
SHA256 = "f7837ba8573d9a7a74931618ced8307bc81f96d49af296bf6c8052c772ed5282"
CODEPOINTS_SHA256 = "a7404d9e5a1b63f496cf05ace45d386075886b5a7f123fba9f29527cb6006fde"
URL = (
    f"https://raw.githubusercontent.com/google/material-design-icons/{COMMIT}"
    "/variablefont/MaterialSymbolsOutlined%5BFILL%2CGRAD%2Copsz%2Cwght%5D"
)
# Weight 500 sits with Archivo SemiBold. 24 is the size most icons are drawn at.
AXES = {"FILL": 0, "GRAD": 0, "opsz": 24, "wght": 500}
NAME = "LiteSymbols"

app = Path(__file__).resolve().parent.parent
listed = {
    name: int(code, 16)
    for name, code in re.findall(
        r"^  (\w+): (0x[0-9a-f]+),$",
        (app / "src/ui/icon-glyphs.ts").read_text(),
        re.M,
    )
}


def cache_dir() -> Path:
    root = os.environ.get("ICON_CACHE")
    if root:
        return Path(root) / COMMIT
    xdg = os.environ.get("XDG_CACHE_HOME")
    base = Path(xdg) if xdg else Path.home() / ".cache"
    return base / "lite-icons" / COMMIT


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(url) as response:
        return response.read()


def fetch_cached(url: str, filename: str, expected_sha256: str) -> bytes:
    target = cache_dir() / filename
    try:
        cached = target.read_bytes()
        if hashlib.sha256(cached).hexdigest() == expected_sha256:
            return cached
    except OSError:
        pass

    data = fetch(url)
    if hashlib.sha256(data).hexdigest() != expected_sha256:
        raise SystemExit(f"The downloaded {filename} doesn't match SHA256")

    tmp = target.with_name(f"{filename}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp.write_bytes(data)
        os.replace(tmp, target)
    except OSError:
        try:
            tmp.unlink()
        except OSError:
            pass
    return data


codepoints_raw = fetch_cached(
    f"{URL}.codepoints", "MaterialSymbolsOutlined.codepoints", CODEPOINTS_SHA256
)
upstream = dict(line.split() for line in codepoints_raw.decode().splitlines())
for name, code in listed.items():
    if name not in upstream or int(upstream[name], 16) != code:
        raise SystemExit(f"{name}: Material Symbols has {upstream.get(name)}, not {code:x}")

source = fetch_cached(f"{URL}.ttf", "MaterialSymbolsOutlined.ttf", SHA256)

font = TTFont(io.BytesIO(source), recalcTimestamp=False)
options = subset.Options()
options.layout_features = []  # No ligatures: the app draws by code point.
options.name_IDs = ["*"]  # Keeps the copyright and licence entries.
options.hinting = False
options.notdef_outline = True
cutter = subset.Subsetter(options)
cutter.populate(unicodes=listed.values())
cutter.subset(font)
font = instantiateVariableFont(font, AXES)
for table in ("GSUB", "STAT"):
    if table in font:
        del font[table]
font["OS/2"].usWeightClass = 400  # The only face, so no platform fakes a weight.

# Icons fill the em box from 0 to 960. A line exactly as tall centres them the
# same way on Android, iOS and web.
em = font["head"].unitsPerEm
font["hhea"].ascent = font["OS/2"].sTypoAscender = font["OS/2"].usWinAscent = em
font["hhea"].descent = font["OS/2"].sTypoDescender = font["OS/2"].usWinDescent = 0
font["hhea"].lineGap = font["OS/2"].sTypoLineGap = 0

names = font["name"]
for name_id in (16, 17, 21, 22, 25):
    names.removeNames(nameID=name_id)
for name_id, value in {
    1: NAME,
    2: "Regular",
    3: f"{NAME}, from Material Symbols {COMMIT[:7]}",
    4: NAME,
    6: NAME,
    10: "A subset of Google's Material Symbols Outlined, changed for lite.",
    13: "Licensed under the Apache License, Version 2.0",
    14: "https://www.apache.org/licenses/LICENSE-2.0",
}.items():
    names.setName(value, name_id, 3, 1, 0x409)

out = app / f"assets/fonts/{NAME}.ttf"
font.save(out)
print(f"{out.name}: {len(listed)} icons, {out.stat().st_size} bytes")
