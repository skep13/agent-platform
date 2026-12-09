#!/usr/bin/env python3
"""Terminal art options for when Annex starts.

  python3 scripts/terminal-art.py          show every option in this terminal (true colour)
  python3 scripts/terminal-art.py --html   also write sites/annex/terminal.html

Each option is a list of lines; each line is a list of (text, fg, bg) pieces, with colours as
hex strings or None. The same pieces are drawn as ANSI escapes and as HTML.
"""
import html, os, sys

SAGE, FOREST, STEM, GROUND = "#7fa37a", "#2f5d43", "#3f5a48", "#c9b98d"
RED, BLUE, PINK, SKY, INK, DIM = "#c8203e", "#3a67e0", "#ff6b81", "#7aa2ff", "#e8e9ec", "#8a8f99"


# ---- pixel art drawn with half blocks: two pixel rows per text line

def halfblocks(rows, colours):
    rows = rows + ["." * len(rows[0])] if len(rows) % 2 else rows
    out = []
    for y in range(0, len(rows), 2):
        line = []
        for top, bot in zip(rows[y], rows[y + 1]):
            t, b = colours.get(top), colours.get(bot)
            if t and b:
                line.append(("▀", t, b))
            elif t:
                line.append(("▀", t, None))
            elif b:
                line.append(("▄", b, None))
            else:
                line.append((" ", None, None))
        out.append(line)
    return out


SPROUT = [
    "................",
    ".aaaa.......bbb.",
    "aaaaaa....bbbbbb",
    "aaaaaaa..bbbbbbb",
    ".aaaaaa.bbbbbbb.",
    "..aaaaa.bbbbbb..",
    "...aaaasbbbb....",
    ".....aasbb......",
    ".......s........",
    ".......s........",
    ".......s........",
    ".......s........",
    "....gggggggg....",
    "................",
]
SPROUT_C = {"a": SAGE, "b": FOREST, "s": STEM, "g": GROUND}
SPROUT_RB = {"a": RED, "b": BLUE, "s": DIM, "g": "#4a4e57"}

DOORWAY = [
    "....rrbb....",
    "..rrrrbbbb..",
    ".rrr....bbb.",
    ".rr......bb.",
    "rr........bb",
    "rr........bb",
    "rr..p..l..bb",
    "rr........bb",
    "rr........bb",
    "rr........bb",
]
DOORWAY_C = {"r": RED, "b": BLUE, "p": PINK, "l": SKY}

# ---- block letters

FONT = {
    "A": [" ███ ", "█   █", "█████", "█   █", "█   █"],
    "N": ["█   █", "██  █", "█ █ █", "█  ██", "█   █"],
    "E": ["█████", "█    ", "████ ", "█    ", "█████"],
    "X": ["█   █", " █ █ ", "  █  ", " █ █ ", "█   █"],
}


def mix(c1, c2, t):
    a = [int(c1[i:i + 2], 16) for i in (1, 3, 5)]
    b = [int(c2[i:i + 2], 16) for i in (1, 3, 5)]
    return "#" + "".join(f"{round(x + (y - x) * t):02x}" for x, y in zip(a, b))


def wordmark(word, c1, c2, shadow=None):
    rows = ["  ".join(FONT[ch][r] for ch in word) for r in range(5)]
    width = len(rows[0])
    out = []
    for r in rows:
        line = []
        for x, ch in enumerate(r):
            col = mix(c1, c2, x / max(1, width - 1))
            line.append(("█" if ch == "█" else " ", col if ch == "█" else None, None))
        out.append(line)
    if shadow:
        out.append([("▀" if ch == "█" else " ", shadow if ch == "█" else None, None) for ch in rows[-1]])
    return out


def text(s, fg=None, bg=None):
    return [(s, fg, bg)]


def beside(left, right, gap=3):
    """Put two blocks of lines side by side, padding the left one."""
    w = max(sum(len(t) for t, _, _ in line) for line in left)
    out = []
    for i in range(max(len(left), len(right))):
        l = left[i] if i < len(left) else []
        pad = w - sum(len(t) for t, _, _ in l)
        r = right[i] if i < len(right) else []
        out.append(l + [(" " * (pad + gap), None, None)] + r)
    return out


def boxed(lines, colour=DIM, pad=2):
    w = max(sum(len(t) for t, _, _ in line) for line in lines)
    top = [("╭" + "─" * (w + pad * 2) + "╮", colour, None)]
    bot = [("╰" + "─" * (w + pad * 2) + "╯", colour, None)]
    mid = [[("│" + " " * pad, colour, None)] + l + [(" " * (w - sum(len(t) for t, _, _ in l) + pad) + "│", colour, None)] for l in lines]
    return [top] + mid + [bot]


STATUS = [
    text("Annex", INK) + text("  v0.0.1", DIM),
    text("your own AI agent", DIM),
    [],
    text("core    ", DIM) + text("http://localhost:4400", SKY),
    text("models  ", DIM) + text("4 online", "#4fc58c") + text(" · mac, lab3", DIM),
    text("router  ", DIM) + text("mac/llama3.2:3b", INK),
    text("worker  ", DIM) + text("lab3/narwhal-qwen4", INK),
]

PLAIN_SPROUT = [
    r"   _      __   ",
    r"  ( \    /  )  ",
    r"   \ \  / /    ",
    r"    \ \/ /     ",
    r"     \  /      ",
    r"      ||       ",
    r"   ~~~~~~~~    ",
]

OPTIONS = [
    ("sprout-card", "Sprout start-up card",
     "The pixel sprout beside the name, version and what came online, in a rounded box. The full welcome screen.",
     boxed(beside(halfblocks(SPROUT, SPROUT_C), STATUS))),
    ("sprout-pixel", "Pixel sprout and name",
     "Just the sprout and the name, no box. Quiet, and fits narrow terminals.",
     beside(halfblocks(SPROUT, SPROUT_C), [[], [], text("annex", INK), text("your own AI agent", DIM), [], [], []])),
    ("sprout-redblue", "Sprout in red and blue",
     "The same pixel sprout in Arty's red and Marina's blue.",
     beside(halfblocks(SPROUT, SPROUT_RB), [[], [], text("annex", INK), text("by Room of AIs", DIM), [], [], []])),
    ("wordmark-green", "Big ANNEX, green",
     "Block letters fading from sage to forest green, with the sprout's colours.",
     wordmark("ANNEX", SAGE, FOREST, shadow="#1f2a22") + [text("  your own AI agent · v0.0.1", DIM)]),
    ("wordmark-redblue", "Big ANNEX, red to blue",
     "Block letters fading from Arty's red to Marina's blue.",
     wordmark("ANNEX", RED, BLUE, shadow="#20232a") + [text("  your own AI agent · v0.0.1", DIM)]),
    ("sprout-wordmark", "Sprout and big ANNEX",
     "The pixel sprout next to the big letters. The loudest option.",
     beside(halfblocks(SPROUT, SPROUT_C), [[]] + wordmark("ANNEX", SAGE, FOREST) + [text("your own AI agent", DIM)], gap=2)),
    ("doorway", "Pixel doorway",
     "The current doorway icon in pixels, next to the name.",
     beside(halfblocks(DOORWAY, DOORWAY_C), [[], text("annex", INK), text("your own AI agent", DIM), [], []])),
    ("plain", "Plain text sprout",
     "Ordinary characters only: works in any terminal, log file or CI output, with or without colour.",
     [[(l, SAGE if i < 5 else (STEM if i == 5 else GROUND), None)] + ([("   annex", INK, None)] if i == 2 else [("   your own AI agent", DIM, None)] if i == 3 else [])
      for i, l in enumerate(PLAIN_SPROUT)]),
    ("oneline", "One line",
     "A single line, for when the terminal is busy: a seedling, the name and where it's running.",
     [text("🌱 ", None) + text("annex", INK) + text(" v0.0.1", DIM) + text("  ·  ", DIM) + text("core on ", DIM) + text(":4400", SKY) + text("  ·  ", DIM) + text("4 models online", "#4fc58c")]),
]


def ansi(lines):
    def esc(fg, bg):
        codes = []
        if fg:
            codes.append("38;2;" + ";".join(str(int(fg[i:i + 2], 16)) for i in (1, 3, 5)))
        if bg:
            codes.append("48;2;" + ";".join(str(int(bg[i:i + 2], 16)) for i in (1, 3, 5)))
        return f"\x1b[{';'.join(codes)}m" if codes else ""
    return "\n".join("".join(esc(fg, bg) + t + ("\x1b[0m" if fg or bg else "") for t, fg, bg in line) for line in lines)


def to_html(lines):
    out = []
    for line in lines:
        parts = []
        for t, fg, bg in line:
            style = (f"color:{fg};" if fg else "") + (f"background:{bg};" if bg else "")
            parts.append(f'<span style="{style}">{html.escape(t)}</span>' if style else html.escape(t))
        out.append("".join(parts))
    return "\n".join(out)


def main():
    for key, name, note, lines in OPTIONS:
        print(f"\n\x1b[1m{name}\x1b[0m  \x1b[2m({key})\x1b[0m\n\x1b[2m{note}\x1b[0m\n")
        print(ansi(lines))
    print()
    if "--html" in sys.argv:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        site = os.path.join(root, "sites", "annex")
        page = open(os.path.join(site, "icons.html")).read()
        head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Annex</title>", "<title>Terminal art · Annex</title>")
        foot = page[page.index("</main>"):]
        cards = "".join(
            f'<article class="term"><div class="bar"><i></i><i></i><i></i><span>annex — zsh</span></div>'
            f'<pre><span style="color:#8a8f99">~ $ </span>annex\n\n{to_html(lines)}\n</pre>'
            f'<div class="cap"><h3>{html.escape(name)}</h3><p>{html.escape(note)}</p></div></article>'
            for key, name, note, lines in OPTIONS)
        body = f'''
<style>
.term{{border-radius:14px;overflow:hidden;border:1px solid #23262c;margin-bottom:18px;background:#0b0c0e;box-shadow:0 24px 60px -30px rgba(0,0,0,.7)}}
.term .bar{{display:flex;gap:7px;align-items:center;padding:10px 14px;background:#16181c;border-bottom:1px solid #23262c}}
.term .bar i{{width:11px;height:11px;border-radius:50%;background:#2c2f36}}
.term .bar span{{margin-left:auto;margin-right:auto;font-size:12px;color:#8a8f99;font-family:var(--mono)}}
.term pre{{margin:0;padding:18px 22px;background:#0b0c0e;border:0;border-radius:0;font:14px/1.15 "JetBrains Mono","SF Mono",Menlo,monospace;color:#e8e9ec;overflow-x:auto}}
.term .cap{{padding:14px 22px 18px;border-top:1px solid #1d2025;background:#121418}}
.term .cap h3{{margin:0 0 4px;font-size:17px}}.term .cap p{{margin:0;color:#a8adb6;font-size:14px}}
</style>
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>Terminal art.</h1>
<p class="lede">What Annex could show when it starts in a terminal. Run <code>python3 scripts/terminal-art.py</code> to see them in your own terminal, in real colour.</p>
<p class="muted">Favourite logo so far: <a href="sprout.html">the sprout</a>.</p></div></section>
<section><div class="wrap">{cards}</div></section>
'''
        open(os.path.join(site, "terminal.html"), "w").write(head + body + foot)
        print("wrote sites/annex/terminal.html")


if __name__ == "__main__":
    main()
