#!/usr/bin/env python3
"""Turns the brand-mood logos into small pixel grids for terminal art (macOS: uses sips).
Writes scripts/terminal-logos.json, which terminal-art.py reads. Run again after changing a logo."""
import json, os, struct, subprocess, sys, tempfile, zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "sites", "tether", "logos"))
import make_moods as m1, make_moods2 as m2

SIZE = 30
PLANTS = {"nature", "leaf", "acorn", "bonsai", "mycelium"}


def read_png(path):
    data = open(path, "rb").read()
    pos, idat, w = 8, b"", 0
    while pos < len(data):
        n, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + n]
        if kind == b"IHDR":
            w, h, depth, ctype = struct.unpack(">IIBB", body[:10])
            assert depth == 8 and ctype == 6, "expected 8-bit RGBA"
        elif kind == b"IDAT":
            idat += body
        pos += n + 12
    raw, bpp, stride = zlib.decompress(idat), 4, w * 4
    rows, prev, i = [], bytearray(stride), 0
    for _ in range(h):
        f, line = raw[i], bytearray(raw[i + 1:i + 1 + stride]); i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b, c = prev[x], prev[x - bpp] if x >= bpp else 0
            if f == 1: line[x] = (line[x] + a) & 255
            elif f == 2: line[x] = (line[x] + b) & 255
            elif f == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c; pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line); prev = line
    return w, h, rows


def hexrgb(h):
    return [int(h[i:i + 2], 16) for i in (1, 3, 5)]


out = {}
with tempfile.TemporaryDirectory() as tmp:
    for mods, folder in ((m1.MOODS, "moods"), (m2.MOODS2, "moods2")):
        for m in mods:
            if m["key"] in PLANTS:
                continue
            p = m["pal"]; keys = ["bg", "ink", "a", "b", "c"]; pal = [hexrgb(p[k]) for k in keys]
            png = os.path.join(tmp, m["key"] + ".png")
            subprocess.run(["sips", "-s", "format", "png", "-z", str(SIZE), str(SIZE),
                            os.path.join(ROOT, "sites/tether/logos", folder, f"tether-{m['key']}.svg"), "--out", png],
                           check=True, capture_output=True)
            w, h, rows = read_png(png)
            grid = []
            for r in rows:
                s = ""
                for x in range(w):
                    R, G, B, A = r[x * 4:x * 4 + 4]
                    if A < 128:
                        s += "."; continue
                    k = min(range(5), key=lambda k: sum((u - v) ** 2 for u, v in zip(pal[k], (R, G, B))))
                    s += "oiabc"[k]
                grid.append(s)
            out[m["key"]] = {"grid": grid, "pal": {k: p[k] for k in keys}, "mood": m["mood"], "idea": m["idea"], "tag": m["tagline"]}
json.dump(out, open(os.path.join(ROOT, "scripts", "terminal-logos.json"), "w"), indent=1)
print("wrote", len(out), "logos")
