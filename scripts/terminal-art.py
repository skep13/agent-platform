#!/usr/bin/env python3
"""Terminal art options for when Cteno starts.

  python3 scripts/terminal-art.py          show every option in this terminal (true colour)
  python3 scripts/terminal-art.py --html   also write sites/cteno/terminal.html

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
    "C": [" ████", "█    ", "█    ", "█    ", " ████"],
    "T": ["█████", "  █  ", "  █  ", "  █  ", "  █  "],
    "O": [" ███ ", "█   █", "█   █", "█   █", " ███ "],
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
    text("Cteno", INK) + text("  v0.0.1", DIM),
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
     beside(halfblocks(SPROUT, SPROUT_C), [[], [], text("cteno", INK), text("your own AI agent", DIM), [], [], []])),
    ("sprout-redblue", "Sprout in red and blue",
     "The same pixel sprout in Arty's red and Marina's blue.",
     beside(halfblocks(SPROUT, SPROUT_RB), [[], [], text("cteno", INK), text("by Room of AIs", DIM), [], [], []])),
    ("wordmark-green", "Big CTENO, green",
     "Block letters fading from sage to forest green, with the sprout's colours.",
     wordmark("CTENO", SAGE, FOREST, shadow="#1f2a22") + [text("  your own AI agent · v0.0.1", DIM)]),
    ("wordmark-redblue", "Big CTENO, red to blue",
     "Block letters fading from Arty's red to Marina's blue.",
     wordmark("CTENO", RED, BLUE, shadow="#20232a") + [text("  your own AI agent · v0.0.1", DIM)]),
    ("sprout-wordmark", "Sprout and big CTENO",
     "The pixel sprout next to the big letters. The loudest option.",
     beside(halfblocks(SPROUT, SPROUT_C), [[]] + wordmark("CTENO", SAGE, FOREST) + [text("your own AI agent", DIM)], gap=2)),
    ("doorway", "Pixel doorway",
     "The current doorway icon in pixels, next to the name.",
     beside(halfblocks(DOORWAY, DOORWAY_C), [[], text("cteno", INK), text("your own AI agent", DIM), [], []])),
    ("plain", "Plain text sprout",
     "Ordinary characters only: works in any terminal, log file or CI output, with or without colour.",
     [[(l, SAGE if i < 5 else (STEM if i == 5 else GROUND), None)] + ([("   cteno", INK, None)] if i == 2 else [("   your own AI agent", DIM, None)] if i == 3 else [])
      for i, l in enumerate(PLAIN_SPROUT)]),
    ("oneline", "One line",
     "A single line, for when the terminal is busy: a seedling, the name and where it's running.",
     [text("🌱 ", None) + text("cteno", INK) + text(" v0.0.1", DIM) + text("  ·  ", DIM) + text("core on ", DIM) + text(":4400", SKY) + text("  ·  ", DIM) + text("4 models online", "#4fc58c")]),
]


# ======== round two: a smooth, shaded sprout drawn from shapes, and layouts built on it

GREEN = {"l1": "#c4e0b8", "l2": "#8fbf84", "l3": "#5f8f5a", "lv": "#e6f2df",
         "r1": "#5f9d73", "r2": "#2f6b48", "r3": "#1d4630", "rv": "#9cc9aa",
         "stem": "#5b7f52", "grass": "#8fbf84", "soil": "#6b5440", "soil2": "#4b3a2c"}
REDBLUE = {"l1": "#f0687f", "l2": "#c8203e", "l3": "#8a1028", "lv": "#ffb3c0",
           "r1": "#7397f5", "r2": "#3a67e0", "r3": "#2141a0", "rv": "#b8cbff",
           "stem": "#9aa0aa", "grass": "#5a5f6a", "soil": "#2f333b", "soil2": "#22252b"}
GREY = {k: v for k, v in zip(GREEN, ["#9a9a92", "#7d7d76", "#5f5f5a", "#b0b0a8", "#7d7d76", "#5f5f5a", "#46463f", "#9a9a92",
                                     "#6f6f68", "#5f5f5a", "#4b4740", "#3a3732"])}


def sprout_grid(w, h, s=1.0, t=1.0, pal=GREEN, tile=None, ground=True):
    """Pixel grid of a sprout. s scales it, t is how grown it is (0..1)."""
    import math
    g = [[tile] * w for _ in range(h)]
    cx, gy = w / 2, h - (3.2 * s if ground else 0.5)
    top = gy - 11 * s * t
    def stem_x(y):
        return cx + 0.9 * s * math.sin((gy - y) / (4 * s + .01))
    leaves = [((-1, -.5), 11.5 * s * t, 4.3 * s * t, "l"), ((1, -.78), 9.5 * s * t, 3.7 * s * t, "r")]
    for y in range(h):
        for x in range(w):
            px, py = x + .5, y + .5
            if top <= py <= gy and abs(px - stem_x(py)) < .75 * s + .2:
                g[y][x] = pal["stem"]
            bx, by = stem_x(top), top + .4
            for (dx, dy), L, W, side in leaves:
                n = math.hypot(dx, dy); dx, dy = dx / n, dy / n
                u = (px - bx) * dx + (py - by) * dy
                v = (px - bx) * -dy + (py - by) * dx
                if L <= 0 or not (0 <= u <= L):
                    continue
                half = W * math.sin(math.pi * u / L) ** .75
                if abs(v) > half:
                    continue
                upper = v * dx < 0 if side == "l" else v * dx > 0
                edge = abs(v) > half - .9
                if abs(v) < .5 and u < L * .82 and L > 4:
                    c = pal[side + "v"]
                elif upper:
                    c = pal[side + "1"] if edge and u > L * .2 else pal[side + "2"]
                else:
                    c = pal[side + "3"] if edge else pal[side + "2"]
                g[y][x] = c
            if ground and py > gy:
                rx, ry = 9.5 * s, 3.2 * s
                if ((px - cx) / rx) ** 2 + ((py - gy - .2) / ry) ** 2 <= 1 or ((px - cx) / rx) ** 2 <= 1 and py - gy < 1:
                    if py - gy < 1:
                        g[y][x] = pal["grass"]
                    else:
                        g[y][x] = pal["soil2"] if (x * 7 + y * 3) % 5 == 0 else pal["soil"]
    return g


def grid_lines(g):
    if len(g) % 2:
        g = g + [[None] * len(g[0])]
    out = []
    for y in range(0, len(g), 2):
        line = []
        for t, b in zip(g[y], g[y + 1]):
            if t and b:
                line.append(("▀", t, b) if t != b else ("█", t, None))
            elif t:
                line.append(("▀", t, None))
            elif b:
                line.append(("▄", b, None))
            else:
                line.append((" ", None, None))
        out.append(line)
    return out


def card(lines, title="", colour="#3a3f47", width=None, pad=2):
    w = width or max(sum(len(t) for t, _, _ in l) for l in lines)
    head = f"─ {title} " if title else ""
    top = [("╭" + head, colour, None)] if not title else [("╭─ ", colour, None), (title, INK, None), (" " + "─" * (w + pad * 2 - len(title) - 3) + "╮", colour, None)]
    if not title:
        top = [("╭" + "─" * (w + pad * 2) + "╮", colour, None)]
    mid = [[("│" + " " * pad, colour, None)] + l + [(" " * (w - sum(len(t) for t, _, _ in l) + pad) + "│", colour, None)] for l in lines]
    return [top] + mid + [[("╰" + "─" * (w + pad * 2) + "╯", colour, None)]]


OK, OFF, SOIL = "#4fc58c", "#5a5f6a", "#8a6a4f"
dot = lambda on: [("● ", OK if on else OFF, None)]

BIG = grid_lines(sprout_grid(28, 24, 1.0))
BIG_RB = grid_lines(sprout_grid(28, 24, 1.0, pal=REDBLUE))

WELCOME = [
    text("cteno", INK) + text("  v0.0.1", DIM),
    text("your own AI agent, on your own machine", DIM),
    [],
    dot(True) + text("core     ", DIM) + text("localhost:4400", SKY),
    dot(True) + text("models   ", DIM) + text("4 online", INK) + text(" on mac and lab3", DIM),
    dot(True) + text("router   ", DIM) + text("llama3.2:3b", INK),
    dot(True) + text("worker   ", DIM) + text("qwen4", INK),
    dot(False) + text("network  ", DIM) + text("not signed in", DIM),
    [],
    text("/help", INK) + text(" commands   ", DIM) + text("/models", INK) + text(" switch   ", DIM) + text("ctrl-c", INK) + text(" stop", DIM),
]

# roots: the sprout on top, its roots become the status tree underneath
def roots():
    g = grid_lines(sprout_grid(24, 22, .85))
    stem = 12
    c = lambda s: (s, SOIL, None)
    pad = " " * (stem - 1)
    rows = [
        [c(pad + "├─ "), ("core     ", DIM, None), ("localhost:4400", SKY, None)],
        [c(pad + "├─ "), ("models   ", DIM, None), ("4 online", OK, None)],
        [c(pad + "│  ├─ "), ("router   ", DIM, None), ("mac · llama3.2:3b", INK, None)],
        [c(pad + "│  └─ "), ("worker   ", DIM, None), ("lab3 · qwen4", INK, None)],
        [c(pad + "└─ "), ("network  ", DIM, None), ("not signed in", DIM, None)],
    ]
    title = [(" " * 26, None, None), ("cteno", INK, None), (" v0.0.1", DIM, None)]
    return [g[0] + title[:0]] + [l + ([(" " * 2, None, None), ("cteno", INK, None), (" v0.0.1", DIM, None)] if i == 3 else
                                      [(" " * 2, None, None), ("your own AI agent", DIM, None)] if i == 4 else []) for i, l in enumerate(g[1:], 1)] + rows


# garden: one small sprout per model; offline ones are grey
def garden():
    models = [("mac", "llama3.2", GREEN, True), ("lab3", "qwen4", GREEN, True), ("lab3", "qwen4-abl", GREEN, True),
              ("lab3", "coder", GREEN, True), ("laptop", "offline", GREY, False)]
    plants = [grid_lines(sprout_grid(12, 12, .42, pal=p)) for _, _, p, _ in models]
    rows = []
    for i in range(len(plants[0])):
        line = [("  ", None, None)]
        for pl in plants:
            line += pl[i] + [("   ", None, None)]
        rows.append(line)
    lab = lambda k: [("  ", None, None)] + sum(([(f"{m[k]:^12}", (INK if m[3] else OFF) if k == 1 else DIM, None), ("   ", None, None)] for m in models), [])
    return [text("cteno", INK) + text(" v0.0.1  ·  ", DIM) + text("your garden: 4 of 5 models up", DIM), []] + rows + [lab(1), lab(0)]


TINY = [".a..b.", "aa.bb.", ".asb..", "..s...", ".gggg."]
TINY_C = {"a": GREEN["l2"], "b": GREEN["r2"], "s": GREEN["stem"], "g": GREEN["soil"]}

TILE = grid_lines(sprout_grid(20, 20, .7, pal={**GREEN, "l2": "#e6f2df", "l1": "#ffffff", "l3": "#c4e0b8", "lv": "#8fbf84",
                                                "r2": "#a6d4b4", "r1": "#d6eedd", "r3": "#7fb894", "rv": "#2f6b48", "stem": "#e6f2df"},
                               tile="#2f6b48", ground=False))

BETTER = [
    ("welcome", "Welcome card",
     "A smooth, shaded sprout drawn from real shapes, beside a status panel with a dot for each part. Title set into the border.",
     card(beside(BIG, [[]] + WELCOME, gap=4), title="cteno")),
    ("roots", "Roots",
     "The sprout above ground, and its roots below turn into the status tree: what's running grows out of the plant.",
     roots()),
    ("garden", "Your garden",
     "One little sprout per model you've connected. A grey, wilted one means that model is offline. Fits the network idea.",
     garden()),
    ("tile", "App tile header",
     "The sprout cut out of a green tile, like the app icon, with a tidy two-line header. Calm and compact.",
     beside(TILE, [[], [], [], text("cteno", INK) + text("  v0.0.1", DIM), text("your own AI agent", DIM), [],
                   dot(True) + text("ready on ", DIM) + text("localhost:4400", SKY) + text("  ·  4 models", DIM)], gap=3)),
    ("redblue", "Red and blue welcome",
     "The welcome card with the sprout in Arty's red and Marina's blue.",
     card(beside(BIG_RB, [[]] + WELCOME, gap=4), title="cteno", colour="#3a3f47")),
    ("compact", "Two lines",
     "A tiny sprout and two lines, for when you start it often and don't want a big banner.",
     beside(halfblocks(TINY, TINY_C), [text("cteno", INK) + text(" v0.0.1 · ready on ", DIM) + text(":4400", SKY),
                                       text("4 models · router llama3.2 · worker qwen4", DIM), []], gap=2)),
]

FRAMES = [grid_lines(sprout_grid(20, 18, .7, t=t)) for t in (0.0, .25, .5, .75, 1.0)]
OPTIONS = BETTER + [("grow", "Growing on start-up",
                     "While Cteno starts, the sprout grows in five frames, then the welcome card appears. These are the frames.",
                     [sum((f[i] + [("  ", None, None)] for f in FRAMES), []) for i in range(len(FRAMES[0]))])]


# ======== other designs, separate from the plant: the brand-mood logos as pixel art
import json as _json

def _lum(h):
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (1, 3, 5))
    return .2126 * r + .7152 * g + .0722 * b


def mood_art(key, keep_tile):
    d = _json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "terminal-logos.json")))[key]
    p = d["pal"]
    cols = {"i": p["ink"], "a": p["a"], "b": p["b"], "c": p["c"]}
    if keep_tile:
        cols["o"] = p["bg"]
    grid = [[cols.get(ch) for ch in row] for row in d["grid"]]
    if not keep_tile:  # trim the empty tile margin
        rows = [r for r in grid if any(r)]
        xs = [x for r in rows for x, v in enumerate(r) if v]
        grid = [r[min(xs):max(xs) + 1] for r in rows]
    accent = max((p[k] for k in ("a", "b", "c")), key=_lum)
    return grid_lines(grid), p, accent, d


def status(acc, style="dots"):
    if style == "log":
        return [text("[ ok ] ", acc) + text("core on localhost:4400", INK),
                text("[ ok ] ", acc) + text("4 models online", INK),
                text("[ ok ] ", acc) + text("router llama3.2:3b · worker qwen4", INK),
                text("[ -- ] ", DIM) + text("network not signed in", DIM)]
    return [dot(True) + text("core     ", DIM) + text("localhost:4400", acc),
            dot(True) + text("models   ", DIM) + text("4 online", INK),
            dot(False) + text("network  ", DIM) + text("not signed in", DIM)]


def framed(lines, colour, style):
    w = max(sum(len(t) for t, _, _ in l) for l in lines)
    tl, tr, bl, br, hz, vt = {"double": "╔╗╚╝═║", "heavy": "┏┓┗┛━┃", "round": "╭╮╰╯─│"}[style]
    mid = [[(vt + "  ", colour, None)] + l + [(" " * (w - sum(len(t) for t, _, _ in l)) + "  " + vt, colour, None)] for l in lines]
    return [[(tl + hz * (w + 4) + tr, colour, None)]] + mid + [[(bl + hz * (w + 4) + br, colour, None)]]


def other_designs():
    out = []
    # Luxury key: quiet, spaced capitals and thin gold rules
    art, p, acc, d = mood_art("luxury", False)
    right = [[], [], text("A N N E X", acc), text("─" * 24, "#5e4c2a"), text("private by design", p["ink"]), [],
             text("ready  ·  localhost:4400  ·  4 models", DIM)]
    out.append(("key", "The key, luxury", "Gold key, letter-spaced capitals and thin rules. Quiet and expensive-looking.", beside(art, right, gap=4)))
    # Techy hive: boot log
    art, p, acc, d = mood_art("techy", False)
    right = [text("cteno", acc) + text(" v0.0.1 // many models, one agent", DIM), []] + status(acc, "log") + [[], text("> ", acc) + text("_", INK)]
    out.append(("hive", "The hive, techy", "Lime hexagons with a boot log beside them, ending at a prompt.", beside(art, right, gap=3)))
    # Retro lighthouse: double-line frame
    art, p, acc, d = mood_art("retro", True)
    right = [[], text("Cteno", p["c"]), text("Always on. Always watching out.", INK), []] + status(p["a"])
    out.append(("lighthouse", "The lighthouse, retro", "The lighthouse on its cream tile in a double-line frame, warm tomato and gold.",
                framed(beside(art, right, gap=3), p["a"], "double")))
    # Brutalist prompt: a solid yellow bar
    art, p, acc, d = mood_art("brutal", True)
    bar = lambda t: [(f" {t:<34}", p["ink"], p["bg"])]
    right = [[], [], bar("CTENO"), bar("HAND IT THE JOB."), [], text("READY ", p["bg"]) + text("localhost:4400 · 4 models", INK)]
    out.append(("prompt", "The prompt, brutalist", "The [>_] tile with black-on-yellow bars. Loud and blunt.", beside(art, right, gap=2)))
    # Cosmic planet: stars around it
    art, p, acc, d = mood_art("cosmic", False)
    stars = [("  ·      ✦         ·", "#6b5fa8", None)]
    right = [stars, [], text("cteno", p["c"]) + text("  your world, and everyone's", DIM), []] + status(p["b"]) + [[("        ·        ✦    ", "#6b5fa8", None)]]
    out.append(("planet", "The planet, cosmic", "Violet planet with its ring, a few stars and the status in sky blue.", beside(art, right, gap=3)))
    # Compass in red and blue: rounded card
    art, p, acc, d = mood_art("house", False)
    right = [[], text("cteno", INK) + text("  points your work the right way", DIM), []] + status(SKY)
    out.append(("compass", "The compass, red and blue", "Red-and-blue compass needle in a rounded card. Closest to today's colours.",
                framed(beside(art, right, gap=3), "#3a3f47", "round")))
    # Owl: night shift
    art, p, acc, d = mood_art("owl", False)
    right = [text("cteno", p["c"]) + text("  ☾ night shift", DIM), [], text("While you were away:", INK),
             text("  ✓ ", OK) + text("reviewed 2 pull requests", DIM), text("  ✓ ", OK) + text("tidied the notes folder", DIM),
             text("  … ", p["b"]) + text("1 job still running", DIM)]
    out.append(("owl", "The owl, night shift", "The owl greets you with what it did while you were away.", beside(art, right, gap=3)))
    # Paper plane: a trail
    art, p, acc, d = mood_art("plane", True)
    right = [[], [], text("cteno", INK) + text("  hand it off, watch it fly", DIM), text("· · · · · · · · · ", p["c"]) + text("ready on :4400", SKY)]
    out.append(("plane", "The paper plane", "The plane on its sky tile with a dotted flight trail leading to the status.", beside(art, right, gap=3)))
    # Lantern: cosy
    art, p, acc, d = mood_art("lantern", False)
    right = [[], text("cteno", p["c"]), text("the light stays on", p["ink"]), []] + status(p["a"])
    out.append(("lantern", "The lantern, cosy", "Candle-lit lantern with warm amber text.", beside(art, right, gap=4)))
    # Bee: busy
    art, p, acc, d = mood_art("bee", True)
    right = [[], text("cteno", p["a"]) + text("  busy so you don't have to be", DIM), [],
             text("jobs  ", DIM) + [("■■■", p["a"], None), ("□□", DIM, None)] + text("  3 running", INK), text("ready ", DIM) + text("localhost:4400", SKY)]
    out.append(("bee", "The bee, busy", "The bee on its honey tile, with a little bar showing how many jobs it's working on.", beside(art, right, gap=3)))
    # Fox: speech bubble
    art, p, acc, d = mood_art("playful", True)
    right = [text("╭──────────────────────────╮", DIM), text("│ ", DIM) + text("hi! ready when you are.", INK) + text("  │", DIM),
             text("╰─┬────────────────────────╯", DIM), text("  cteno", p["a"]) + text("  your clever little helper", DIM), [],
             dot(True) + text("localhost:4400 · 4 models", DIM)]
    out.append(("fox", "The fox, playful", "The fox on its cream tile saying hello in a speech bubble.", beside(art, right, gap=1)))
    return out


OTHER = other_designs()

# ======== the Extension icon: a blue square with a smaller red square added at its corner
EXT_BLUE, EXT_RED = "#3a67e0", "#c8203e"


def ext_grid(w=24, h=22, off=0, blue=EXT_BLUE, red=EXT_RED, show_red=True, scale=1.0):
    """Pixel grid of the Extension icon. off slides the red square in from the right."""
    S = lambda v: int(round(v * scale))
    bx0, by0, bx1, by1 = S(1), S(8), S(15), S(22)
    rx0, ry0, rx1, ry1 = S(14) + off, S(2), S(22) + off, S(10)
    g = [[None] * w for _ in range(h)]
    def corner_cut(x, y, x0, y0, x1, y1):
        return (x in (x0, x1 - 1)) and (y in (y0, y1 - 1))
    for y in range(h):
        for x in range(w):
            if bx0 <= x < bx1 and by0 <= y < by1 and not corner_cut(x, y, bx0, by0, bx1, by1):
                g[y][x] = blue
            if show_red:
                near = rx0 - 1 <= x < rx1 + 1 and ry0 - 1 <= y < ry1 + 1
                if near and g[y][x] == blue:
                    g[y][x] = None          # the gap that separates the extension
                if rx0 <= x < rx1 and ry0 <= y < ry1 and not corner_cut(x, y, rx0, ry0, rx1, ry1) and x < w:
                    g[y][x] = red
    return g


EXT = grid_lines(ext_grid())
EXT_SMALL = grid_lines(ext_grid(12, 11, scale=.5))
EXT_MONO = grid_lines(ext_grid(blue="#e8e9ec", red="#e8e9ec"))


def ext_wordmark():
    """Block-letter CTENO in white, with a small red block added at the O's top corner."""
    rows = ["  ".join(FONT[ch][r] for ch in "CTENO") for r in range(5)]
    out = []
    for i, r in enumerate(rows):
        line = [("█" if ch == "█" else " ", INK if ch == "█" else None, None) for ch in r]
        tail = [(" ██", EXT_RED, None)] if i == 0 else [(" ", None, None)] if i == 1 else []
        out.append(line + tail)
    return out


EXT_STATUS = [
    text("cteno", INK) + text("  v0.0.1", DIM),
    text("your own AI agent", DIM),
    [],
    [("■ ", EXT_BLUE, None)] + text("core     ", DIM) + text("localhost:4400", SKY),
    [("■ ", EXT_BLUE, None)] + text("models   ", DIM) + text("4 online", INK) + text(" · mac, lab3", DIM),
    [("■ ", EXT_BLUE, None)] + text("router   ", DIM) + text("llama3.2:3b", INK),
    [("■ ", EXT_RED, None)] + text("network  ", DIM) + text("not signed in", DIM),
]

EXTENSION = [
    ("ext-card", "Extension welcome card",
     "The icon drawn in crisp terminal pixels beside the status, in a rounded box with the name set into the border. Square blocks are what terminals draw best, so this icon comes out sharp.",
     card(beside(EXT, [[]] + EXT_STATUS, gap=4), title="cteno")),
    ("ext-open", "Icon and status, no box",
     "The same, without the frame. Quieter, and fits narrow windows.",
     beside(EXT, [[], []] + EXT_STATUS, gap=4)),
    ("ext-wordmark", "CTENO with its extension",
     "Big block letters with a small red block added to the top of the X: the icon's idea carried into the name itself.",
     ext_wordmark() + [[], text("your own AI agent", DIM) + text("  ·  ", DIM) + text("ready on ", DIM) + text("localhost:4400", SKY)]),
    ("ext-compact", "Small icon, two lines",
     "A small version of the icon with two lines of status. For when you start it often.",
     beside(EXT_SMALL, [[], text("cteno", INK) + text(" v0.0.1 · ready on ", DIM) + text(":4400", SKY),
                        text("4 models · router llama3.2 · worker qwen4", DIM), [], []], gap=2)),
    ("ext-oneline", "One line",
     "The icon shrunk to two characters (a blue block and a raised red one), then the status.",
     [[("█", EXT_BLUE, None), ("▀", EXT_RED, None), (" cteno", INK, None), (" v0.0.1  ·  ready on ", DIM, None), (":4400", SKY, None), ("  ·  4 models", DIM, None)]]),
    ("ext-mono", "No colour",
     "The icon in plain white, for terminals or logs without colour. The gap still makes the shape read.",
     beside(EXT_MONO, [[], [], [], text("cteno", INK) + text("  v0.0.1", DIM), text("your own AI agent", DIM)], gap=4)),
]

SNAP = [grid_lines(ext_grid(off=o, show_red=show)) for o, show in ((0, False), (7, True), (4, True), (1, True), (0, True))]
EXTENSION.append(("ext-snap", "Snap-on start-up",
                  "While Cteno starts, the blue square appears, then the red extension slides in and snaps on, and the welcome card follows. These are the frames. Run with --snap to watch it.",
                  [sum((f[i] + [("  ", None, None)] for f in SNAP), []) for i in range(len(SNAP[0]))]))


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
    if "--snap" in sys.argv:
        import time
        h = len(SNAP[0])
        for i, f in enumerate(SNAP):
            if i:
                sys.stdout.write(f"\x1b[{h}A")
            print(ansi(f)); sys.stdout.flush(); time.sleep(.18)
        print(); print(ansi(EXTENSION[0][3])); return
    if "--grow" in sys.argv:
        import time
        h = len(FRAMES[0])
        for i, f in enumerate(FRAMES):
            if i:
                sys.stdout.write(f"\x1b[{h}A")
            print(ansi(f)); sys.stdout.flush(); time.sleep(.25)
        print(ansi(OPTIONS[0][3])); return
    show = OTHER if "--other" in sys.argv else EXTENSION if "--ext" in sys.argv else OPTIONS
    for key, name, note, lines in show:
        print(f"\n\x1b[1m{name}\x1b[0m  \x1b[2m({key})\x1b[0m\n\x1b[2m{note}\x1b[0m\n")
        print(ansi(lines))
    print()
    if "--html" in sys.argv:
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        site = os.path.join(root, "sites", "cteno")
        page = open(os.path.join(site, "icons.html")).read()
        head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Cteno</title>", "<title>Terminal art · Cteno</title>")
        foot = page[page.index("</main>"):]
        cards = "".join(
            f'<article class="term"><div class="bar"><i></i><i></i><i></i><span>cteno - zsh</span></div>'
            f'<pre><span style="color:#8a8f99">~ $ </span>cteno\n\n{to_html(lines)}\n</pre>'
            f'<div class="cap"><h3>{html.escape(name)}</h3><p>{html.escape(note)}</p></div></article>'
            for key, name, note, lines in OPTIONS)
        ext = "".join(
            f'<article class="term"><div class="bar"><i></i><i></i><i></i><span>cteno - zsh</span></div>'
            f'<pre><span style="color:#8a8f99">~ $ </span>cteno\n\n{to_html(lines)}\n</pre>'
            f'<div class="cap"><h3>{html.escape(name)}</h3><p>{html.escape(note)}</p></div></article>'
            for key, name, note, lines in EXTENSION)
        other = "".join(
            f'<article class="term"><div class="bar"><i></i><i></i><i></i><span>cteno - zsh</span></div>'
            f'<pre><span style="color:#8a8f99">~ $ </span>cteno\n\n{to_html(lines)}\n</pre>'
            f'<div class="cap"><h3>{html.escape(name)}</h3><p>{html.escape(note)}</p></div></article>'
            for key, name, note, lines in OTHER)
        body = f'''
<style>
.term{{border-radius:14px;overflow:hidden;border:1px solid #23262c;margin-bottom:18px;background:#0b0c0e;box-shadow:0 24px 60px -30px rgba(0,0,0,.7)}}
.term .bar{{display:flex;gap:7px;align-items:center;padding:10px 14px;background:#16181c;border-bottom:1px solid #23262c}}
.term .bar i{{width:11px;height:11px;border-radius:50%;background:#2c2f36}}
.term .bar span{{margin-left:auto;margin-right:auto;font-size:12px;color:#8a8f99;font-family:var(--mono)}}
.term pre{{margin:0;padding:18px 22px;background:#0b0c0e;border:0;border-radius:0;font:14px/1 "JetBrains Mono","SF Mono",Menlo,monospace;color:#e8e9ec;overflow-x:auto}}
.term .cap{{padding:14px 22px 18px;border-top:1px solid #1d2025;background:#121418}}
.term .cap h3{{margin:0 0 4px;font-size:17px}}.term .cap p{{margin:0;color:#a8adb6;font-size:14px}}
</style>
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>Terminal art.</h1>
<p class="lede">What Cteno could show when it starts in a terminal. Run <code>python3 scripts/terminal-art.py</code> to see them in your own terminal in real colour, <code>--ext</code> for the Extension icon, or <code>--snap</code> to watch it snap together.</p>
<p class="muted">Chosen icon: <a href="fit.html">the Extension</a>.</p></div></section>
<section><div class="wrap"><div class="section-head"><h2>The Extension icon</h2><p>The chosen icon. Run with <code>--ext</code> to see just these, or <code>--snap</code> to watch it snap together.</p></div>{ext}</div></section>
<section><div class="wrap"><div class="section-head"><h2>The sprout</h2></div>{cards}</div></section>
<section><div class="wrap"><div class="section-head"><h2>Other designs</h2><p>Separate from the plant: the other brand-mood logos, each with a start-up screen in its own style. Run with <code>--other</code> to see just these.</p></div>{other}</div></section>
'''
        open(os.path.join(site, "terminal.html"), "w").write(head + body + foot)
        print("wrote sites/cteno/terminal.html")


if __name__ == "__main__":
    main()
