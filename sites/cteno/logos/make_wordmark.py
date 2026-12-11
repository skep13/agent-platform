"""Block-letter CTENO for the site: the hero on index.html and logo-pixel.svg. Run: python3 make_wordmark.py"""
import pathlib, re

FONT = {
    "C": ["111", "100", "100", "100", "111"],
    "T": ["111", "010", "010", "010", "010"],
    "E": ["111", "100", "111", "100", "111"],
    "N": ["1001", "1101", "1011", "1001", "1001"],
    "O": ["111", "101", "101", "101", "111"],
}
INK, BLUE, SKY, RED, GREY, LIGHT, TILE = "#f2f4f8", "#4f7af0", "#9bb5ff", "#d8304f", "#6b7280", "#e5e7eb", "#111111"
BANDS = [INK, INK, BLUE, BLUE, RED]

def cells(word="CTENO", gap=1):
    x = 0
    for ch in word:
        rows = FONT[ch]
        for y, row in enumerate(rows):
            for dx, bit in enumerate(row):
                if bit == "1":
                    yield x + dx, y
        x += len(rows[0]) + gap

def width(word="CTENO", gap=1):
    return sum(len(FONT[c][0]) for c in word) + gap * (len(word) - 1)

def banded(ox, oy, s, echo=True, colours=BANDS):
    out = []
    if echo:
        e = s * 3 / 7
        out += [f'<rect x="{ox + x * s + e:g}" y="{oy + y * s + e:g}" width="{s:g}" height="{s:g}" fill="none" stroke="{BLUE}" stroke-width="{s * .6 / 7:.2g}" opacity=".6"/>' for x, y in cells()]
    out += [f'<rect x="{ox + x * s:g}" y="{oy + y * s:g}" width="{s:g}" height="{s:g}" fill="{colours[y]}"/>' for x, y in cells()]
    return "".join(out)

root = pathlib.Path(__file__).resolve().parents[1]

# the hero on index.html
s = 7
w, h = width() * s + 3, 5 * s + 4
hero = (f'<svg class="wordmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w * 1.6:.0f}" height="{h * 1.6:.0f}" '
        f'role="img" aria-label="Cteno">{banded(0, 0, s)}</svg>')
page = root / "index.html"
page.write_text(re.sub(r'<svg class="wordmark".*?</svg>', hero, page.read_text(), count=1, flags=re.S))

# logo-pixel.svg: banded with an echo, grey two-tone, a block C icon, and a small lock-up
s = 16
ox = 40 + (600 - width() * s) / 2
tiles = [
    '<rect x="40" y="30" width="600" height="150" rx="12" fill="#111111"/>',
    banded(ox, 65, s),
    '<rect x="40" y="200" width="600" height="150" rx="12" fill="#111111"/>',
    banded(ox, 235, s, echo=False, colours=[LIGHT, LIGHT, LIGHT, GREY, GREY]),
    '<rect x="40" y="370" width="150" height="130" rx="12" fill="#111111"/>',
    "".join(f'<rect x="{91 + x * 16}" y="{395 + y * 16}" width="16" height="16" fill="{BANDS[y]}"/>' for y, row in enumerate(FONT["C"]) for x, b in enumerate(row) if b == "1"),
    '<rect x="205" y="370" width="435" height="130" rx="12" fill="#111111"/>',
    banded(235, 400, 9, echo=False),
    f'<text x="235" y="476" font-family="Geist,system-ui,sans-serif" font-size="16" fill="{SKY}">your own AI agent</text>',
]
(root / "logo-pixel.svg").write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 520" width="680" height="520" role="img"><rect width="680" height="520" fill="#1a1b1e"/>'
    '<title>Cteno pixel wordmarks</title><desc>Four dark tiles: a banded block-letter wordmark with an offset outline echo, a grey two-tone '
    'block-letter wordmark, a block C icon, and a small wordmark with the tagline.</desc>' + "".join(tiles) + "</svg>")
print("written")
