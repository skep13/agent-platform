"""Builds sites/tether/sprout.html: variations of the sprout logo (the Calm nature mood).

Run: python3 make_sprout.py
"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)

PALETTES = [
    {"name": "Sage & forest", "bg": "#eef1e8", "ink": "#22352a", "a": "#7fa37a", "b": "#2f5d43", "c": "#c9b98d"},
    {"name": "Forest at night", "bg": "#121a15", "ink": "#e4ecdf", "a": "#9cc496", "b": "#4f8d68", "c": "#c9b98d"},
    {"name": "Arty red & Marina blue", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#c8203e", "b": "#3a67e0", "c": "#8a8f99"},
    {"name": "Red & blue on paper", "bg": "#f4f2ec", "ink": "#1b1c20", "a": "#c8203e", "b": "#3a67e0", "c": "#cfc8b8"},
    {"name": "Mono", "bg": "#f4f4f2", "ink": "#151515", "a": "#151515", "b": "#151515", "c": "#151515"},
]


def v_original(p):
    return (f'<path d="M50 88V46" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M50 52C50 30 34 18 14 18c0 22 14 34 36 34z" fill="{p["a"]}"/>'
            f'<path d="M50 46c0-18 14-28 32-28 0 18-12 28-32 28z" fill="{p["b"]}"/>'
            f'<path d="M26 88h48" stroke="{p["c"]}" stroke-width="6" stroke-linecap="round"/>')


def v_balanced(p):
    """Two equal leaves, so neither colour wins."""
    return (f'<path d="M50 86V48" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M50 50C50 30 36 18 16 18c0 20 14 32 34 32z" fill="{p["a"]}"/>'
            f'<path d="M50 50C50 30 64 18 84 18c0 20-14 32-34 32z" fill="{p["b"]}"/>')


def v_tile(p):
    """The sprout inside a rounded tile, as an app icon."""
    return (f'<rect x="6" y="6" width="88" height="88" rx="24" fill="{p["b"]}"/>'
            f'<path d="M50 80V50" stroke="{p["bg"]}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M50 54C50 36 38 26 22 26c0 18 12 28 28 28z" fill="{p["bg"]}"/>'
            f'<path d="M50 48c0-15 11-23 26-23 0 15-10 23-26 23z" fill="{p["a"]}"/>')


def v_line(p):
    """Outline only: light and airy."""
    return (f'<g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="5">'
            f'<path d="M50 88V46" stroke="{p["ink"]}"/>'
            f'<path d="M50 52C50 30 34 18 14 18c0 22 14 34 36 34z" stroke="{p["a"]}"/>'
            f'<path d="M50 46c0-18 14-28 32-28 0 18-12 28-32 28z" stroke="{p["b"]}"/>'
            f'<path d="M50 46c-8-6-18-10-28-24" stroke="{p["a"]}" stroke-width="2.5"/>'
            f'<path d="M50 42c7-5 16-8 25-18" stroke="{p["b"]}" stroke-width="2.5"/></g>')


def v_veins(p):
    """Leaves with a vein down the middle, more botanical."""
    return (f'<path d="M50 88V46" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M50 52C50 30 34 18 14 18c0 22 14 34 36 34z" fill="{p["a"]}"/>'
            f'<path d="M50 52C42 40 30 28 18 22" stroke="{p["bg"]}" stroke-width="2.5" fill="none" stroke-linecap="round"/>'
            f'<path d="M50 46c0-18 14-28 32-28 0 18-12 28-32 28z" fill="{p["b"]}"/>'
            f'<path d="M50 46c7-10 17-19 29-25" stroke="{p["bg"]}" stroke-width="2.5" fill="none" stroke-linecap="round"/>')


def v_pot(p):
    """The sprout in a little pot: it lives at your place."""
    return (f'<path d="M50 62V42" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>'
            f'<path d="M50 46C50 28 37 18 20 18c0 18 12 28 30 28z" fill="{p["a"]}"/>'
            f'<path d="M50 42c0-15 12-23 27-23 0 15-10 23-27 23z" fill="{p["b"]}"/>'
            f'<path d="M28 62h44l-6 26H34z" fill="{p["c"]}"/><path d="M26 60h48v6H26z" fill="{p["ink"]}"/>')


def v_seedA(p):
    """The stem and leaves make an A for Tether."""
    return (f'<path d="M22 88L50 34l28 54M34 66h32" fill="none" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>'
            f'<path d="M50 36C50 20 39 11 24 11c0 16 11 25 26 25z" fill="{p["a"]}"/>'
            f'<path d="M50 32c0-13 10-20 23-20 0 13-9 20-23 20z" fill="{p["b"]}"/>')


def v_circle(p):
    """The sprout in a circle, like a seal or a sticker."""
    return (f'<circle cx="50" cy="50" r="44" fill="{p["a"]}" opacity=".18"/><circle cx="50" cy="50" r="44" fill="none" stroke="{p["b"]}" stroke-width="3"/>'
            f'<path d="M50 78V50" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>'
            f'<path d="M50 54C50 36 38 26 22 26c0 18 12 28 28 28z" fill="{p["a"]}"/>'
            f'<path d="M50 48c0-15 11-23 26-23 0 15-10 23-26 23z" fill="{p["b"]}"/>'
            f'<path d="M34 78h32" stroke="{p["c"]}" stroke-width="5" stroke-linecap="round"/>')


VARIANTS = [
    ("original", "The original", "As it was on the moods page: two leaves, a stem and the ground.", v_original),
    ("balanced", "Balanced", "Two leaves the same size, so the two colours share equally. Neater as a small icon.", v_balanced),
    ("tile", "App tile", "The sprout cut out of a rounded tile, ready to be the app's icon on a phone or the dock.", v_tile),
    ("line", "Line drawing", "Just outlines, with a hint of a vein. Light and airy, best at larger sizes.", v_line),
    ("veins", "Botanical", "Solid leaves with a vein down each, closer to a real plant.", v_veins),
    ("pot", "In a pot", "The sprout in a little pot: it grows at your place, on your own machine.", v_pot),
    ("seed-a", "Seed A", "The stem splits into an A, with the leaves on top. Tether is in the shape.", v_seedA),
    ("circle", "Seal", "The sprout in a circle, for stickers, the About screen and the website footer.", v_circle),
]


def room_grove(p):
    return "".join(f'<path d="M{x} 86V60" stroke="{p["ink"]}" stroke-width="4"/><circle cx="{x}" cy="{y}" r="{r}" fill="{c}"/>'
                   for x, y, r, c in [(24, 50, 15, p["a"]), (50, 40, 20, p["b"]), (76, 50, 15, p["a"])]) + \
        f'<path d="M8 86h84" stroke="{p["c"]}" stroke-width="5" stroke-linecap="round"/>'


def room_garden(p):
    """Three sprouts in a row: a garden of everyone's agents."""
    out = []
    for x, a, b in [(22, p["a"], p["b"]), (50, p["b"], p["a"]), (78, p["a"], p["b"])]:
        out.append(f'<path d="M{x} 82V58" stroke="{p["ink"]}" stroke-width="4" stroke-linecap="round"/>'
                   f'<path d="M{x} 62c0-12-8-19-19-19 0 12 8 19 19 19z" fill="{a}"/>'
                   f'<path d="M{x} 58c0-10 7-16 17-16 0 10-7 16-17 16z" fill="{b}"/>')
    return "".join(out) + f'<path d="M8 84h84" stroke="{p["c"]}" stroke-width="5" stroke-linecap="round"/>'


def room_greenhouse(p):
    """A greenhouse with three sprouts inside: the company that looks after the garden."""
    return (f'<path d="M14 86V44L50 16l36 28v42z" fill="none" stroke="{p["ink"]}" stroke-width="4" stroke-linejoin="round"/>'
            f'<path d="M50 16v70M14 60h72" stroke="{p["ink"]}" stroke-width="2" opacity=".45"/>'
            + "".join(f'<path d="M{x} 82V72" stroke="{p["ink"]}" stroke-width="3"/><path d="M{x} 74c0-7-5-11-11-11 0 7 5 11 11 11z" fill="{p["a"]}"/>'
                      f'<path d="M{x} 72c0-6 4-9 10-9 0 6-4 9-10 9z" fill="{p["b"]}"/>' for x in (30, 50, 70)))


ROOM = [
    ("grove", "Grove", "Three trees, from the moods page.", room_grove),
    ("garden", "Garden", "Three sprouts side by side: everyone's agents growing together.", room_garden),
    ("greenhouse", "Greenhouse", "A glasshouse with sprouts inside: the company that looks after the garden.", room_greenhouse),
]


def svg(inner, bg=None, size=None):
    frame = f'<rect width="100" height="100" rx="22" fill="{bg}"/>' if bg else ""
    wh = f' width="{size}" height="{size}"' if size else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"{wh}>{frame}{inner}</svg>'


def row(items, prefix):
    out = []
    for key, name, note, fn in items:
        os.makedirs(f"{HERE}/sprout", exist_ok=True)
        open(f"{HERE}/sprout/{prefix}-{key}.svg", "w").write(svg(fn(PALETTES[0]), PALETTES[0]["bg"]))
        tiles = "".join(f'<figure class="theme"><div style="background:{p["bg"]}">{svg(fn(p))}</div><figcaption>{p["name"]}</figcaption></figure>' for p in PALETTES)
        sizes = "".join(f'<img src="logos/sprout/{prefix}-{key}.svg" width="{w}" alt="">' for w in (48, 28, 16))
        out.append(f'<article class="var"><div class="head"><h3>{name}</h3><p>{note}</p><div class="sizes">{sizes}</div></div><div class="themes">{tiles}</div></article>')
    return "".join(out)


lockup_p = PALETTES[0]
lockups = "".join(
    f'<div class="lockup" style="background:{p["bg"]};color:{p["ink"]}">{svg(v_balanced(p), size=64)}'
    f'<span>Tether</span><small>by Room of AIs</small></div>' for p in (PALETTES[0], PALETTES[1], PALETTES[2], PALETTES[3]))

page = open(f"{SITE}/icons.html").read()
head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Tether</title>", "<title>Sprout · Tether</title>")
head = head.replace('<link rel="stylesheet" href="site.css">', '<link rel="stylesheet" href="site.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif&family=Instrument+Sans:wght@400;500;600&display=swap">')
foot = page[page.index("</main>"):]
body = f'''
<style>
.var{{display:grid;grid-template-columns:260px 1fr;gap:24px;padding:22px;margin-bottom:14px;border-radius:16px;background:linear-gradient(180deg,#17191e,#141619);border:1px solid #23262c}}
@media (max-width:900px){{.var{{grid-template-columns:1fr}}}}
.var h3{{font-size:20px;margin:0 0 6px}}
.var p{{color:#a8adb6;font-size:14px;margin:0 0 14px}}
.sizes{{display:flex;gap:12px;align-items:center}}
.themes{{display:flex;gap:12px;flex-wrap:wrap}}
.theme{{margin:0;width:112px}}
.theme div{{border-radius:14px;padding:12px;border:1px solid #2a2d34}}
.theme svg{{display:block;width:100%;height:auto}}
.theme figcaption{{font-size:11.5px;color:#8a8f99;margin-top:6px}}
.lockups{{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}}
.lockup{{border-radius:16px;padding:26px;display:flex;align-items:center;gap:14px;flex-wrap:wrap;border:1px solid #2a2d34}}
.lockup span{{font-family:"Instrument Serif",serif;font-size:46px;line-height:1}}
.lockup small{{font-family:"Instrument Sans",sans-serif;font-size:13px;opacity:.7;width:100%;margin-left:78px;margin-top:-10px}}
</style>
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>The sprout.</h1>
<p class="lede">Eight takes on the sprout for Tether and three partners for Room of AIs. Each is shown in the calm nature colours, in Arty&rsquo;s red and Marina&rsquo;s blue, and in black and white.</p>
<p class="muted">Back to <a href="moods.html">all brand moods</a>.</p></div></section>
<section><div class="wrap"><div class="section-head"><h2>With the name</h2><p>The balanced sprout next to the name in Instrument Serif, the mood&rsquo;s font.</p></div>
<div class="lockups">{lockups}</div></div></section>
<section><div class="wrap"><div class="section-head"><h2>Tether sprouts</h2></div>{row(VARIANTS, "tether")}</div></section>
<section><div class="wrap"><div class="section-head"><h2>Room of AIs</h2><p>Partners for the company: one sprout is your agent; many make a garden.</p></div>{row(ROOM, "roomofais")}</div></section>
'''
open(f"{SITE}/sprout.html", "w").write(head + body + foot)
print("ok", len(VARIANTS), len(ROOM))
