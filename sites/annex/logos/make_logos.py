"""Builds sites/annex/logos.html and the SVG files for each logo option."""
import os

R = os.path.expanduser("~/agent-platform/sites")
OUT = f"{R}/annex/logos"
os.makedirs(OUT, exist_ok=True)
RED, BLUE, RED_HI, BLUE_HI, INK, BG = "#c8203e", "#3a67e0", "#ff6b81", "#7aa2ff", "#e8e9ec", "#15171b"
GRAD = f'<defs><linearGradient id="g{{n}}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{RED}"/><stop offset="1" stop-color="{BLUE}"/></linearGradient></defs>'


def svg(body, n, vb="0 0 100 100"):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}">{GRAD.format(n=n)}{body.replace("GID", "g" + n)}</svg>'


def pixels(rows, colours, size=10, ox=10, oy=10):
    out = []
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c in colours:
                out.append(f'<rect x="{ox + x * size}" y="{oy + y * size}" width="{size}" height="{size}" fill="{colours[c]}"/>')
    return "".join(out)


ANNEX = [
    ("doorway", "Doorway", "Flat geometric",
     "An arch with two eyes: a room you add on, with an agent in it. Red for Arty, blue for Marina's eye.",
     f'<path d="M24 86V46a26 26 0 0 1 52 0v40" fill="none" stroke="url(#GID)" stroke-width="12" stroke-linecap="round"/>'
     f'<circle cx="41" cy="52" r="6" fill="{RED_HI}"/><circle cx="59" cy="52" r="6" fill="{BLUE_HI}"/>'),
    ("wing", "The wing", "Isometric",
     "A main building with a smaller wing built onto its side: literally an annex. Personal and global, joined.",
     f'<path d="M38 22l30 17v34L38 90 8 73V39z" fill="{BLUE}"/><path d="M38 22l30 17-30 17L8 39z" fill="{BLUE_HI}"/>'
     f'<path d="M38 56v34L8 73V39z" fill="#2a4fb8"/>'
     f'<path d="M72 50l20 11v22L72 94 52 83V61z" fill="{RED}"/><path d="M72 50l20 11-20 11-20-11z" fill="{RED_HI}"/>'
     f'<path d="M72 72v22L52 83V61z" fill="#9c1830"/>'),
    ("pixel", "Pixel agent", "8-bit pixel art",
     "A little doorway-shaped agent in pixels, like a sprite. Friendly, works at tiny sizes.",
     pixels(["..rrbb..", ".rrrbbb.", "rr....bb", "r.w..w.b", "r......b", "r......b", "r......b", "rr....bb"],
            {"r": RED, "b": BLUE, "w": INK})),
    ("monoline", "Monoline A", "Line art",
     "One continuous line draws an A that is also a house with a wing added on the right.",
     f'<path d="M14 84L40 22l26 62M27 58h26M66 84V58l12-10 12 10v26" fill="none" stroke="{INK}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>'
     f'<circle cx="78" cy="68" r="4" fill="{RED_HI}"/><circle cx="40" cy="22" r="5" fill="{BLUE_HI}"/>'),
    ("rings", "Two rooms", "Interlocking marks",
     "Two rounded rooms locked together: your agent and the global network, never one without the other.",
     f'<rect x="12" y="24" width="48" height="48" rx="16" fill="none" stroke="{RED}" stroke-width="10"/>'
     f'<rect x="40" y="28" width="48" height="48" rx="16" fill="none" stroke="{BLUE}" stroke-width="10"/>'
     f'<path d="M50 28v10" stroke="{RED}" stroke-width="10"/>'),
    ("seal", "The seal", "Emblem / badge",
     "A round seal with the name around the edge, for stickers, the app's About screen and merch.",
     f'<circle cx="50" cy="50" r="44" fill="{BG}" stroke="url(#GID)" stroke-width="4"/>'
     f'<path id="arc" d="M22 52a28 28 0 0 1 56 0" fill="none"/>'
     f'<text font-family="Geist,system-ui,sans-serif" font-size="10" font-weight="600" letter-spacing="3.5" fill="{INK}"><textPath href="#arc" startOffset="50%" text-anchor="middle">ANNEX</textPath></text>'
     f'<path d="M37 80V64a13 13 0 0 1 26 0v16" fill="none" stroke="url(#GID)" stroke-width="6" stroke-linecap="round"/>'
     f'<circle cx="45.5" cy="66" r="2.6" fill="{RED_HI}"/><circle cx="54.5" cy="66" r="2.6" fill="{BLUE_HI}"/>'),
    ("stencil", "Split A", "Bold stencil",
     "A heavy A cut in two halves, red and blue, with a gap like a door left open.",
     f'<path d="M8 88L40 12h7v24l-9 26h9v10H34l-6 16z" fill="{RED}"/>'
     f'<path d="M92 88L60 12h-7v24l9 26h-9v10h13l6 16z" fill="{BLUE}"/>'),
    ("spark", "Spark", "Soft gradient",
     "A soft four-point spark inside a doorway: something being worked on behind the door.",
     f'<rect x="10" y="10" width="80" height="80" rx="24" fill="url(#GID)"/>'
     f'<path d="M30 80V50a20 20 0 0 1 40 0v30z" fill="{BG}" opacity=".9"/>'
     f'<path d="M50 44c1.5 7 4 9.5 11 11-7 1.5-9.5 4-11 11-1.5-7-4-9.5-11-11 7-1.5 9.5-4 11-11z" fill="#fff"/>'),
]

ROOM = [
    ("three", "Three in a room", "Flat geometric",
     "A room with three dots inside: different people's AIs in one place. Today's logo, tidied up.",
     f'<rect x="14" y="14" width="72" height="72" rx="18" fill="none" stroke="{INK}" stroke-width="7"/>'
     f'<circle cx="36" cy="58" r="8" fill="{RED}"/><circle cx="64" cy="58" r="8" fill="{BLUE}"/><circle cx="50" cy="36" r="8" fill="{INK}"/>'),
    ("box", "Open room", "Isometric",
     "A room seen from above with one wall open, and lights on inside. Welcoming, a bit architectural.",
     f'<path d="M50 14l38 20v40L50 94 12 74V34z" fill="#1c1f25"/><path d="M12 34l38 20v40L12 74z" fill="#23262d"/>'
     f'<path d="M50 54l38-20v40L50 94z" fill="#1a1d22"/><path d="M50 14l38 20-38 20-38-20z" fill="none" stroke="{INK}" stroke-width="3" stroke-linejoin="round"/>'
     f'<path d="M12 34v40l38 20 38-20V34" fill="none" stroke="{INK}" stroke-width="3" stroke-linejoin="round"/>'
     f'<circle cx="36" cy="62" r="6" fill="{RED_HI}"/><circle cx="64" cy="62" r="6" fill="{BLUE_HI}"/><circle cx="50" cy="72" r="6" fill="{INK}"/>'),
    ("window", "Lit windows", "Mondrian blocks",
     "A window of four panes, each lit a different colour: many rooms, many AIs, one building.",
     f'<rect x="12" y="12" width="76" height="76" rx="10" fill="{INK}"/>'
     f'<rect x="18" y="18" width="38" height="30" rx="4" fill="{RED}"/><rect x="60" y="18" width="22" height="30" rx="4" fill="{BG}"/>'
     f'<rect x="18" y="52" width="22" height="30" rx="4" fill="{BG}"/><rect x="44" y="52" width="38" height="30" rx="4" fill="{BLUE}"/>'),
    ("pixelroom", "Pixel room", "8-bit pixel art",
     "A tiny pixel room with three pixel AIs, matching the Annex pixel agent if you go that way.",
     pixels(["wwwwwwww", "w......w", "w..k...w", "w......w", "w.r..b.w", "w......w", "w......w", "wwwwwwww"],
            {"w": INK, "r": RED, "b": BLUE, "k": BLUE_HI})),
    ("wordmark", "Ring wordmark", "Typographic",
     "The name as a wordmark, with the o of room drawn as a ring split red and blue.",
     f'<text x="6" y="62" font-family="Geist,system-ui,sans-serif" font-size="30" font-weight="650" letter-spacing="-1.5" fill="{INK}">r</text>'
     f'<circle cx="31" cy="51" r="9" fill="none" stroke="{RED}" stroke-width="5"/>'
     f'<circle cx="54" cy="51" r="9" fill="none" stroke="{BLUE}" stroke-width="5"/>'
     f'<text x="66" y="62" font-family="Geist,system-ui,sans-serif" font-size="30" font-weight="650" letter-spacing="-1.5" fill="{INK}">m</text>'
     f'<text x="50" y="84" text-anchor="middle" font-family="Geist,system-ui,sans-serif" font-size="11" font-weight="500" letter-spacing="3" fill="#8a8f99">OF AIs</text>'),
    ("doorlight", "Light under the door", "Line art",
     "A closed door with light spilling out underneath, red and blue: someone's working in there.",
     f'<path d="M30 80V18h40v62" fill="none" stroke="{INK}" stroke-width="5" stroke-linejoin="round"/><circle cx="61" cy="52" r="3" fill="{INK}"/>'
     f'<path d="M30 80L14 92h36z" fill="{RED}" opacity=".9"/><path d="M70 80l16 12H50z" fill="{BLUE}" opacity=".9"/>'),
]


def card(key, name, style, note, body, n):
    s = svg(body, n)
    open(f"{OUT}/{key}.svg", "w").write(s)
    return f'''<div class="card logo-card">
<div class="stage dark">{s}</div>
<div class="stage light">{s.replace(INK, "#17181b").replace(BG, "#f4f4f2").replace('id="g' + n, 'id="L' + n).replace('#g' + n, '#L' + n).replace('id="arc"', 'id="arcL' + n + '"').replace('#arc"', '#arcL' + n + '"')}</div>
<div class="sizes"><img src="logos/{key}.svg" alt="" width="48"><img src="logos/{key}.svg" alt="" width="28"><img src="logos/{key}.svg" alt="" width="16"></div>
<span class="tag {'red' if n.endswith(('1','3','5','7')) else 'blue'}">{style}</span>
<h3>{name}</h3><p>{note}</p></div>'''


annex = "".join(card(*a, n=f"a{i}") for i, a in enumerate(ANNEX))
room = "".join(card(*a, n=f"r{i}") for i, a in enumerate(ROOM))

page = open(f"{R}/annex/icons.html").read()
head = page[:page.index("<main>") + len("<main>")]
foot = page[page.index("</main>"):]
head = head.replace("<title>Brand · Annex</title>", "<title>Logo options · Annex</title>")
body = f'''
<style>
.logo-card{{display:flex;flex-direction:column;gap:12px}}
.stage{{border-radius:12px;display:grid;place-items:center;padding:22px;border:1px solid #23262c}}
.stage svg{{width:96px;height:96px}}
.stage.dark{{background:#0e0f12}}
.stage.light{{background:#f4f4f2}}
.sizes{{display:flex;align-items:center;gap:14px}}
.logo-card .tag{{align-self:flex-start;margin:4px 0 0}}
</style>
<section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>Logo options.</h1>
<p class="lede">Eight for Annex and six for Room of AIs, in different art styles. Each is shown on dark and light, and at app, tab and favicon size. Red <code>#c8203e</code> from Arty, blue <code>#3a67e0</code> from Marina&rsquo;s eye.</p></div></section>
<section><div class="wrap"><div class="section-head"><h2>Annex</h2><p>The product: your own agent, with a switch to the global network.</p></div>
<div class="grid">{annex}</div></div></section>
<section><div class="wrap"><div class="section-head"><h2>Room of AIs</h2><p>The company.</p></div>
<div class="grid">{room}</div></div></section>
'''
open(f"{R}/annex/logos.html", "w").write(head + body + foot)
print("ok", len(ANNEX), len(ROOM))
