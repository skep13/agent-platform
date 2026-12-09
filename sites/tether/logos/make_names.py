"""Builds sites/tether/names.html: new name ideas for the personal agent, each with a logo,
colours and a font that go with it. Run: python3 make_names.py
"""
import os
import make_sprout as ms

HERE, SITE = ms.HERE, ms.SITE
RB = {"name": "Arty red & Marina blue", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#c8203e", "b": "#3a67e0", "c": "#ffd27a"}
MONO = {"name": "Mono", "bg": "#f4f4f2", "ink": "#151515", "a": "#151515", "b": "#151515", "c": "#f4f4f2"}


def sprig(p):
    return ms.v_balanced({**p, "a": p["a"], "b": p["b"]})


def wren(p):
    """A small round bird with its tail cocked up."""
    return (f'<path d="M66 48L90 20l-2 34z" fill="{p["b"]}"/>'
            f'<ellipse cx="46" cy="56" rx="30" ry="24" fill="{p["a"]}"/>'
            f'<path d="M44 48c10-4 22 0 28 10-10 4-22 2-28-10z" fill="{p["b"]}" opacity=".85"/>'
            f'<circle cx="30" cy="46" r="4" fill="{p["ink"]}"/><path d="M16 50l-10 4 11 2z" fill="{p["c"]}"/>'
            f'<path d="M40 80v10M52 80v10" stroke="{p["ink"]}" stroke-width="4" stroke-linecap="round"/>')


def hearth(p):
    """A flame on a hearthstone: home, warm, always going."""
    return (f'<path d="M50 10c4 14 22 22 22 42a22 22 0 0 1-44 0c0-12 8-16 10-26 6 6 6 12 6 12s4-12 6-28z" fill="{p["a"]}"/>'
            f'<path d="M50 44c3 6 10 10 10 18a10 10 0 0 1-20 0c0-6 6-10 10-18z" fill="{p["c"]}"/>'
            f'<path d="M14 84h72" stroke="{p["b"]}" stroke-width="8" stroke-linecap="round"/><path d="M24 94h52" stroke="{p["b"]}" stroke-width="5" stroke-linecap="round" opacity=".6"/>')


def tendril(p):
    """A curling vine that reaches out and holds on."""
    return (f'<path d="M20 90C20 60 40 50 56 50c14 0 20-10 20-20 0-12-10-18-18-18-10 0-14 8-14 14 0 6 4 10 9 10" fill="none" stroke="{p["a"]}" stroke-width="7" stroke-linecap="round"/>'
            f'<path d="M30 66c-12-2-20-12-20-24 12 0 22 8 20 24z" fill="{p["b"]}"/>'
            f'<circle cx="53" cy="36" r="5" fill="{p["c"]}"/>')


def kin(p):
    """Two circles overlapping: you and your agent, one family."""
    return (f'<circle cx="38" cy="50" r="28" fill="{p["a"]}"/><circle cx="66" cy="50" r="20" fill="{p["b"]}" style="mix-blend-mode:normal"/>'
            f'<path d="M48 26a28 28 0 0 1 0 48a20 20 0 0 0 0-48z" fill="{p["c"]}" opacity=".9"/>')


def errand(p):
    """A path that goes out and comes back with something: an errand."""
    return (f'<path d="M22 72C22 40 46 18 70 22c18 3 20 26 4 34-14 7-34 2-44 16" fill="none" stroke="{p["a"]}" stroke-width="8" stroke-linecap="round"/>'
            f'<circle cx="22" cy="78" r="9" fill="{p["b"]}"/><rect x="62" y="40" width="16" height="14" rx="3" fill="{p["c"]}"/>')


def burrow(p):
    """A cosy burrow: a round home dug into your own ground."""
    return (f'<path d="M4 76C16 40 84 40 96 76z" fill="{p["b"]}"/>'
            f'<path d="M34 76a16 16 0 0 1 32 0z" fill="{p["ink"]}"/>'
            f'<ellipse cx="42" cy="40" rx="5" ry="14" fill="{p["a"]}" transform="rotate(-12 42 40)"/>'
            f'<ellipse cx="58" cy="40" rx="5" ry="14" fill="{p["a"]}" transform="rotate(12 58 40)"/>'
            f'<path d="M4 76h92" stroke="{p["c"]}" stroke-width="5" stroke-linecap="round"/>')


def familiar(p):
    """A cat face: a familiar is a helper that belongs to you alone."""
    return (f'<path d="M16 32l12-20 16 14h12l16-14 12 20v26c0 20-16 32-34 32S16 78 16 58z" fill="{p["a"]}"/>'
            f'<path d="M30 52c4-6 12-6 14 0-4 4-10 4-14 0zM56 52c2-6 10-6 14 0-4 4-10 4-14 0z" fill="{p["c"]}"/>'
            f'<path d="M46 64h8l-4 5z" fill="{p["b"]}"/>')


NAMES = [
    ("sprig", "Sprig", sprig, "A small shoot of a plant. Goes with the sprout you liked, and it's short enough to type: sprig start.",
     "Instrument Serif", 400, "Grows on your own ground.", {"name": "Sage", "bg": "#eef1e8", "ink": "#22352a", "a": "#7fa37a", "b": "#2f5d43", "c": "#c9b98d"}),
    ("wren", "Wren", wren, "A tiny, busy bird that's always about. Easy to say, friendly, and a mark that works tiny.",
     "Fraunces", 600, "Small, quick and always about.", {"name": "Rust & slate", "bg": "#f5ede4", "ink": "#2b2a33", "a": "#b5643a", "b": "#5a4636", "c": "#e3a23b"}),
    ("hearth", "Hearth", hearth, "The fire at the heart of a home. Warm, homely and always going, like an agent that never switches off.",
     "Gloock", 400, "Keeps going while you're away.", {"name": "Ember", "bg": "#1b1412", "ink": "#f3e6d8", "a": "#e8572b", "b": "#6b3a2a", "c": "#ffc65c"}),
    ("tendril", "Tendril", tendril, "The curl a plant sends out to grab hold of things. It reaches out, does things, and links into the network.",
     "Young Serif", 400, "Reaches out. Gets hold of it.", {"name": "Fern", "bg": "#eaf2ea", "ink": "#1f3a2b", "a": "#3c8a5a", "b": "#8cc49a", "c": "#e2b84a"}),
    ("kin", "Kin", kin, "Family. Yours, and part of a wider family of AIs on the network. Three letters, very ownable as a command.",
     "Space Grotesk", 700, "Yours, and part of the family.", {"name": "Plum & peach", "bg": "#1a1420", "ink": "#f1e8f2", "a": "#8a4fd6", "b": "#ff8a65", "c": "#ffd1c0"}),
    ("errand", "Errand", errand, "Says exactly what it does: you send it off, it comes back with the thing done.",
     "Bricolage Grotesque", 700, "Off it goes. Back it comes.", {"name": "Sky & orange", "bg": "#eef4fb", "ink": "#14294a", "a": "#2f7de1", "b": "#14294a", "c": "#f07a52"}),
    ("burrow", "Burrow", burrow, "A snug home dug into your own ground. Fits self-hosted: it lives at your place, out of sight.",
     "DM Serif Display", 400, "Snug at your place.", {"name": "Earth & moss", "bg": "#f3ecdf", "ink": "#2c2219", "a": "#a07a54", "b": "#6b8a4a", "c": "#d9b45a"}),
    ("familiar", "Familiar", familiar, "In stories, a helper that belongs to one person alone. Personal, a little magic, and memorable.",
     "Cormorant Garamond", 700, "Yours alone.", {"name": "Midnight & gold", "bg": "#0f1020", "ink": "#ece6d6", "a": "#3b3f7a", "b": "#e0b55a", "c": "#ffd97a"}),
]

def build(NAMES, out, title, lede, links=""):
    os.makedirs(f"{HERE}/names", exist_ok=True)
    fonts = "&".join("family=" + f.replace(" ", "+") + (":wght@400;600;700" if f not in ("Instrument Serif", "Gloock", "Young Serif", "DM Serif Display") else "")
                     for f in sorted({n[4] for n in NAMES}))
    cards = []
    for key, name, fn, why, font, weight, tag, pal in NAMES:
        open(f"{HERE}/names/{key}.svg", "w").write(ms.svg(fn(pal), pal["bg"]))
        themes = "".join(f'<figure class="theme"><div style="background:{p["bg"]}">{ms.svg(fn(p))}</div><figcaption>{p["name"]}</figcaption></figure>' for p in (pal, RB, MONO))
        sizes = "".join(f'<img src="logos/names/{key}.svg" width="{w}" alt="">' for w in (40, 24, 16))
        cards.append(f'''<article class="name">
      <div class="hero-tile" style="background:{pal['bg']};color:{pal['ink']}">
        <div class="lockup">{ms.svg(fn(pal), size=84)}<span style="font-family:'{font}';font-weight:{weight}">{name}</span></div>
        <p style="margin:0;opacity:.8">{tag}</p>
        <code style="background:rgba(0,0,0,.08);color:inherit">$ {key} start</code>
      </div>
      <div class="info"><h3>{name}</h3><p>{why}</p><p class="meta">Font: {font} · Colours: {pal['name']}</p>
        <div class="themes">{themes}</div><div class="sizes">{sizes}</div></div>
    </article>''')

    page = open(f"{SITE}/icons.html").read()
    head = page[:page.index("<main>") + len("<main>")].replace("<title>Brand · Tether</title>", f"<title>{title} · Tether</title>")
    head = head.replace('<link rel="stylesheet" href="site.css">', f'<link rel="stylesheet" href="site.css"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?{fonts}&display=swap">')
    foot = page[page.index("</main>"):]
    body = f'''
    <style>
    .name{{display:grid;grid-template-columns:380px 1fr;gap:26px;padding:24px;margin-bottom:18px;border-radius:18px;background:linear-gradient(180deg,#17191e,#141619);border:1px solid #23262c}}
    @media (max-width:900px){{.name{{grid-template-columns:1fr}}}}
    .hero-tile{{border-radius:14px;padding:28px 24px;display:flex;flex-direction:column;gap:14px;justify-content:center;min-height:240px}}
    .lockup{{display:flex;align-items:center;gap:16px}}.lockup span{{font-size:52px;line-height:1;letter-spacing:-.01em}}
    .hero-tile code{{align-self:flex-start;font-size:13px;padding:4px 8px;border-radius:6px;border:0}}
    .info h3{{font-size:24px;margin:4px 0 6px}}.info p{{color:#a8adb6;margin:0 0 10px}}.info .meta{{font-size:13px}}
    .themes{{display:flex;gap:12px;flex-wrap:wrap;margin:6px 0 12px}}.theme{{margin:0;width:100px}}
    .theme div{{border-radius:14px;padding:12px;border:1px solid #2a2d34}}.theme svg{{display:block;width:100%;height:auto}}
    .theme figcaption{{font-size:11.5px;color:#8a8f99;margin-top:6px}}.sizes{{display:flex;gap:12px;align-items:center}}
    </style>
    <section class="hero" style="border:0;padding-bottom:30px"><div class="wrap"><span class="eyebrow">Brand</span><h1>{title}.</h1>
    <p class="lede">{lede}</p><p class="muted">{links}</p></div></section>
    <section><div class="wrap">{"".join(cards)}</div></section>
    '''
    open(f"{SITE}/{out}", "w").write(head + body + foot)
    print("ok", len(NAMES))


if __name__ == "__main__":
    build(NAMES, "names.html", "Name ideas", "Eight new names for your personal agent, each with a logo, colours and a font that go with it. None has been checked for trademarks or domains yet.",
          'More: <a href="names2.html">name ideas, round two</a>.')
