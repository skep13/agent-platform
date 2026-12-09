"""Builds sites/tether/moods.html: brand moods for Tether and Room of AIs, each with a new idea
behind the logo, its own palette and fonts, and every logo shown in several colour themes.

Run: python3 make_moods.py
"""
import math, os

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)

# Every logo is drawn from a palette: bg (background), ink (main), a / b (two colours), c (accent).
TETHER_RB = {"name": "Tether red & blue", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#c8203e", "b": "#3a67e0", "c": "#ff6b81"}
MONO_DARK = {"name": "Mono on dark", "bg": "#111111", "ink": "#f2f2f2", "a": "#f2f2f2", "b": "#9a9a9a", "c": "#f2f2f2"}
MONO_LIGHT = {"name": "Mono on light", "bg": "#f4f4f2", "ink": "#151515", "a": "#151515", "b": "#6b6b6b", "c": "#151515"}


# ---- the logos: each takes a palette p and returns the inside of a 100x100 SVG

def fox(p):
    """A fox face: a clever, quick helper."""
    return (f'<path d="M14 18l22 22h28l22-22-6 40-30 30-30-30z" fill="{p["a"]}"/>'
            f'<path d="M50 88L32 70l18-6 18 6z" fill="{p["ink"]}"/>'
            f'<path d="M20 30l12 12-10 6zM80 30L68 42l10 6z" fill="{p["b"]}"/>'
            f'<circle cx="38" cy="56" r="4" fill="{p["bg"]}"/><circle cx="62" cy="56" r="4" fill="{p["bg"]}"/>'
            f'<path d="M46 80h8l-4 5z" fill="{p["bg"]}"/>')


def key(p):
    """A key: your own agent, your own machine, you hold it."""
    return (f'<circle cx="34" cy="50" r="20" fill="none" stroke="{p["a"]}" stroke-width="9"/>'
            f'<circle cx="34" cy="50" r="5" fill="{p["c"]}"/>'
            f'<path d="M54 50h34M76 50v14M86 50v10" stroke="{p["a"]}" stroke-width="9" stroke-linecap="square" fill="none"/>')


def hive(p):
    """Hexagons in a cluster: many AIs, one hive."""
    def hx(cx, cy, r, fill):
        pts = " ".join(f"{cx + r * math.cos(math.radians(60 * i + 30)):.1f},{cy + r * math.sin(math.radians(60 * i + 30)):.1f}" for i in range(6))
        return f'<polygon points="{pts}" fill="{fill}"/>'
    r, dx, dy = 15, 27, 23.4
    cells = [(50, 50, p["a"]), (50 - dx, 50, p["b"]), (50 + dx, 50, p["b"]), (50 - dx / 2, 50 - dy, p["ink"]),
             (50 + dx / 2, 50 - dy, p["b"]), (50 - dx / 2, 50 + dy, p["b"]), (50 + dx / 2, 50 + dy, p["ink"])]
    return "".join(hx(x, y, r, f) for x, y, f in cells)


def lighthouse(p):
    """A lighthouse: always on, keeps watch, shows the way."""
    return (f'<path d="M6 30l34 10v-8z" fill="{p["c"]}" opacity=".55"/><path d="M94 30L60 40v-8z" fill="{p["c"]}" opacity=".55"/>'
            f'<path d="M40 26h20l-2-8H42z" fill="{p["ink"]}"/><rect x="41" y="26" width="18" height="12" fill="{p["c"]}"/>'
            f'<path d="M38 38h24l6 50H32z" fill="{p["a"]}"/><path d="M36 54h28l1.5 12h-31z" fill="{p["ink"]}"/>'
            f'<path d="M20 88h60" stroke="{p["b"]}" stroke-width="5" stroke-linecap="round"/>')


def sprout(p):
    """A seedling: something that grows on your own ground."""
    return (f'<path d="M50 88V46" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M50 52C50 30 34 18 14 18c0 22 14 34 36 34z" fill="{p["a"]}"/>'
            f'<path d="M50 46c0-18 14-28 32-28 0 18-12 28-32 28z" fill="{p["b"]}"/>'
            f'<path d="M26 88h48" stroke="{p["c"]}" stroke-width="6" stroke-linecap="round"/>')


def bracket(p):
    """A terminal prompt in brackets: an agent that does real work."""
    return (f'<path d="M30 14H14v72h16" fill="none" stroke="{p["ink"]}" stroke-width="10" stroke-linecap="square"/>'
            f'<path d="M70 14h16v72H70" fill="none" stroke="{p["ink"]}" stroke-width="10" stroke-linecap="square"/>'
            f'<path d="M32 36l14 14-14 14" fill="none" stroke="{p["a"]}" stroke-width="9" stroke-linecap="square"/>'
            f'<rect x="52" y="58" width="18" height="8" fill="{p["b"]}"/>')


def planet(p):
    """A planet with a moon: your personal agent, and the global network around it."""
    return (f'<ellipse cx="50" cy="52" rx="44" ry="13" fill="none" stroke="{p["b"]}" stroke-width="4" transform="rotate(-18 50 52)"/>'
            f'<circle cx="50" cy="52" r="24" fill="{p["a"]}"/>'
            f'<path d="M26 52a24 24 0 0 0 48 0" fill="{p["bg"]}" opacity=".18"/>'
            f'<path d="M8.5 63A44 13 -18 0 0 91.5 41" fill="none" stroke="{p["b"]}" stroke-width="4" transform="rotate(0)"/>'
            f'<circle cx="84" cy="24" r="6" fill="{p["c"]}"/>')


def compass(p):
    """A compass needle: an agent that knows which way to go."""
    return (f'<circle cx="50" cy="50" r="40" fill="none" stroke="{p["ink"]}" stroke-width="4"/>'
            f'<path d="M50 14l10 36H40z" fill="{p["a"]}"/><path d="M50 86L40 50h20z" fill="{p["b"]}"/>'
            f'<circle cx="50" cy="50" r="5" fill="{p["bg"]}" stroke="{p["ink"]}" stroke-width="3"/>')


# Room of AIs marks, one per mood
def den(p):      # playful: three foxes' ears in a row
    return "".join(f'<path d="M{x - 13} 70l3-34 10 12 10-12 3 34z" fill="{c}"/>' for x, c in [(26, p["a"]), (50, p["ink"]), (74, p["b"])]) + \
        f'<path d="M10 78h80" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>'


def keyring(p):  # luxury: three keys on one ring
    return (f'<circle cx="50" cy="30" r="16" fill="none" stroke="{p["a"]}" stroke-width="5"/>'
            + "".join(f'<path d="M50 46L{x} 84" stroke="{c}" stroke-width="5" stroke-linecap="round"/><circle cx="{x}" cy="86" r="5" fill="{c}"/>'
                      for x, c in [(30, p["a"]), (50, p["c"]), (70, p["a"])]))


def comb(p):     # techy: honeycomb with one lit cell
    out = []
    for row in range(3):
        for col in range(3):
            cx, cy = 22 + col * 24 + (12 if row % 2 else 0), 27 + row * 21
            pts = " ".join(f"{cx + 12.5 * math.cos(math.radians(60 * i + 30)):.1f},{cy + 12.5 * math.sin(math.radians(60 * i + 30)):.1f}" for i in range(6))
            lit = (row, col) == (1, 1)
            out.append(f'<polygon points="{pts}" fill="{p["a"] if lit else "none"}" stroke="{p["ink"]}" stroke-width="2.5"/>')
    return "".join(out)


def harbour(p):  # retro: three lights along a harbour wall
    return (f'<path d="M8 74h84v14H8z" fill="{p["a"]}"/>'
            + "".join(f'<rect x="{x - 6}" y="44" width="12" height="30" fill="{p["ink"]}"/><circle cx="{x}" cy="38" r="7" fill="{c}"/>'
                      for x, c in [(24, p["c"]), (50, p["b"]), (76, p["c"])]))


def grove(p):    # nature: three trees
    return "".join(f'<path d="M{x} 86V60" stroke="{p["ink"]}" stroke-width="4"/><circle cx="{x}" cy="{y}" r="{r}" fill="{c}"/>'
                   for x, y, r, c in [(24, 50, 15, p["a"]), (50, 40, 20, p["b"]), (76, 50, 15, p["a"])]) + \
        f'<path d="M8 86h84" stroke="{p["c"]}" stroke-width="5" stroke-linecap="round"/>'


def stack(p):    # brutalist: stacked blocks
    return (f'<rect x="12" y="58" width="76" height="28" fill="{p["ink"]}"/><rect x="24" y="34" width="52" height="24" fill="{p["a"]}"/>'
            f'<rect x="36" y="12" width="28" height="22" fill="{p["b"]}"/>')


def system(p):   # cosmic: three planets on orbits
    return (f'<circle cx="50" cy="50" r="40" fill="none" stroke="{p["ink"]}" stroke-width="1.5" opacity=".5"/>'
            f'<circle cx="50" cy="50" r="24" fill="none" stroke="{p["ink"]}" stroke-width="1.5" opacity=".5"/>'
            f'<circle cx="50" cy="50" r="9" fill="{p["c"]}"/><circle cx="74" cy="50" r="6" fill="{p["a"]}"/>'
            f'<circle cx="21.7" cy="78.3" r="7" fill="{p["b"]}"/>')


def rose(p):     # red & blue: a compass rose of rooms
    return (f'<path d="M50 8l8 34 34 8-34 8-8 34-8-34-34-8 34-8z" fill="{p["ink"]}"/>'
            f'<path d="M50 8l8 34-8 8z" fill="{p["a"]}"/><path d="M92 50l-34 8-8-8z" fill="{p["b"]}"/>'
            f'<path d="M50 92l-8-34 8-8z" fill="{p["a"]}"/><path d="M8 50l34-8 8 8z" fill="{p["b"]}"/>')


MOODS = [
    {"key": "playful", "mood": "Playful", "idea": "The fox", "tether": fox, "room": den,
     "why": "A fox is quick, clever and friendly: a helper that runs errands for you. The company is the den where they gather.",
     "font": "Fredoka", "weight": 600, "body": "Nunito", "tagline": "Your clever little helper.",
     "pal": {"name": "Coral & sky", "bg": "#fff6ef", "ink": "#2b2233", "a": "#ff6b4a", "b": "#4bb3fd", "c": "#ffc94a"}},
    {"key": "luxury", "mood": "Luxury", "idea": "The key", "tether": key, "room": keyring,
     "why": "A key says it's yours, and only you open it. Quiet, expensive-feeling and private.",
     "font": "Cormorant Garamond", "weight": 600, "body": "Inter", "tagline": "Private by design.",
     "pal": {"name": "Black & gold", "bg": "#0c0b09", "ink": "#efe6d2", "a": "#c9a45c", "b": "#7a6337", "c": "#efe6d2"}},
    {"key": "techy", "mood": "Techy", "idea": "The hive", "tether": hive, "room": comb,
     "why": "A hive is many workers acting as one. Fits routing jobs across many models, and the global network.",
     "font": "Space Grotesk", "weight": 700, "body": "JetBrains Mono", "tagline": "Many models. One agent.",
     "pal": {"name": "Lime & graphite", "bg": "#0b0d0b", "ink": "#e6ffe0", "a": "#b6ff3b", "b": "#3c4a3a", "c": "#b6ff3b"}},
    {"key": "retro", "mood": "Retro warm", "idea": "The lighthouse", "tether": lighthouse, "room": harbour,
     "why": "A lighthouse is always on and keeps watch through the night: an agent that works around the clock.",
     "font": "DM Serif Display", "weight": 400, "body": "DM Sans", "tagline": "Always on. Always watching out.",
     "pal": {"name": "Tomato & teal", "bg": "#f6ecd9", "ink": "#243a3f", "a": "#e2553b", "b": "#2f7f83", "c": "#f2b63c"}},
    {"key": "nature", "mood": "Calm nature", "idea": "The sprout", "tether": sprout, "room": grove,
     "why": "A seedling grows on your own ground and gets stronger with time. Calm, patient, rooted at home.",
     "font": "Instrument Serif", "weight": 400, "body": "Instrument Sans", "tagline": "Grows on your own ground.",
     "pal": {"name": "Sage & forest", "bg": "#eef1e8", "ink": "#22352a", "a": "#7fa37a", "b": "#2f5d43", "c": "#c9b98d"}},
    {"key": "brutal", "mood": "Bold brutalist", "idea": "The prompt", "tether": bracket, "room": stack,
     "why": "Square brackets and a cursor: a no-nonsense tool that gets on with the job. Loud and confident.",
     "font": "Archivo Black", "weight": 400, "body": "Archivo", "tagline": "Hand it the job.",
     "pal": {"name": "Yellow & black", "bg": "#ffe14a", "ink": "#111111", "a": "#111111", "b": "#ff3d2e", "c": "#111111"}},
    {"key": "cosmic", "mood": "Cosmic", "idea": "The planet", "tether": planet, "room": system,
     "why": "Your agent is the planet; the global network is the ring around it. The company is the whole system.",
     "font": "Sora", "weight": 700, "body": "Sora", "tagline": "Your world, and everyone's.",
     "pal": {"name": "Violet & night", "bg": "#0d0a1f", "ink": "#ece8ff", "a": "#8b5cf6", "b": "#38bdf8", "c": "#f0abfc"}},
    {"key": "house", "mood": "Tether red & blue", "idea": "The compass", "tether": compass, "room": rose,
     "why": "A compass needle that knows which way to go, in Arty's red and Marina's blue. Closest to today's look.",
     "font": "Geist", "weight": 650, "body": "Geist", "tagline": "Points your work the right way.",
     "pal": dict(TETHER_RB, name="Arty red & Marina blue")},
]


def svg(inner, bg=None, size=None):
    frame = f'<rect width="100" height="100" rx="22" fill="{bg}"/>' if bg else ""
    wh = f' width="{size}" height="{size}"' if size else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"{wh}>{frame}{inner}</svg>'


def theme_tile(fn, p):
    return (f'<figure class="theme"><div style="background:{p["bg"]}">{svg(fn(p))}</div>'
            f'<figcaption>{p["name"]}</figcaption></figure>')


def swatches(p):
    return "".join(f'<i style="background:{p[k]}" title="{p[k]}"></i>' for k in ("bg", "ink", "a", "b", "c"))


def build(MOODS, out, title, lede, links, folder="moods"):
    fonts = sorted({m["font"] for m in MOODS} | {m["body"] for m in MOODS})
    font_url = "https://fonts.googleapis.com/css2?" + "&".join(
        "family=" + f.replace(" ", "+") + ":wght@400;500;600;700" for f in fonts if f not in ("Archivo Black", "DM Serif Display", "Instrument Serif")
    ) + "&family=Archivo+Black&family=DM+Serif+Display&family=Instrument+Serif&display=swap"

    cards = []
    for m in MOODS:
        p = m["pal"]
        os.makedirs(f"{HERE}/{folder}", exist_ok=True)
        open(f"{HERE}/{folder}/tether-{m['key']}.svg", "w").write(svg(m["tether"](p), p["bg"]))
        open(f"{HERE}/{folder}/roomofais-{m['key']}.svg", "w").write(svg(m["room"](p), p["bg"]))
        themes = "".join(theme_tile(m["tether"], t) for t in (p, TETHER_RB, MONO_DARK, MONO_LIGHT))
        room_themes = "".join(theme_tile(m["room"], t) for t in (p, TETHER_RB, MONO_LIGHT))
        cards.append(f'''
    <article class="mood" style="--m-bg:{p['bg']};--m-ink:{p['ink']};--m-a:{p['a']};--m-b:{p['b']}">
      <div class="hero-tile">
        <div class="lockup">{svg(m["tether"](p), size=88)}<span style="font-family:'{m['font']}';font-weight:{m['weight']}">Tether</span></div>
        <p class="tag-line" style="font-family:'{m['body']}'">{m['tagline']}</p>
        <div class="lockup small">{svg(m["room"](p), size=40)}<span style="font-family:'{m['font']}';font-weight:{m['weight']}">Room of AIs</span></div>
      </div>
      <div class="info">
        <span class="tag {'red' if MOODS.index(m) % 2 == 0 else 'blue'}">{m['mood']}</span>
        <h3>{m['idea']}</h3>
        <p>{m['why']}</p>
        <p class="meta"><b>Fonts</b> {m['font']} for the name, {m['body']} for text · <b>Palette</b> {p['name']} <span class="sw">{swatches(p)}</span></p>
        <h4>Tether logo in four colour themes</h4>
        <div class="themes">{themes}</div>
        <h4>Room of AIs logo</h4>
        <div class="themes">{room_themes}</div>
      </div>
    </article>''')

    page = open(f"{SITE}/icons.html").read()
    head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Tether</title>", f"<title>{title} · Tether</title>")
    head = head.replace('<link rel="stylesheet" href="site.css">', f'<link rel="stylesheet" href="site.css"><link rel="stylesheet" href="{font_url}">')
    foot = page[page.index("</main>"):]
    body = f'''
    <style>
    .mood{{display:grid;grid-template-columns:360px 1fr;gap:28px;padding:28px;margin-bottom:22px;border-radius:18px;
      background:linear-gradient(180deg,#17191e,#141619);border:1px solid #23262c;box-shadow:0 1px 0 rgba(255,255,255,.03) inset,0 24px 60px -30px rgba(0,0,0,.7)}}
    @media (max-width:900px){{.mood{{grid-template-columns:1fr}}}}
    .hero-tile{{background:var(--m-bg);color:var(--m-ink);border-radius:14px;padding:32px 26px;display:flex;flex-direction:column;justify-content:center;gap:18px;min-height:300px}}
    .lockup{{display:flex;align-items:center;gap:16px}}
    .lockup span{{font-size:44px;line-height:1;letter-spacing:-.02em}}
    .lockup.small span{{font-size:20px}}
    .tag-line{{margin:0;font-size:17px;opacity:.85}}
    .info h3{{font-size:26px;margin:10px 0 6px}}
    .info h4{{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#8a8f99;font-weight:500;margin:20px 0 10px}}
    .info .meta{{font-size:14px;color:#a8adb6;margin-top:10px}}
    .sw{{display:inline-flex;gap:4px;vertical-align:middle;margin-left:6px}}
    .sw i{{width:16px;height:16px;border-radius:5px;border:1px solid rgba(255,255,255,.15)}}
    .themes{{display:flex;gap:12px;flex-wrap:wrap}}
    .theme{{margin:0;width:104px}}
    .theme div{{border-radius:14px;padding:14px;border:1px solid #2a2d34}}
    .theme svg{{display:block;width:100%;height:auto}}
    .theme figcaption{{font-size:11.5px;color:#8a8f99;margin-top:6px}}
    </style>
    <section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>{title}.</h1>
    <p class="lede">{lede}</p>
    <p class="muted">{links}</p></div></section>
    <section><div class="wrap">{"".join(cards)}</div></section>
    '''
    open(f"{SITE}/{out}", "w").write(head + body + foot)
    print("ok", out, len(MOODS))


if __name__ == "__main__":
    build(MOODS, "moods.html", "Brand moods",
          "Eight whole looks, each with a new idea behind the logo, its own colours and its own fonts. Every logo is also shown in Tether red &amp; blue and in black and white, so you can mix a shape from one mood with the colours of another.",
          'Earlier shape options are on the <a href="logos.html">logo options</a> page. More directions: <a href="moods2.html">brand moods, round two</a>. Favourite so far: <a href="sprout.html">the sprout</a>.')
