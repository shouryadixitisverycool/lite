#!/usr/bin/env python3
"""Build a labeled contact sheet PNG from images or a video file.

Examples:
  python3 scripts/drive/contact_sheet.py --images out/shots --out out/contact-sheet.png
  python3 scripts/drive/contact_sheet.py --video cut.mp4 --fps 2 --cols 5 --out sheet.png
"""

from __future__ import annotations

import argparse
import glob
import math
import os
import subprocess
import tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


def load_font(size: int) -> ImageFont.ImageFont:
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def extract_video_frames(video: str, fps: float, tmpdir: str) -> list[tuple[str, str]]:
    pattern = os.path.join(tmpdir, "frame_%04d.png")
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        video,
        "-vf",
        f"fps={fps}",
        pattern,
    ]
    subprocess.run(cmd, check=True)
    paths = sorted(glob.glob(os.path.join(tmpdir, "frame_*.png")))
    items: list[tuple[str, str]] = []
    for idx, p in enumerate(paths):
        t = idx / fps
        items.append((p, f"{t:05.2f}s"))
    return items


def build_sheet(
    items: list[tuple[str, str]],
    out_path: str,
    cols: int,
    thumb_width: int,
    bg: str = "#111111",
) -> None:
    if not items:
        raise SystemExit("No images to arrange into a contact sheet.")

    first = Image.open(items[0][0])
    aspect = first.height / max(1, first.width)
    first.close()

    tile_w = thumb_width
    tile_h = max(1, int(round(tile_w * aspect)))
    label_h = 28
    pad = 14
    cols = max(1, min(cols, len(items)))
    rows = math.ceil(len(items) / cols)

    sheet_w = pad + cols * (tile_w + pad)
    sheet_h = pad + rows * (tile_h + label_h + pad)
    canvas = Image.new("RGB", (sheet_w, sheet_h), bg)
    draw = ImageDraw.Draw(canvas)
    font = load_font(14)

    for i, (img_path, label) in enumerate(items):
        r = i // cols
        c = i % cols
        x = pad + c * (tile_w + pad)
        y = pad + r * (tile_h + label_h + pad)

        with Image.open(img_path) as raw:
            rgb = raw.convert("RGB")
            rgb.thumbnail((tile_w, tile_h), Image.Resampling.LANCZOS)
            ox = x + (tile_w - rgb.width) // 2
            oy = y + (tile_h - rgb.height) // 2
            canvas.paste(rgb, (ox, oy))

        draw.rectangle([x, y, x + tile_w, y + tile_h], outline="#333333", width=1)
        draw.text((x + 4, y + tile_h + 6), label[:48], fill="#EAEAEA", font=font)

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path)


def main() -> None:
    parser = argparse.ArgumentParser(description="Build a labeled contact sheet PNG.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--images", help="Directory of PNG/WebP/JPG images")
    group.add_argument("--video", help="Video file to sample frames from")
    parser.add_argument("--out", required=True, help="Output PNG path")
    parser.add_argument("--cols", type=int, default=4, help="Columns (default: 4)")
    parser.add_argument(
        "--width", type=int, default=320, help="Tile width in px (default: 320)"
    )
    parser.add_argument(
        "--fps",
        type=float,
        default=2.0,
        help="Sampling FPS when using --video (default: 2.0)",
    )
    args = parser.parse_args()

    if args.images:
        exts = {".png", ".jpg", ".jpeg", ".webp"}
        files = sorted(
            p
            for p in Path(args.images).iterdir()
            if p.is_file() and p.suffix.lower() in exts
        )
        items = [(str(p), p.stem) for p in files]
        build_sheet(items, args.out, args.cols, args.width)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            items = extract_video_frames(args.video, args.fps, tmp)
            build_sheet(items, args.out, args.cols, args.width)


if __name__ == "__main__":
    main()
