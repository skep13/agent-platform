"""Builds sites/tether/emblems.html: icon ideas for Tether that aren't about houses or doors.
Emblem style, after Hermes: wings, a messenger's staff, stars and orbits, juniper.
Run: python3 make_emblems.py
"""
import math, os
import make_sprout as ms

PALETTES = [
    {"name": "Red & blue, dark", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#3a67e0", "b": "#c8203e", "c": "#7aa2ff"},
    {"name": "Red & blue, paper", "bg": "#f4f2ec", "ink": "#1b1c20", "a": "#3a67e0", "b": "#c8203e", "c": "#2f5bd3"},
    {"name": "Gold on night", "bg": "#0d1426", "ink": "#efe6d2", "a": "#c9a45c", "b": "#efe6d2", "c": "#c9a45c"},
    {"name": "Juniper", "bg": "#eef1ec", "ink": "#1f3a2f", "a": "#2f5d4b", "b": "#5a6fb3", "c": "#2f5d4b"},
    {"name": "Mono", "bg": "#f4f4f2", "ink": "#151515", "a": "#151515", "b": "#151515", "c": "#151515"},
]


def wing(p, flip=False):
    """Three swept feathers, each a filled blade, fanning up and out."""
    out = []
    for k, (L, ang, w) in enumerate([(40, -28, 9), (34, -10, 8), (26, 8, 7)]):
        a = math.radians(ang)
        dx, dy = math.cos(a), math.sin(a)
        x0, y0 = 58, 52 + k * 7
        x1, y1 = x0 + L * dx, y0 + L * dy
        nx, ny = -dy * w, dx * w
        d = f"M{x0} {y0}Q{x0 + L * .55 * dx + nx:.1f} {y0 + L * .55 * dy + ny:.1f} {x1:.1f} {y1:.1f}Q{x0 + L * .5 * dx - nx * .2:.1f} {y0 + L * .5 * dy - ny * .2:.1f} {x0} {y0 + 5}z"
        out.append(f'<path d="{d}" fill="{p["ink"] if k != 1 else p["a"]}"/>')
    g = "".join(out)
    return f'<g transform="translate(100 0) scale(-1 1)">{g}</g>' if flip else g


def winged(p):
    """A core with a wing either side: the messenger. Carries your work where it needs to go."""
    return wing(p) + wing(p, True) + f'<circle cx="50" cy="60" r="13" fill="{p["b"]}"/><circle cx="50" cy="60" r="5" fill="{p["bg"]}"/>'


def staff(p):
    """Two strands winding up one staff: two models, one agent. Abstract, no snakes."""
    def strand(phase, col):
        pts = " ".join(f"{50 + 16 * math.sin(t / 10 + phase):.1f},{88 - t}" for t in range(0, 66, 2))
        return f'<polyline points="{pts}" fill="none" stroke="{col}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'
    return (f'<path d="M50 92V12" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>'
            + strand(0, p["a"]) + strand(math.pi, p["b"])
            + f'<path d="M50 14c-10-8-26-6-34 2 10 2 22 4 34-2zM50 14c10-8 26-6 34 2-10 2-22 4-34-2z" fill="{p["ink"]}"/>')


def orbit_star(p):
    """A four-point star with an orbit through it: personal at the centre, global around it."""
    return (f'<ellipse cx="50" cy="50" rx="42" ry="16" fill="none" stroke="{p["a"]}" stroke-width="4" transform="rotate(-24 50 50)"/>'
            f'<path d="M50 14c3 22 14 33 36 36-22 3-33 14-36 36-3-22-14-33-36-36 22-3 33-14 36-36z" fill="{p["ink"]}"/>'
            f'<circle cx="88" cy="33" r="6" fill="{p["b"]}"/>')


def juniper(p):
    """A juniper sprig with three berries: you liked Juniper, and it keeps a hint of the sprout."""
    needles = "".join(
        f'<path d="M{50 - t * .1:.1f} {84 - t} l{side * 16} {-10}" stroke="{p["a"]}" stroke-width="4.5" stroke-linecap="round"/>'
        for t in range(6, 62, 8) for side in (-1, 1))
    return (f'<path d="M50 90C48 60 50 40 46 18" fill="none" stroke="{p["ink"]}" stroke-width="4" stroke-linecap="round"/>' + needles
            + f'<circle cx="66" cy="62" r="7" fill="{p["b"]}"/><circle cx="74" cy="50" r="6" fill="{p["b"]}"/><circle cx="62" cy="46" r="5" fill="{p["b"]}"/>')


def comet(p):
    """A comet: quick, bright, always on its way somewhere."""
    return (f'<path d="M14 86L62 38" stroke="{p["a"]}" stroke-width="5" stroke-linecap="round" opacity=".45"/>'
            f'<path d="M24 88L66 46M10 74L56 30" stroke="{p["a"]}" stroke-width="3.5" stroke-linecap="round" opacity=".3"/>'
            f'<circle cx="68" cy="32" r="18" fill="{p["b"]}"/><circle cx="73" cy="27" r="6" fill="{p["bg"]}" opacity=".6"/>')


def eclipse(p):
    """An eclipse: a dark disc with a bright ring of light. Quiet, futuristic, premium."""
    return (f'<circle cx="50" cy="50" r="34" fill="{p["c"]}"/><circle cx="44" cy="46" r="32" fill="{p["bg"]}"/>'
            f'<circle cx="80" cy="80" r="5" fill="{p["b"]}"/>')


def north_star(p):
    """An eight-point star: a guide that keeps your work pointed the right way."""
    big = f'<path d="M50 6l7 37 37 7-37 7-7 37-7-37-37-7 37-7z" fill="{p["ink"]}"/>'
    small = f'<path d="M50 24l4 22 22 4-22 4-4 22-4-22-22-4 22-4z" fill="{p["b"]}" transform="rotate(45 50 50)"/>'
    return small + big + f'<circle cx="50" cy="50" r="5" fill="{p["bg"]}"/>'


def link_loop(p):
    """Two loops locked together: your agent and the global network, linked."""
    return (f'<circle cx="38" cy="50" r="22" fill="none" stroke="{p["a"]}" stroke-width="9"/>'
            f'<circle cx="62" cy="50" r="22" fill="none" stroke="{p["b"]}" stroke-width="9"/>'
            f'<path d="M50 32a22 22 0 0 1 10 18" fill="none" stroke="{p["a"]}" stroke-width="9"/>')


def laurel(p):
    """Two laurel branches around a star: classical, like a Greek emblem."""
    def branch(s):
        leaves = "".join(
            f'<ellipse cx="{50 + s * (30 * math.cos(math.radians(a)))}" cy="{52 + 30 * math.sin(math.radians(a))}" rx="7" ry="3.2" fill="{p["a"]}" '
            f'transform="rotate({(a + 90) * s if s > 0 else 180 - (a + 90)} {50 + s * (30 * math.cos(math.radians(a)))} {52 + 30 * math.sin(math.radians(a))})"/>'
            for a in range(-60, 100, 22))
        return leaves
    return branch(1) + branch(-1) + f'<path d="M50 34l5 11 12 1-9 8 3 12-11-6-11 6 3-12-9-8 12-1z" fill="{p["b"]}"/>'


VARIANTS = [
    ("winged", "Winged core", "The Hermes idea: a glowing core with a wing either side. It carries your work to wherever it needs to go.", winged),
    ("staff", "The staff", "A messenger's staff with two strands winding up it: two models, one agent, with small wings at the top.", staff),
    ("orbit-star", "Orbit star", "A four-point star with an orbit through it. Your agent at the centre, the network around it. Space and future.", orbit_star),
    ("juniper", "Juniper", "A juniper sprig with three berries. You liked the name, and it keeps a little of the sprout.", juniper),
    ("comet", "Comet", "A bright comet streaking across: quick, and always on its way.", comet),
    ("eclipse", "Eclipse", "A dark disc rimmed with light. Minimal, quiet and premium, like a flagship product.", eclipse),
    ("north-star", "North star", "An eight-point star that keeps your work pointed the right way. Strong at every size.", north_star),
    ("laurel", "Laurel", "Laurel branches around a star, like a Greek emblem. The most classical, closest to Hermes.", laurel),
    ("link", "Linked rings", "Two rings locked together: your own agent and the global network.", link_loop),
]


def row(items):
    out = []
    os.makedirs(f"{ms.HERE}/emblems", exist_ok=True)
    for key, name, note, fn in items:
        open(f"{ms.HERE}/emblems/{key}.svg", "w").write(ms.svg(fn(PALETTES[0]), PALETTES[0]["bg"]))
        tiles = "".join(f'<figure class="theme"><div style="background:{p["bg"]}">{ms.svg(fn(p))}</div><figcaption>{p["name"]}</figcaption></figure>' for p in PALETTES)
        sizes = "".join(f'<img src="logos/emblems/{key}.svg" width="{w}" alt="">' for w in (48, 28, 16))
        lock = f'<div class="lk">{ms.svg(fn(PALETTES[0]), size=40)}<span>Tether</span></div>'
        out.append(f'<article class="var"><div class="head"><h3>{name}</h3><p>{note}</p><div class="sizes">{sizes}</div>{lock}</div><div class="themes">{tiles}</div></article>')
    return "".join(out)


page = open(f"{ms.SITE}/icons.html").read()
head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Tether</title>", "<title>Emblems · Tether</title>")
foot = page[page.index("</main>"):]
style = open(f"{ms.SITE}/sprout.html").read()
style = style[style.index("<style>"):style.index("</style>") + 8]
body = f'''{style}
<style>.lk{{display:flex;align-items:center;gap:10px;margin-top:16px;padding:10px 14px;border-radius:12px;background:#0e0f12;border:1px solid #2a2d34}}.lk span{{font-size:22px;font-weight:650;letter-spacing:-.02em}}</style>
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>Tether emblems.</h1>
<p class="lede">Icon ideas for Tether with no houses or doors: wings and a messenger's staff after Hermes, stars, orbits and a comet for the space feel, and juniper. Each is shown in five colour themes, small, and next to the name.</p></div></section>
<section><div class="wrap">{row(VARIANTS)}</div></section>
'''
open(f"{ms.SITE}/emblems.html", "w").write(head + body + foot)
print("ok", len(VARIANTS))
