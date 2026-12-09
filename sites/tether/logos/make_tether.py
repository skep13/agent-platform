"""Builds sites/tether/tether-logos.html: logos that fit the name Tether (an extra room added onto
your own place). No doorways. Run: python3 make_tether.py
"""
import os
import make_sprout as ms

PALETTES = [
    {"name": "Red & blue, dark", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#3a67e0", "b": "#c8203e", "c": "#ffd27a", "d": "#2a2d34"},
    {"name": "Red & blue, paper", "bg": "#f4f2ec", "ink": "#1b1c20", "a": "#3a67e0", "b": "#c8203e", "c": "#f2b63c", "d": "#d9d4c7"},
    {"name": "Night", "bg": "#101423", "ink": "#e8e9ec", "a": "#4a5a8c", "b": "#e8a33d", "c": "#ffd27a", "d": "#232a44"},
    {"name": "Sage", "bg": "#eef1e8", "ink": "#22352a", "a": "#2f5d43", "b": "#7fa37a", "c": "#e2b84a", "d": "#cfd8c6"},
    {"name": "Mono", "bg": "#f4f4f2", "ink": "#151515", "a": "#151515", "b": "#151515", "c": "#f4f4f2", "d": "#cfcfcb"},
]


def extension(p):
    """A house with a small bright extension built onto its side. That is an tether."""
    return (f'<path d="M12 86V44l26-22 26 22v42z" fill="none" stroke="{p["ink"]}" stroke-width="6" stroke-linejoin="round"/>'
            f'<path d="M64 86V56h24v30z" fill="{p["b"]}"/><path d="M60 58l16-10 16 10" fill="none" stroke="{p["b"]}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<path d="M6 86h88" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round"/>')


def blocks(p):
    """Abstract: a big square with a smaller one joined to its corner. The add-on."""
    return (f'<rect x="10" y="26" width="54" height="54" rx="10" fill="{p["a"]}"/>'
            f'<rect x="54" y="14" width="34" height="34" rx="8" fill="{p["b"]}" stroke="{p["bg"]}" stroke-width="5"/>')


def window(p):
    """A lit window at night: someone's home and working."""
    return (f'<rect x="16" y="16" width="68" height="68" rx="10" fill="{p["d"]}"/>'
            f'<rect x="24" y="24" width="52" height="52" rx="4" fill="{p["c"]}"/>'
            f'<path d="M50 24v52M24 50h52" stroke="{p["d"]}" stroke-width="6"/>'
            f'<rect x="24" y="24" width="26" height="26" fill="{p["b"]}" opacity=".35"/>')


def lit_tether(p):
    """A dark house outline with a glowing little tether beside it."""
    return (f'<path d="M8 86V46l24-20 24 20v40z" fill="{p["d"]}"/>'
            f'<path d="M56 86V54l14-10 14 10v32z" fill="{p["a"]}"/>'
            f'<rect x="63" y="60" width="14" height="14" rx="2" fill="{p["c"]}"/>'
            f'<path d="M4 86h92" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>')


def plan(p):
    """A floor plan: the main room, with a new room added on (highlighted)."""
    return (f'<path d="M12 18h50v64H12z" fill="none" stroke="{p["ink"]}" stroke-width="5"/>'
            f'<path d="M62 42h26v40H62" fill="{p["b"]}" fill-opacity=".9"/>'
            f'<path d="M62 42h26v40H62" fill="none" stroke="{p["ink"]}" stroke-width="5"/>'
            f'<path d="M62 54v16" stroke="{p["bg"]}" stroke-width="6"/>')


def wing(p):
    """Two roofs side by side: the house and its tether, as one mark."""
    return (f'<path d="M8 84V48l26-24 26 24v36z" fill="{p["a"]}"/>'
            f'<path d="M52 84V58l20-18 20 18v26z" fill="{p["b"]}" stroke="{p["bg"]}" stroke-width="4" stroke-linejoin="round"/>')


def plus_room(p):
    """A roofline with a plus: one more room, added on."""
    return (f'<path d="M14 82V46l30-26 30 26v36z" fill="none" stroke="{p["ink"]}" stroke-width="6" stroke-linejoin="round"/>'
            f'<circle cx="74" cy="72" r="18" fill="{p["b"]}"/><path d="M74 62v20M64 72h20" stroke="{p["bg"]}" stroke-width="6" stroke-linecap="round"/>')


def a_extension(p):
    """A lowercase a whose bowl is a little room attached to the stroke."""
    return (f'<path d="M64 30v54" stroke="{p["ink"]}" stroke-width="10" stroke-linecap="round"/>'
            f'<path d="M18 84V58l20-16 20 16v26z" fill="{p["b"]}"/>'
            f'<path d="M30 30c6-8 26-10 34 2" fill="none" stroke="{p["ink"]}" stroke-width="10" stroke-linecap="round"/>')


VARIANTS = [
    ("extension", "The extension", "A house outline with a small red extension built onto its side. Exactly what an tether is.", extension),
    ("wing", "House and wing", "Two solid roofs, the big one and its tether, as a single bold mark. Works well tiny.", wing),
    ("lit-tether", "The lit tether", "A dark house with the tether next to it lit up: your agent, working while the house sleeps.", lit_tether),
    ("plus-room", "Plus a room", "A roofline with a plus badge: one more room, added on to what you have.", plus_room),
    ("plan", "Floor plan", "An architect's plan: the main room, and a new room added on, filled in red.", plan),
    ("blocks", "Add-on blocks", "Abstract: a big blue block with a smaller red one joined to its corner. Modern and simple.", blocks),
    ("window", "Lit window", "A glowing window: someone's home, and the light's on while it works.", window),
    ("a-room", "The a", "A lowercase a whose bowl is a little room attached to the stroke. Letter and idea in one.", a_extension),
]

def row(items):
    out = []
    os.makedirs(f"{ms.HERE}/tether", exist_ok=True)
    for key, name, note, fn in items:
        open(f"{ms.HERE}/tether/{key}.svg", "w").write(ms.svg(fn(PALETTES[0]), PALETTES[0]["bg"]))
        tiles = "".join(f'<figure class="theme"><div style="background:{p["bg"]}">{ms.svg(fn(p))}</div><figcaption>{p["name"]}</figcaption></figure>' for p in PALETTES)
        sizes = "".join(f'<img src="logos/tether/{key}.svg" width="{w}" alt="">' for w in (48, 28, 16))
        out.append(f'<article class="var"><div class="head"><h3>{name}</h3><p>{note}</p><div class="sizes">{sizes}</div></div><div class="themes">{tiles}</div></article>')
    return "".join(out)


html = row(VARIANTS)

page = open(f"{ms.SITE}/icons.html").read()
head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Tether</title>", "<title>Tether logos · Tether</title>")
foot = page[page.index("</main>"):]
style = open(f"{ms.SITE}/sprout.html").read()
style = style[style.index("<style>"):style.index("</style>") + 8]
body = f'''{style}
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>Logos that fit Tether.</h1>
<p class="lede">An tether is an extra room built onto your own place. These eight say that without a doorway: extensions, wings, plans and a light left on. Each is shown in five colour themes and at small sizes.</p>
<p class="muted">Also see <a href="sprout.html">the sprout</a> and <a href="moods.html">brand moods</a>.</p></div></section>
<section><div class="wrap">{html}</div></section>
'''
open(f"{ms.SITE}/tether-logos.html", "w").write(head + body + foot)
print("ok", len(VARIANTS))
