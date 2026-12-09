"""Builds sites/tether/names2.html: a second round of name ideas. Run: python3 make_names2.py"""
import math
from make_names import build


def otto(p):
    """Two round eyes: a friendly helper who's on it. Otto, as in auto."""
    return (f'<rect x="8" y="22" width="84" height="56" rx="28" fill="{p["a"]}"/>'
            f'<circle cx="34" cy="50" r="15" fill="{p["bg"]}"/><circle cx="66" cy="50" r="15" fill="{p["bg"]}"/>'
            f'<circle cx="38" cy="47" r="7" fill="{p["b"]}"/><circle cx="70" cy="47" r="7" fill="{p["b"]}"/>')


def lumen(p):
    """A point of light with soft rays."""
    rays = "".join(f'<path d="M{50 + 26 * math.cos(math.radians(a)):.1f} {50 + 26 * math.sin(math.radians(a)):.1f}L{50 + 40 * math.cos(math.radians(a)):.1f} {50 + 40 * math.sin(math.radians(a)):.1f}" stroke="{p["b"]}" stroke-width="6" stroke-linecap="round"/>' for a in range(0, 360, 45))
    return rays + f'<circle cx="50" cy="50" r="18" fill="{p["a"]}"/><circle cx="50" cy="50" r="8" fill="{p["c"]}"/>'


def ferry(p):
    """A little boat that carries things across for you."""
    return (f'<path d="M48 16v40M48 18l24 32H48z" fill="{p["c"]}" stroke="{p["ink"]}" stroke-width="3" stroke-linejoin="round"/>'
            f'<path d="M14 60h72l-10 18H24z" fill="{p["a"]}"/>'
            f'<path d="M6 86q8-6 16 0t16 0 16 0 16 0 16 0 8 0" fill="none" stroke="{p["b"]}" stroke-width="5" stroke-linecap="round"/>')


def moth(p):
    """A moth: works at night, drawn to the light."""
    return (f'<path d="M48 40C34 14 8 18 10 40c2 16 22 18 38 10z" fill="{p["a"]}"/><path d="M52 40C66 14 92 18 90 40c-2 16-22 18-38 10z" fill="{p["a"]}"/>'
            f'<path d="M48 52C34 58 22 76 32 84c8 6 16-10 16-28zM52 52c14 6 26 24 16 32-8 6-16-10-16-28z" fill="{p["b"]}"/>'
            f'<circle cx="28" cy="36" r="6" fill="{p["c"]}"/><circle cx="72" cy="36" r="6" fill="{p["c"]}"/>'
            f'<rect x="46" y="30" width="8" height="46" rx="4" fill="{p["ink"]}"/><path d="M48 30l-8-14M52 30l8-14" stroke="{p["ink"]}" stroke-width="3" stroke-linecap="round"/>')


def nest(p):
    """A nest with one egg: home, and something kept safe."""
    return (f'<ellipse cx="50" cy="44" rx="14" ry="18" fill="{p["c"]}"/>'
            f'<path d="M10 54h80c-4 22-22 32-40 32S14 76 10 54z" fill="{p["a"]}"/>'
            f'<path d="M16 62c20 6 48 6 68 0M22 72c18 5 38 5 56 0" fill="none" stroke="{p["b"]}" stroke-width="3" stroke-linecap="round"/>')


def tally(p):
    """Tally marks: it keeps count and gets through the list."""
    return ("".join(f'<path d="M{x} 20v60" stroke="{p["ink"]}" stroke-width="8" stroke-linecap="round"/>' for x in (22, 38, 54, 70))
            + f'<path d="M12 70L82 30" stroke="{p["a"]}" stroke-width="9" stroke-linecap="round"/>')


def beacon(p):
    """A beacon on a hill: always lit, and others can find it on the network."""
    return (f'<path d="M4 90c20-26 72-26 92 0z" fill="{p["b"]}"/>'
            f'<path d="M42 66h16l-3-26H45z" fill="{p["ink"]}"/>'
            f'<path d="M50 14c6 8 12 12 12 20a12 12 0 0 1-24 0c0-8 6-12 12-20z" fill="{p["a"]}"/>'
            f'<path d="M22 28l-10-6M78 28l10-6M18 44H6M82 44h12" stroke="{p["c"]}" stroke-width="4" stroke-linecap="round"/>')


def atlas(p):
    """A globe: it carries the load, and the network spans the world."""
    return (f'<circle cx="50" cy="50" r="38" fill="{p["a"]}"/>'
            f'<g fill="none" stroke="{p["bg"]}" stroke-width="3" opacity=".7"><ellipse cx="50" cy="50" rx="16" ry="38"/><path d="M12 50h76M18 30h64M18 70h64"/></g>'
            f'<circle cx="78" cy="22" r="9" fill="{p["c"]}"/>')


NAMES2 = [
    ("otto", "Otto", otto, "Sounds like auto: a friendly helper who's on it. A name that feels like a person without being one.",
     "Fredoka", 600, "On it.", {"name": "Tangerine & ink", "bg": "#fff3e6", "ink": "#1f2433", "a": "#ff7a3d", "b": "#1f2433", "c": "#ffd166"}),
    ("lumen", "Lumen", lumen, "A unit of light. Clear and bright: it lights up what you're working on.",
     "Sora", 600, "Bright on your own machine.", {"name": "Gold on navy", "bg": "#0d1426", "ink": "#eef1fb", "a": "#ffb703", "b": "#4c6ef5", "c": "#fff3c4"}),
    ("ferry", "Ferry", ferry, "Carries things across for you, back and forth, all day. Calm and dependable.",
     "DM Serif Display", 400, "Carries it across.", {"name": "Harbour", "bg": "#eaf2f6", "ink": "#1c2d3a", "a": "#c8203e", "b": "#3a67e0", "c": "#f4f1e8"}),
    ("moth", "Moth", moth, "Works at night and is drawn to the light. Soft, unusual and memorable.",
     "Cormorant Garamond", 700, "Works while the light's on.", {"name": "Dusk", "bg": "#16131f", "ink": "#2a2433", "a": "#b9a8d9", "b": "#7b6aa8", "c": "#ffd27a"}),
    ("nest", "Nest", nest, "Home, and something kept safe in it. Fits a private agent that lives at your place.",
     "Young Serif", 400, "Safe at home.", {"name": "Straw & sky", "bg": "#f3eee2", "ink": "#3a2f22", "a": "#b98a4e", "b": "#7a5a34", "c": "#9cc6f2"}),
    ("tally", "Tally", tally, "Keeps count and gets through the list. Short, practical and a bit playful.",
     "Archivo Black", 400, "Gets through the list.", {"name": "Chalk & red", "bg": "#f4f4f0", "ink": "#151515", "a": "#e63946", "b": "#151515", "c": "#151515"}),
    ("beacon", "Beacon", beacon, "A fire lit on a hill: always on, and the others on the network can find it.",
     "Bricolage Grotesque", 700, "Always lit.", {"name": "Hill at night", "bg": "#101a1c", "ink": "#e9e2cf", "a": "#ff8a3d", "b": "#1f5a5c", "c": "#ffd27a"}),
    ("atlas", "Atlas", atlas, "Carries the load, and the global network spans the world. Big and confident.",
     "Space Grotesk", 700, "Carries the load.", {"name": "Ocean", "bg": "#0b1220", "ink": "#e8edf7", "a": "#2f6fe0", "b": "#0b1220", "c": "#ff6b81"}),
]

if __name__ == "__main__":
    build(NAMES2, "names2.html", "Name ideas, round two",
          "Eight more names, each with a logo, colours and a font. None has been checked for trademarks or domains yet.",
          'Round one: <a href="names.html">name ideas</a>.')
