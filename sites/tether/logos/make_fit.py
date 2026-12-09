"""Builds sites/tether/fit.html: icons that fit the name Tether (something added on to what you
already have) told through space and science, with no houses or doors.
Run: python3 make_fit.py
"""
import math, os
import make_sprout as ms

PALETTES = [
    {"name": "Red & blue, dark", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#3a67e0", "b": "#c8203e", "c": "#7aa2ff"},
    {"name": "Red & blue, paper", "bg": "#f4f2ec", "ink": "#1b1c20", "a": "#3a67e0", "b": "#c8203e", "c": "#2f5bd3"},
    {"name": "Single blue", "bg": "#0e0f12", "ink": "#7aa2ff", "a": "#7aa2ff", "b": "#7aa2ff", "c": "#7aa2ff"},
    {"name": "Mono dark", "bg": "#111111", "ink": "#f2f2f2", "a": "#f2f2f2", "b": "#f2f2f2", "c": "#f2f2f2"},
    {"name": "Mono light", "bg": "#f4f4f2", "ink": "#151515", "a": "#151515", "b": "#151515", "c": "#151515"},
]


def moon(p):
    """A planet with a smaller moon joined to it: the tether is the moon added to your world."""
    return (f'<circle cx="42" cy="56" r="30" fill="{p["a"]}"/>'
            f'<circle cx="76" cy="26" r="14" fill="{p["b"]}" stroke="{p["bg"]}" stroke-width="5"/>')


def docking(p):
    """A space-station module docking onto the core: an tether, literally bolted on."""
    return (f'<rect x="10" y="34" width="46" height="32" rx="6" fill="{p["a"]}"/>'
            f'<rect x="56" y="44" width="8" height="12" fill="{p["ink"]}"/>'
            f'<rect x="64" y="38" width="26" height="24" rx="5" fill="{p["b"]}"/>'
            f'<path d="M22 34V20h22v14M22 66v14h22V66" fill="none" stroke="{p["ink"]}" stroke-width="4"/>')


def bridge(p):
    """Two nodes joined by a short bridge: what you have, and the extra you added."""
    return (f'<circle cx="36" cy="58" r="26" fill="none" stroke="{p["a"]}" stroke-width="10"/>'
            f'<path d="M55 40L66 29" stroke="{p["ink"]}" stroke-width="8" stroke-linecap="round"/>'
            f'<circle cx="74" cy="22" r="12" fill="{p["b"]}"/>')


def binary(p):
    """A binary star: a bright star with a smaller companion orbiting it."""
    return (f'<ellipse cx="50" cy="50" rx="42" ry="20" fill="none" stroke="{p["c"]}" stroke-width="2.5" opacity=".7" transform="rotate(-30 50 50)"/>'
            f'<path d="M44 26c2 14 10 22 24 24-14 2-22 10-24 24-2-14-10-22-24-24 14-2 22-10 24-24z" fill="{p["a"]}"/>'
            f'<path d="M80 22c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10z" fill="{p["b"]}"/>')


def corner(p):
    """A solid square with a smaller square added at its corner, sharing an edge: an extension."""
    return (f'<rect x="10" y="30" width="56" height="56" rx="8" fill="{p["a"]}"/>'
            f'<rect x="58" y="14" width="30" height="30" rx="6" fill="{p["b"]}" stroke="{p["bg"]}" stroke-width="5"/>')


def plus_orbit(p):
    """A ring with a small plus riding on it: something added to your orbit."""
    return (f'<circle cx="46" cy="54" r="30" fill="none" stroke="{p["a"]}" stroke-width="10"/>'
            f'<circle cx="74" cy="26" r="16" fill="{p["b"]}"/>'
            f'<path d="M74 18v16M66 26h16" stroke="{p["bg"]}" stroke-width="5" stroke-linecap="round"/>')


def module_hex(p):
    """Hexagon modules: a core with a new cell clicked onto its side, like a station growing."""
    def hx(cx, cy, r, fill, stroke=None):
        pts = " ".join(f"{cx + r * math.cos(math.radians(60 * i)):.1f},{cy + r * math.sin(math.radians(60 * i)):.1f}" for i in range(6))
        st = f' stroke="{stroke}" stroke-width="5"' if stroke else ""
        return f'<polygon points="{pts}" fill="{fill}"{st}/>'
    return hx(38, 54, 28, p["a"]) + hx(38 + 42, 54 - 24.2, 17, p["b"], p["bg"])


def a_plus(p):
    """A bold A with a small block added to its foot: the letter, extended. Not a doorway: sharp and open."""
    return (f'<path d="M14 86L42 14h12l28 72H68l-7-19H35l-7 19zM39 55h18l-9-25z" fill="{p["ink"]}" fill-rule="evenodd"/>'
            f'<rect x="74" y="66" width="20" height="20" rx="4" fill="{p["b"]}"/>')


VARIANTS = [
    ("moon", "Planet and moon", "Your world, and the tether added to it: a smaller moon joined on. Simple and strong at every size.", moon),
    ("docking", "Docking module", "A space-station module docking onto the core. An tether in space: something bolted on that makes it do more.", docking),
    ("bridge", "Ring and node", "A ring with a smaller node bridged off it: what you have, and the extra you've added.", bridge),
    ("binary", "Binary star", "A bright star with a smaller companion on its orbit. The tether as a companion.", binary),
    ("corner", "Extension", "A square with a smaller square added at its corner. The most direct, abstract way to say tether.", corner),
    ("plus-orbit", "Plus on the ring", "A ring with a plus riding on it: one more thing added to your orbit.", plus_orbit),
    ("module", "Hex modules", "A core cell with a new one clicked onto its side, like a station growing a module.", module_hex),
    ("a-plus", "A, extended", "A sharp A with a small block added at its foot: the letter, with an extension.", a_plus),
]


def row(items):
    out = []
    os.makedirs(f"{ms.HERE}/fit", exist_ok=True)
    for key, name, note, fn in items:
        open(f"{ms.HERE}/fit/{key}.svg", "w").write(ms.svg(fn(PALETTES[0]), PALETTES[0]["bg"]))
        tiles = "".join(f'<figure class="theme"><div style="background:{p["bg"]}">{ms.svg(fn(p))}</div><figcaption>{p["name"]}</figcaption></figure>' for p in PALETTES)
        sizes = "".join(f'<img src="logos/fit/{key}.svg" width="{w}" alt="">' for w in (48, 28, 16))
        lock = f'<div class="lk">{ms.svg(fn(PALETTES[0]), size=40)}<span>Tether</span></div>'
        out.append(f'<article class="var"><div class="head"><h3>{name}</h3><p>{note}</p><div class="sizes">{sizes}</div>{lock}</div><div class="themes">{tiles}</div></article>')
    return "".join(out)


page = open(f"{ms.SITE}/icons.html").read()
head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Tether</title>", "<title>Icons that fit Tether</title>")
foot = page[page.index("</main>"):]
style = open(f"{ms.SITE}/sprout.html").read()
style = style[style.index("<style>"):style.index("</style>") + 8]
body = f'''{style}
<style>.lk{{display:flex;align-items:center;gap:10px;margin-top:16px;padding:10px 14px;border-radius:12px;background:#0e0f12;border:1px solid #2a2d34}}.lk span{{font-size:22px;font-weight:650;letter-spacing:-.02em}}</style>
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>Icons that fit Tether.</h1>
<p class="lede">An tether is something added on to what you already have. These say that through space and simple shapes, with no houses or doors: a moon, a docking module, a companion star, an extension. Each is shown in five themes, small, and next to the name.</p>
<p class="muted">Also see <a href="emblems.html">emblems</a>.</p></div></section>
<section><div class="wrap">{row(VARIANTS)}</div></section>
'''
open(f"{ms.SITE}/fit.html", "w").write(head + body + foot)
print("ok", len(VARIANTS))
