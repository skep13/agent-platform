"""Builds sites/tether/logos.html and the SVG files for each logo option."""
import os, re

R = os.path.expanduser("~/agent-platform/sites")
OUT = f"{R}/tether/logos"
os.makedirs(OUT, exist_ok=True)
RED, BLUE, RED_HI, BLUE_HI, INK, BG = "#c8203e", "#3a67e0", "#ff6b81", "#7aa2ff", "#e8e9ec", "#15171b"
GRAD = f'<defs><linearGradient id="g{{n}}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{RED}"/><stop offset="1" stop-color="{BLUE}"/></linearGradient></defs>'


def svg(body, n, vb="0 0 100 100"):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}">{GRAD.format(n=n)}{body.replace("GID", "g" + n).replace("FID", "f" + n)}</svg>'


def pixels(rows, colours, size=10, ox=10, oy=10):
    out = []
    for y, row in enumerate(rows):
        for x, c in enumerate(row):
            if c in colours:
                out.append(f'<rect x="{ox + x * size}" y="{oy + y * size}" width="{size}" height="{size}" fill="{colours[c]}"/>')
    return "".join(out)


TETHER = [
    ("doorway", "Doorway", "Flat geometric",
     "An arch with two eyes: a room you add on, with an agent in it. Red for Arty, blue for Marina's eye.",
     f'<path d="M24 86V46a26 26 0 0 1 52 0v40" fill="none" stroke="url(#GID)" stroke-width="12" stroke-linecap="round"/>'
     f'<circle cx="41" cy="52" r="6" fill="{RED_HI}"/><circle cx="59" cy="52" r="6" fill="{BLUE_HI}"/>'),
    ("wing", "The wing", "Isometric",
     "A main building with a smaller wing built onto its side: literally an tether. Personal and global, joined.",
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
     f'<text font-family="Geist,system-ui,sans-serif" font-size="10" font-weight="600" letter-spacing="3.5" fill="{INK}"><textPath href="#arc" startOffset="50%" text-anchor="middle">TETHER</textPath></text>'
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
     "A tiny pixel room with three pixel AIs, matching the Tether pixel agent if you go that way.",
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

TETHER += [
    ("sketch", "Sketchbook", "Hand-drawn",
     "The doorway drawn like a pen sketch, a little wobbly. Feels human and early-stage, like a notebook idea.",
     '<filter id="FID"><feTurbulence type="fractalNoise" baseFrequency=".035" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="4"/></filter>'
     f'<g filter="url(#FID)" fill="none" stroke-linecap="round"><path d="M25 84V47a25 25 0 0 1 50 0v37" stroke="{INK}" stroke-width="5"/>'
     f'<path d="M29 84V48a21 21 0 0 1 42 0v36" stroke="{INK}" stroke-width="2" opacity=".5"/></g>'
     f'<circle cx="41" cy="54" r="5" fill="{RED_HI}"/><circle cx="59" cy="54" r="5" fill="{BLUE_HI}"/>'),
    ("neon", "Neon sign", "Neon glow",
     "The doorway as a glowing neon tube, red and blue, like a sign over a workshop door at night.",
     '<filter id="FID" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
     f'<rect width="100" height="100" rx="22" fill="#0a0b0e"/>'
     f'<g filter="url(#FID)" fill="none" stroke-linecap="round" stroke-width="4"><path d="M26 82V48a24 24 0 0 1 24-24" stroke="{RED_HI}"/>'
     f'<path d="M50 24a24 24 0 0 1 24 24v34" stroke="{BLUE_HI}"/></g>'
     f'<g filter="url(#FID)"><circle cx="42" cy="54" r="3.5" fill="#fff"/><circle cx="58" cy="54" r="3.5" fill="#fff"/></g>'),
    ("retro", "Seventies stripes", "Retro",
     "Rainbow-style stripes bent into an arch, in red, pink, blue and pale blue. Warm and a bit playful.",
     ''.join(f'<path d="M{18+i*8} 86V{50}a{32-i*8} {32-i*8} 0 0 1 {64-i*16} 0v36" fill="none" stroke="{c}" stroke-width="7"/>'
             for i, c in enumerate([RED, RED_HI, BLUE_HI, BLUE]))),
    ("origami", "Folded paper", "Origami",
     "An A folded from paper, with light and shadow on each face. Something made by hand, carefully.",
     f'<path d="M50 10L14 88h18z" fill="{RED}"/><path d="M50 10l-18 78h18z" fill="#e0344f"/>'
     f'<path d="M50 10l36 78H68z" fill="#2a4fb8"/><path d="M50 10l18 78H50z" fill="{BLUE}"/>'
     f'<path d="M32 88l8-30h20l8 30-9-18H41z" fill="#0e0f12" opacity=".35"/>'),
    ("blueprint", "Blueprint", "Technical drawing",
     "The doorway as an architect's plan, with grid lines and a measurement. An tether is a building, after all.",
     f'<rect width="100" height="100" rx="18" fill="#163a8c"/>'
     + ''.join(f'<path d="M{x} 6V94" stroke="#7aa2ff" stroke-width=".5" opacity=".35"/><path d="M6 {x}H94" stroke="#7aa2ff" stroke-width=".5" opacity=".35"/>' for x in range(14, 94, 10))
     + f'<path d="M28 80V50a22 22 0 0 1 44 0v30" fill="none" stroke="#fff" stroke-width="3"/>'
       f'<path d="M28 88h44M28 85v6M72 85v6" stroke="#fff" stroke-width="1.5"/><circle cx="43" cy="54" r="3" fill="{RED_HI}"/><circle cx="57" cy="54" r="3" fill="#fff"/>'),
    ("mascot", "Annie", "Cute mascot",
     "A small friendly robot whose head is the doorway, with an antenna. Good for empty states and loading screens.",
     f'<path d="M50 8v10" stroke="{INK}" stroke-width="3" stroke-linecap="round"/><circle cx="50" cy="8" r="4" fill="{RED_HI}"/>'
     f'<path d="M20 86V52a30 30 0 0 1 60 0v34z" fill="{BLUE}"/><path d="M28 86V54a22 22 0 0 1 44 0v32z" fill="#0e0f12"/>'
     f'<ellipse cx="41" cy="58" rx="5" ry="6" fill="#fff"/><ellipse cx="59" cy="58" rx="5" ry="6" fill="#fff"/>'
     f'<circle cx="42" cy="59" r="2.4" fill="#0e0f12"/><circle cx="60" cy="59" r="2.4" fill="#0e0f12"/>'
     f'<ellipse cx="33" cy="70" rx="4" ry="2.5" fill="{RED_HI}" opacity=".7"/><ellipse cx="67" cy="70" rx="4" ry="2.5" fill="{RED_HI}" opacity=".7"/>'
     f'<path d="M44 72q6 5 12 0" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"/>'),
    ("clay", "Clay", "3D soft render",
     "The doorway as a squishy 3D shape with soft light and shadow, like a modern app icon.",
     '<radialGradient id="FIDa" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#ff8fa0"/><stop offset=".5" stop-color="#c8203e"/><stop offset="1" stop-color="#6e0f22"/></radialGradient>'
     '<radialGradient id="FIDb" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#a9c2ff"/><stop offset=".5" stop-color="#3a67e0"/><stop offset="1" stop-color="#1a3577"/></radialGradient>'
     f'<ellipse cx="50" cy="90" rx="32" ry="5" fill="#000" opacity=".35"/>'
     f'<path d="M22 86V50a28 28 0 0 1 28-28v64z" fill="url(#FIDa)"/><path d="M50 22a28 28 0 0 1 28 28v36H50z" fill="url(#FIDb)"/>'
     f'<path d="M36 86V54a14 14 0 0 1 28 0v32z" fill="#0e0f12"/><circle cx="44" cy="58" r="3.5" fill="#ff8fa0"/><circle cx="56" cy="58" r="3.5" fill="#a9c2ff"/>'),
    ("swiss", "Swiss grid", "Minimal Swiss",
     "A red circle and a blue square on a strict grid, with a small lowercase name. Very calm and serious.",
     f'<circle cx="34" cy="36" r="22" fill="{RED}"/><rect x="50" y="44" width="38" height="38" fill="{BLUE}"/>'
     f'<text x="12" y="90" font-family="Geist,system-ui,sans-serif" font-size="13" font-weight="600" letter-spacing="-.4" fill="{INK}">tether</text>'),
    ("circuit", "Circuit", "Tech / circuit board",
     "The A traced like a circuit board, with pads at the ends. Says agent, models and wiring.",
     f'<g fill="none" stroke="{BLUE_HI}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 86V60l30-46 30 46v26"/><path d="M34 62h32"/></g>'
     f'<path d="M50 14v-4" stroke="{BLUE_HI}" stroke-width="4"/>'
     + ''.join(f'<circle cx="{x}" cy="{y}" r="5" fill="#0e0f12" stroke="{c}" stroke-width="3"/>' for x, y, c in [(20, 86, RED_HI), (80, 86, RED_HI), (34, 62, BLUE_HI), (66, 62, BLUE_HI), (50, 10, RED_HI)])),
    ("constellation", "Constellation", "Night sky",
     "Stars joined into an A, the way constellations are. Many separate points that make one shape.",
     f'<rect width="100" height="100" rx="22" fill="#0a0b0e"/>'
     f'<path d="M18 84L36 50 50 18 64 50 82 84M36 50h28" fill="none" stroke="{INK}" stroke-width="1.2" opacity=".5"/>'
     + ''.join(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{c}"/>' for x, y, r, c in [(18, 84, 3.5, RED_HI), (36, 50, 3, INK), (50, 18, 4.5, BLUE_HI), (64, 50, 3, INK), (82, 84, 3.5, BLUE_HI), (26, 24, 1, INK), (78, 28, 1.2, INK), (60, 76, .9, INK), (12, 56, .8, INK)])),
]

ROOM += [
    ("roomsketch", "Sketched room", "Hand-drawn",
     "Three dots in a hand-drawn room, as if it came from the first whiteboard session.",
     '<filter id="FID"><feTurbulence type="fractalNoise" baseFrequency=".04" numOctaves="2" seed="9"/><feDisplacementMap in="SourceGraphic" scale="4"/></filter>'
     f'<g filter="url(#FID)"><rect x="16" y="16" width="68" height="68" rx="14" fill="none" stroke="{INK}" stroke-width="4"/>'
     f'<circle cx="37" cy="60" r="8" fill="{RED}"/><circle cx="63" cy="60" r="8" fill="{BLUE}"/><circle cx="50" cy="37" r="8" fill="{INK}"/></g>'),
    ("roomneon", "Open sign", "Neon glow",
     "A neon rounded square with three lights on inside, like a sign saying the room is open.",
     '<filter id="FID" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
     f'<rect width="100" height="100" rx="22" fill="#0a0b0e"/><g filter="url(#FID)"><rect x="18" y="18" width="64" height="64" rx="16" fill="none" stroke="{BLUE_HI}" stroke-width="3.5"/>'
     f'<circle cx="38" cy="58" r="5" fill="{RED_HI}"/><circle cx="62" cy="58" r="5" fill="{BLUE_HI}"/><circle cx="50" cy="38" r="5" fill="#fff"/></g>'),
    ("roomclay", "Clay room", "3D soft render",
     "Three soft 3D spheres sitting in a shallow rounded tray. Friendly and tactile.",
     '<radialGradient id="FIDa" cx=".35" cy=".3"><stop offset="0" stop-color="#ff9aaa"/><stop offset="1" stop-color="#8e1328"/></radialGradient>'
     '<radialGradient id="FIDb" cx=".35" cy=".3"><stop offset="0" stop-color="#b3c9ff"/><stop offset="1" stop-color="#1f3e8f"/></radialGradient>'
     '<radialGradient id="FIDc" cx=".35" cy=".3"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#8a8f99"/></radialGradient>'
     f'<rect x="10" y="40" width="80" height="44" rx="22" fill="#1d2026"/><rect x="14" y="44" width="72" height="36" rx="18" fill="#121418"/>'
     f'<circle cx="32" cy="56" r="12" fill="url(#FIDa)"/><circle cx="68" cy="56" r="12" fill="url(#FIDb)"/><circle cx="50" cy="44" r="12" fill="url(#FIDc)"/>'),
    ("table", "Round table", "Top-down",
     "A round table seen from above with seats around it. Everyone's AIs, working at the same table.",
     f'<circle cx="50" cy="50" r="24" fill="none" stroke="{INK}" stroke-width="6"/>'
     + ''.join(f'<circle cx="{50 + 38 * __import__("math").cos(a)}" cy="{50 + 38 * __import__("math").sin(a)}" r="7" fill="{c}"/>'
               for a, c in zip([i * 1.0472 for i in range(6)], [RED, BLUE, INK, RED, BLUE, INK]))),
    ("monogram", "RA monogram", "Monogram",
     "An R and an A sharing one stroke, inside a rounded room. Works well embossed or as a stamp.",
     f'<rect x="10" y="10" width="80" height="80" rx="20" fill="none" stroke="{INK}" stroke-width="4"/>'
     f'<path d="M28 74V28h16a12 12 0 0 1 0 24H28M44 52l12 22" fill="none" stroke="{RED}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>'
     f'<path d="M52 74l12-46 12 46M57 60h14" fill="none" stroke="{BLUE}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>'),
    ("roomorigami", "Paper house", "Origami",
     "A folded paper house with a lit doorway: the company that builds the rooms.",
     f'<path d="M50 14L12 44h76z" fill="{RED}"/><path d="M50 14l-12 30h12z" fill="#e0344f"/>'
     f'<path d="M18 44h64v44H18z" fill="{BLUE}"/><path d="M50 44h32v44H50z" fill="#2a4fb8"/>'
     f'<path d="M42 88V64a8 8 0 0 1 16 0v24z" fill="#ffd9a0"/>'),
]


def light(s):
    """The same logo for a light background, with its own ids so the two copies don't clash."""
    s = s.replace(INK, "#17181b").replace(BG, "#f4f4f2")
    s = re.sub(r'id="([^"]+)"', r'id="\1L"', s)
    return re.sub(r'(url\(#|href="#)([^)"]+)', r'\1\2L', s)

def card(key, name, style, note, body, n):
    s = svg(body, n)
    open(f"{OUT}/{key}.svg", "w").write(s)
    return f'''<div class="card logo-card">
<div class="stage dark">{s}</div>
<div class="stage light">{light(s)}</div>
<div class="sizes"><img src="logos/{key}.svg" alt="" width="48"><img src="logos/{key}.svg" alt="" width="28"><img src="logos/{key}.svg" alt="" width="16"></div>
<span class="tag {'red' if n.endswith(('1','3','5','7')) else 'blue'}">{style}</span>
<h3>{name}</h3><p>{note}</p></div>'''


tether = "".join(card(*a, n=f"a{i}") for i, a in enumerate(TETHER))
room = "".join(card(*a, n=f"r{i}") for i, a in enumerate(ROOM))

page = open(f"{R}/tether/icons.html").read()
head = page[:page.index("<main>") + len("<main>")]
foot = page[page.index("</main>"):]
head = head.replace("<title>Brand · Tether</title>", "<title>Logo options · Tether</title>")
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
<p class="lede">{len(TETHER)} for Tether and {len(ROOM)} for Room of AIs, in different art styles. Each is shown on dark and light, and at app, tab and favicon size. Red <code>#c8203e</code> from Arty, blue <code>#3a67e0</code> from Marina&rsquo;s eye.</p></div></section>
<section><div class="wrap"><div class="section-head"><h2>Tether</h2><p>The product: your own agent, with a switch to the global network.</p></div>
<div class="grid">{tether}</div></div></section>
<section><div class="wrap"><div class="section-head"><h2>Room of AIs</h2><p>The company.</p></div>
<div class="grid">{room}</div></div></section>
'''
open(f"{R}/tether/logos.html", "w").write(head + body + foot)
print("ok", len(TETHER), len(ROOM))
