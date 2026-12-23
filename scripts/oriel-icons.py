#!/usr/bin/env python3
"""Makes Oriel's icons from the Oriole bitmap in the design lab.

  python3 scripts/oriel-icons.py

Writes brand/oriel.svg and the web app's mark.svg and icon.svg (the bird alone, light or dark to
match the system), icon-192.png and icon-512.png (the bird on a full near-black square, for
phones), the desktop app's icons (the bird on a rounded tile, through `tauri icon`), the phone
app's icons (the bird on the full square, which Android and iOS cut to shape) and the desktop's
menu bar icon (`tray.png`: the bird as a black shape with its eye cut out, which macOS tints
to match the menu bar). `--tray` writes only the menu bar icon.
Needs rsvg-convert (Homebrew: librsvg) and the repo's npm install.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEXT, ACCENT, BG, LIGHT_TEXT, LIGHT_BG = "#e4e4e4", "#14a39a", "#09090a", "#17181b", "#f5f4f1"


def bitmap() -> list[str]:
    src = open(os.path.join(ROOT, "apps/chat-design/src/pixel.tsx"), encoding="utf8").read()
    rows = re.findall(r'"([^"]*)"', re.search(r"  oriole: \[(.*?)\],", src, re.S).group(1))
    # Trim empty rows and columns so the bird is centred.
    ys = [y for y, r in enumerate(rows) if r.strip(".")]
    xs = [x for x in range(len(rows[0])) if any(r[x] != "." for r in rows)]
    return [r[xs[0] : xs[-1] + 1] for r in rows[ys[0] : ys[-1] + 1]]


def rects(rows: list[str], ox: float, oy: float, s: float) -> str:
    cls = {"#": "t", "t": "a", "b": "b"}
    # Slightly oversized squares so no hairline gaps show between pixels.
    return "".join(
        f'<rect x="{ox + x * s:g}" y="{oy + y * s:g}" width="{s * 1.02:g}" height="{s * 1.02:g}" class="{cls[c]}"/>'
        for y, r in enumerate(rows)
        for x, c in enumerate(r)
        if c in cls
    )


def mark(rows: list[str]) -> str:
    """The bird alone; its colours follow light and dark mode."""
    w, h = len(rows[0]), len(rows)
    side = max(w, h) + 2
    style = f".t{{fill:{TEXT}}}.a{{fill:{ACCENT}}}.b{{fill:{BG}}}@media (prefers-color-scheme: light){{.t{{fill:{LIGHT_TEXT}}}.b{{fill:{LIGHT_BG}}}}}"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {side} {side}" shape-rendering="crispEdges" role="img">'
        f"<title>Oriel</title><style>{style}</style>{rects(rows, (side - w) / 2, (side - h) / 2, 1)}</svg>\n"
    )


def tile(rows: list[str], size: int, full: bool) -> str:
    """The bird on a near-black square: full bleed for phones, a rounded tile for the desktop."""
    w, h = len(rows[0]), len(rows)
    pad = 0 if full else round(size * 100 / 1024)
    inner = size - 2 * pad
    s = inner * 0.62 / max(w, h)
    radius = 0 if full else round(size * 185 / 1024)
    style = f"<style>.t{{fill:{TEXT}}}.a{{fill:{ACCENT}}}.b{{fill:{BG}}}</style>"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" shape-rendering="crispEdges">{style}'
        f'<rect x="{pad}" y="{pad}" width="{inner}" height="{inner}" rx="{radius}" fill="{BG}"/>'
        f"{rects(rows, pad + (inner - w * s) / 2, pad + (inner - h * s) / 2, s)}</svg>\n"
    )


def tray(rows: list[str]) -> str:
    """The bird in one colour on a clear background, for the menu bar."""
    w, h = len(rows[0]), len(rows)
    side = max(w, h) + 2
    cells = "".join(
        f'<rect x="{(side - w) / 2 + x:g}" y="{(side - h) / 2 + y:g}" width="1.02" height="1.02"/>'
        for y, r in enumerate(rows)
        for x, c in enumerate(r)
        if c in "#t"
    )
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {side} {side}" shape-rendering="crispEdges">{cells}</svg>\n'


def png(svg: str, size: int, out: str) -> None:
    with tempfile.NamedTemporaryFile("w", suffix=".svg", delete=False) as f:
        f.write(svg)
    try:
        subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size), f.name, "-o", out], check=True)
    finally:
        os.unlink(f.name)


def main() -> int:
    if not shutil.which("rsvg-convert"):
        print("rsvg-convert is missing (Homebrew: brew install librsvg)", file=sys.stderr)
        return 1
    rows = bitmap()
    png(tray(rows), 44, os.path.join(ROOT, "apps/desktop/src-tauri/icons/tray.png"))
    if "--tray" in sys.argv:
        print("wrote apps/desktop/src-tauri/icons/tray.png")
        return 0
    svg = mark(rows)
    for path in ("brand/oriel.svg", "apps/web/public/mark.svg", "apps/web/public/icon.svg"):
        with open(os.path.join(ROOT, path), "w", encoding="utf8") as f:
            f.write(svg)
    phone = tile(rows, 512, full=True)
    png(phone, 192, os.path.join(ROOT, "apps/web/public/icon-192.png"))
    png(phone, 512, os.path.join(ROOT, "apps/web/public/icon-512.png"))
    with tempfile.TemporaryDirectory() as tmp:
        source = os.path.join(tmp, "app-icon.png")
        png(tile(rows, 1024, full=False), 1024, source)
        desktop = os.path.join(ROOT, "apps/desktop")
        subprocess.run(["npx", "tauri", "icon", source, "-o", "src-tauri/icons"], cwd=desktop, check=True, capture_output=True)
        for extra in ("android", "ios"):  # tauri icon also makes these; the app ships neither
            shutil.rmtree(os.path.join(desktop, "src-tauri/icons", extra), ignore_errors=True)
        phone_source = os.path.join(tmp, "phone-icon.png")
        png(tile(rows, 1024, full=True), 1024, phone_source)
        manifest = os.path.join(tmp, "phone-icons.json")
        with open(manifest, "w", encoding="utf8") as f:
            json.dump({"default": "phone-icon.png", "bg_color": BG, "android_fg_scale": 85}, f)
        mobile = os.path.join(ROOT, "apps/mobile")
        subprocess.run(["npx", "tauri", "icon", manifest], cwd=mobile, check=True, capture_output=True)
        for name in os.listdir(os.path.join(mobile, "src-tauri/icons")):
            if name.startswith(("Square", "StoreLogo", "64x64")):
                os.unlink(os.path.join(mobile, "src-tauri/icons", name))
    print("wrote brand/oriel.svg, the web app's icons, the desktop icons and the phone app's icons")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
