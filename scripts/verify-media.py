#!/usr/bin/env python3
"""Measure, visually inspect, and master showcase videos with ffmpeg + Pillow.

Commands:
  python3 scripts/verify-media.py probe <video>
  python3 scripts/verify-media.py check <video> [--require-audio] [--min-s 10] [--max-s 90]
  python3 scripts/verify-media.py master <video> --out <mastered.mp4>
  python3 scripts/verify-media.py sheet <video> --out <sheet.png> [--fps 2] [--cols 5]
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

CONTACT_SHEET = Path(__file__).resolve().parent / "drive" / "contact_sheet.py"


def ffprobe_info(video: str) -> dict:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_format",
            "-show_streams",
            "-of",
            "json",
            video,
        ],
        text=True,
    )
    return json.loads(out)


def measure_loudness(video: str) -> dict | None:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-i",
            video,
            "-af",
            "loudnorm=I=-14:TP=-1:LRA=11:print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
    )
    matches = re.findall(r"\{[^{}]*\"input_i\"[^{}]*\}", proc.stderr, flags=re.S)
    if not matches:
        return None
    data = json.loads(matches[-1])
    return {
        "integrated_lufs": float(data["input_i"]),
        "true_peak_dbtp": float(data["input_tp"]),
        "lra": float(data["input_lra"]),
        "threshold": float(data["input_thresh"]),
        "target_offset": float(data["target_offset"]),
    }


def summarize(video: str) -> dict:
    info = ffprobe_info(video)
    streams = info.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    duration = float(info.get("format", {}).get("duration", 0.0))

    fps = 0.0
    if v and v.get("r_frame_rate") and "/" in v["r_frame_rate"]:
        num, den = v["r_frame_rate"].split("/")
        if float(den) > 0:
            fps = round(float(num) / float(den), 3)

    loudness = measure_loudness(video) if a else None
    return {
        "file": str(Path(video).resolve()),
        "duration_s": round(duration, 3),
        "video": (
            {
                "codec": v.get("codec_name"),
                "pix_fmt": v.get("pix_fmt"),
                "width": int(v.get("width", 0)),
                "height": int(v.get("height", 0)),
                "fps": fps,
            }
            if v
            else None
        ),
        "audio": (
            {
                "codec": a.get("codec_name"),
                "sample_rate": int(a.get("sample_rate", 0)),
                "channels": int(a.get("channels", 0)),
                "loudness": loudness,
            }
            if a
            else None
        ),
    }


def cmd_probe(args: argparse.Namespace) -> int:
    print(json.dumps(summarize(args.video), indent=2))
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    meta = summarize(args.video)
    failures: list[str] = []
    v = meta["video"]
    a = meta["audio"]

    if not v:
        failures.append("No video stream found")
    else:
        if v["width"] % 2 != 0 or v["height"] % 2 != 0:
            failures.append(f"Odd dimensions: {v['width']}x{v['height']}")
        if v["codec"] != "h264":
            failures.append(f"Video codec is {v['codec']}, expected h264 for broad playback")
        if v["pix_fmt"] != "yuv420p":
            failures.append(f"Pixel format is {v['pix_fmt']}, expected yuv420p")
        if v["fps"] < args.min_fps:
            failures.append(f"FPS {v['fps']} < minimum {args.min_fps}")

    if meta["duration_s"] < args.min_s:
        failures.append(f"Duration {meta['duration_s']}s < min {args.min_s}s")
    if meta["duration_s"] > args.max_s:
        failures.append(f"Duration {meta['duration_s']}s > max {args.max_s}s")

    if args.require_audio and not a:
        failures.append("No audio stream found (--require-audio)")
    elif a and a["loudness"]:
        lufs = a["loudness"]["integrated_lufs"]
        tp = a["loudness"]["true_peak_dbtp"]
        if abs(lufs - (-14.0)) > args.lufs_tol:
            failures.append(
                f"Loudness {lufs:.2f} LUFS outside -14.0 ± {args.lufs_tol} LUFS (run `verify-media.py master`)"
            )
        if tp > -0.5:
            failures.append(f"True peak {tp:.2f} dBTP exceeds -0.5 dBTP ceiling")

    print(json.dumps(meta, indent=2))
    if failures:
        for f in failures:
            print(f"FAIL: {f}", file=sys.stderr)
        return 1
    print("PASS: all media checks succeeded")
    return 0


def cmd_master(args: argparse.Namespace) -> int:
    loud = measure_loudness(args.video)
    if not loud:
        print("Error: input has no audio stream to master.", file=sys.stderr)
        return 1
    filt = (
        f"loudnorm=I=-14:TP=-1:LRA=11:linear=true:"
        f"measured_I={loud['integrated_lufs']}:"
        f"measured_TP={loud['true_peak_dbtp']}:"
        f"measured_LRA={loud['lra']}:"
        f"measured_thresh={loud['threshold']}:"
        f"offset={loud['target_offset']}"
    )
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            args.video,
            "-c:v",
            "copy",
            "-af",
            filt,
            "-ar",
            "48000",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            args.out,
        ],
        check=True,
    )
    after = measure_loudness(args.out)
    print(f"MASTERED -> {args.out}")
    print(json.dumps({"before": loud, "after": after}, indent=2))
    return 0


def cmd_sheet(args: argparse.Namespace) -> int:
    subprocess.run(
        [
            sys.executable,
            str(CONTACT_SHEET),
            "--video",
            args.video,
            "--fps",
            str(args.fps),
            "--cols",
            str(args.cols),
            "--width",
            str(args.width),
            "--out",
            args.out,
        ],
        check=True,
    )
    print(f"SHEET -> {args.out}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify and master lite media outputs.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_probe = sub.add_parser("probe", help="Inspect video/audio streams and LUFS loudness")
    p_probe.add_argument("video")
    p_probe.set_defaults(func=cmd_probe)

    p_check = sub.add_parser("check", help="Run PASS/FAIL quality checks on a video")
    p_check.add_argument("video")
    p_check.add_argument("--require-audio", action="store_true")
    p_check.add_argument("--min-s", type=float, default=1.0)
    p_check.add_argument("--max-s", type=float, default=120.0)
    p_check.add_argument("--min-fps", type=float, default=15.0)
    p_check.add_argument("--lufs-tol", type=float, default=1.5)
    p_check.set_defaults(func=cmd_check)

    p_master = sub.add_parser("master", help="2-pass loudnorm master to -14 LUFS / -1 dBTP")
    p_master.add_argument("video")
    p_master.add_argument("--out", required=True)
    p_master.set_defaults(func=cmd_master)

    p_sheet = sub.add_parser("sheet", help="Render a timestamped frame contact sheet PNG")
    p_sheet.add_argument("video")
    p_sheet.add_argument("--out", required=True)
    p_sheet.add_argument("--fps", type=float, default=2.0)
    p_sheet.add_argument("--cols", type=int, default=5)
    p_sheet.add_argument("--width", type=int, default=320)
    p_sheet.set_defaults(func=cmd_sheet)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
