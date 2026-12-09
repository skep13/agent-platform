"""Builds sites/tether/moods2.html: a second round of brand moods.

Run: python3 make_moods2.py
"""
import math
from make_moods import build


def mushroom(p):
    """A mushroom with a network of roots underground: what you see is small; the network is huge."""
    roots = "".join(f'<path d="M50 64C{50 + dx * .4} 74 {50 + dx} 78 {50 + dx} {y}" fill="none" stroke="{p["b"]}" stroke-width="2.5" stroke-linecap="round"/>'
                    f'<circle cx="{50 + dx}" cy="{y}" r="3.5" fill="{p["c"]}"/>' for dx, y in [(-34, 90), (-18, 92), (0, 94), (18, 92), (34, 90)])
    return (roots + f'<path d="M42 64h16V44H42z" fill="{p["ink"]}"/>'
            f'<path d="M12 46C12 22 30 10 50 10s38 12 38 36z" fill="{p["a"]}"/>'
            f'<circle cx="34" cy="30" r="5" fill="{p["bg"]}" opacity=".85"/><circle cx="58" cy="22" r="4" fill="{p["bg"]}" opacity=".85"/><circle cx="68" cy="36" r="3.5" fill="{p["bg"]}" opacity=".85"/>'
            f'<path d="M8 66h84" stroke="{p["ink"]}" stroke-width="3" stroke-linecap="round" opacity=".5"/>')


def fairy_ring(p):
    out = []
    for i in range(7):
        a = math.radians(i * 360 / 7 - 90)
        x, y = 50 + 32 * math.cos(a), 52 + 26 * math.sin(a)
        out.append(f'<path d="M{x - 2.5:.1f} {y + 9:.1f}h5v-6h-5z" fill="{p["ink"]}"/><path d="M{x - 8:.1f} {y + 3:.1f}a8 7 0 0 1 16 0z" fill="{p["a"] if i % 2 else p["c"]}"/>')
    return f'<ellipse cx="50" cy="56" rx="34" ry="28" fill="none" stroke="{p["b"]}" stroke-width="2" stroke-dasharray="2 4"/>' + "".join(out)


def acorn(p):
    """An acorn: something small that becomes an oak."""
    return (f'<path d="M50 6v12" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>'
            f'<path d="M24 40c0-14 12-22 26-22s26 8 26 22z" fill="{p["b"]}"/>'
            + "".join(f'<path d="M{x} 24l6 6m6-6l-6 6" stroke="{p["bg"]}" stroke-width="1.5" opacity=".5"/>' for x in (30, 42, 54, 64))
            + f'<path d="M28 40h44c0 26-10 46-22 50-12-4-22-24-22-50z" fill="{p["a"]}"/>'
            f'<path d="M38 48c0 14 4 26 10 32" fill="none" stroke="{p["bg"]}" stroke-width="3" stroke-linecap="round" opacity=".45"/>')


def oak(p):
    return (f'<path d="M46 90V62l-10-8m14 6l10-10m-10 4V90" stroke="{p["ink"]}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
            f'<circle cx="32" cy="40" r="18" fill="{p["b"]}"/><circle cx="68" cy="40" r="18" fill="{p["b"]}"/><circle cx="50" cy="28" r="22" fill="{p["a"]}"/>'
            f'<path d="M18 90h64" stroke="{p["c"]}" stroke-width="5" stroke-linecap="round"/>')


def bonsai(p):
    """A bonsai: shaped with care, kept at home, lives for years."""
    return (f'<path d="M48 76c-2-12 6-18 2-28-3-8-12-8-14-16M50 54c6-6 14-6 18-14" fill="none" stroke="{p["ink"]}" stroke-width="5" stroke-linecap="round"/>'
            f'<ellipse cx="30" cy="28" rx="18" ry="9" fill="{p["a"]}"/><ellipse cx="70" cy="36" rx="16" ry="8" fill="{p["a"]}"/><ellipse cx="50" cy="18" rx="12" ry="6" fill="{p["a"]}"/>'
            f'<path d="M22 78h56l-6 12H28z" fill="{p["b"]}"/><rect x="80" y="8" width="12" height="12" rx="2" fill="{p["c"]}"/>')


def stones(p):
    return (f'<ellipse cx="50" cy="78" rx="32" ry="11" fill="{p["ink"]}"/><ellipse cx="50" cy="56" rx="22" ry="9" fill="{p["b"]}"/>'
            f'<ellipse cx="50" cy="38" rx="13" ry="7" fill="{p["a"]}"/><circle cx="80" cy="18" r="7" fill="{p["c"]}"/>')


def plane(p):
    """A paper plane: hand it the job and it flies off and does it."""
    return (f'<path d="M8 50L92 14 62 88 48 60z" fill="{p["a"]}"/><path d="M48 60L92 14 40 54z" fill="{p["b"]}"/>'
            f'<path d="M48 60l-4 20 14-14z" fill="{p["ink"]}" opacity=".55"/>'
            f'<path d="M6 76c10-2 18 2 26-6" fill="none" stroke="{p["c"]}" stroke-width="3" stroke-linecap="round" stroke-dasharray="1 6"/>')


def flock(p):
    def small(x, y, s, c):
        return f'<path d="M{x} {y}l{30 * s} {-13 * s} {-11 * s} {27 * s} {-5 * s} {-10 * s}z" fill="{c}"/>'
    return small(10, 70, 1, p["a"]) + small(40, 46, 1.1, p["b"]) + small(58, 82, .8, p["c"]) + small(70, 30, .7, p["a"])


def owl(p):
    """An owl: wise, and awake all night while you sleep."""
    return (f'<path d="M20 30l10 10M80 30L70 40" stroke="{p["a"]}" stroke-width="6" stroke-linecap="round"/>'
            f'<path d="M20 34c0-8 14-14 30-14s30 6 30 14v30c0 16-14 26-30 26S20 80 20 64z" fill="{p["a"]}"/>'
            f'<circle cx="37" cy="46" r="13" fill="{p["bg"]}"/><circle cx="63" cy="46" r="13" fill="{p["bg"]}"/>'
            f'<circle cx="37" cy="46" r="7" fill="{p["c"]}"/><circle cx="63" cy="46" r="7" fill="{p["c"]}"/>'
            f'<circle cx="37" cy="46" r="3" fill="{p["ink"]}"/><circle cx="63" cy="46" r="3" fill="{p["ink"]}"/>'
            f'<path d="M46 58l4 6 4-6z" fill="{p["b"]}"/><path d="M34 74q16 8 32 0" fill="none" stroke="{p["bg"]}" stroke-width="2.5" opacity=".4"/>')


def parliament(p):
    """Three owls on a branch, reusing the Tether owl."""
    o = owl(p)
    return (f'<path d="M4 80h92" stroke="{p["b"]}" stroke-width="4" stroke-linecap="round"/>'
            f'<g transform="translate(2 40) scale(.38)">{o}</g><g transform="translate(28 22) scale(.56)">{o}</g><g transform="translate(64 40) scale(.38)">{o}</g>')


def lantern(p):
    """A lantern: a warm light left on while it works."""
    return (f'<path d="M40 14h20M50 6v8" stroke="{p["ink"]}" stroke-width="4" stroke-linecap="round"/>'
            f'<path d="M34 22h32l4 8H30z" fill="{p["ink"]}"/>'
            f'<path d="M30 30h40v46H30z" fill="{p["b"]}"/><path d="M36 36h28v34H36z" fill="{p["c"]}"/>'
            f'<path d="M50 44c5 6 6 10 6 14a6 6 0 0 1-12 0c0-4 1-8 6-14z" fill="{p["a"]}"/>'
            f'<path d="M30 76h40l-4 10H34z" fill="{p["ink"]}"/>')


def lantern_string(p):
    out = [f'<path d="M6 22q44 20 88 0" fill="none" stroke="{p["ink"]}" stroke-width="2"/>']
    for x, y in [(22, 30), (50, 34), (78, 30)]:
        out.append(f'<path d="M{x} {y}v6" stroke="{p["ink"]}" stroke-width="2"/><rect x="{x - 10}" y="{y + 6}" width="20" height="30" rx="8" fill="{p["b"]}"/>'
                   f'<rect x="{x - 6}" y="{y + 11}" width="12" height="20" rx="5" fill="{p["c"]}"/>')
    return "".join(out)


def bee(p):
    """A bee: small, busy, always out doing the work."""
    return (f'<ellipse cx="34" cy="34" rx="16" ry="11" fill="{p["c"]}" opacity=".9" transform="rotate(-25 34 34)"/>'
            f'<ellipse cx="62" cy="30" rx="16" ry="11" fill="{p["c"]}" opacity=".9" transform="rotate(25 62 30)"/>'
            f'<ellipse cx="50" cy="58" rx="22" ry="26" fill="{p["a"]}"/>'
            f'<path d="M30 50h40M28 62h44M32 74h36" stroke="{p["ink"]}" stroke-width="7"/>'
            f'<circle cx="50" cy="30" r="10" fill="{p["ink"]}"/><path d="M45 22l-6-10M55 22l6-10" stroke="{p["ink"]}" stroke-width="3" stroke-linecap="round"/>'
            f'<path d="M50 84v8" stroke="{p["ink"]}" stroke-width="3" stroke-linecap="round"/>')


def flower(p):
    petals = "".join(f'<ellipse cx="50" cy="26" rx="10" ry="16" fill="{p["c"] if i % 2 else p["a"]}" transform="rotate({i * 60} 50 46)"/>' for i in range(6))
    return petals + f'<circle cx="50" cy="46" r="10" fill="{p["ink"]}"/><path d="M50 62v30" stroke="{p["b"]}" stroke-width="5" stroke-linecap="round"/>'


def leaf_circuit(p):
    """A leaf whose veins are circuit traces: natural and technical at once."""
    return (f'<path d="M50 92C18 70 14 36 50 8c36 28 32 62 0 84z" fill="{p["a"]}"/>'
            f'<g fill="none" stroke="{p["ink"]}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">'
            f'<path d="M50 88V24"/><path d="M50 70L34 56v-8M50 56l14-12v-8M50 42L38 32"/></g>'
            f'<circle cx="34" cy="46" r="4" fill="{p["c"]}"/><circle cx="64" cy="34" r="4" fill="{p["c"]}"/><circle cx="38" cy="30" r="4" fill="{p["c"]}"/><circle cx="50" cy="22" r="4" fill="{p["c"]}"/>')


def wreath(p):
    out = []
    for i in range(3):
        out.append(f'<path d="M50 50C34 44 28 28 34 12c14 6 20 22 16 38z" fill="{[p["a"], p["b"], p["c"]][i]}" transform="rotate({i * 120} 50 50)"/>')
    return "".join(out) + f'<circle cx="50" cy="50" r="5" fill="{p["ink"]}"/>'


MOODS2 = [
    {"key": "mycelium", "mood": "Earthy", "idea": "The mushroom", "tether": mushroom, "room": fairy_ring,
     "why": "A mushroom is the small part you see; underneath, its roots link a whole forest. Your agent above ground, the global network below.",
     "font": "Fraunces", "weight": 600, "body": "Work Sans", "tagline": "Small on top. Connected underneath.",
     "pal": {"name": "Terracotta & loam", "bg": "#f3ebe0", "ink": "#3b2a20", "a": "#c4553a", "b": "#8a6a4f", "c": "#e2a03f"}},
    {"key": "acorn", "mood": "Warm heritage", "idea": "The acorn", "tether": acorn, "room": oak,
     "why": "From an acorn grows an oak. Starts small on one machine and grows into something that lasts.",
     "font": "Young Serif", "weight": 400, "body": "Karla", "tagline": "Small start. Big tree.",
     "pal": {"name": "Olive & amber", "bg": "#f1eddc", "ink": "#3a3a22", "a": "#b37a2e", "b": "#5f6b32", "c": "#d9b45a"}},
    {"key": "bonsai", "mood": "Zen", "idea": "The bonsai", "tether": bonsai, "room": stones,
     "why": "A bonsai is shaped patiently and kept at home for years. Calm, careful and personal, with a red seal like an ink stamp.",
     "font": "Shippori Mincho", "weight": 600, "body": "Zen Kaku Gothic New", "tagline": "Tended at home.",
     "pal": {"name": "Rice paper & ink", "bg": "#f5f1e8", "ink": "#1d1d1b", "a": "#6f8f5e", "b": "#3c3a36", "c": "#c8382a"}},
    {"key": "plane", "mood": "Light & quick", "idea": "The paper plane", "tether": plane, "room": flock,
     "why": "Fold it, throw it, off it goes. You hand Tether a job and it flies off and gets it done.",
     "font": "Outfit", "weight": 600, "body": "Outfit", "tagline": "Hand it off. Watch it fly.",
     "pal": {"name": "Sky & navy", "bg": "#eaf3fb", "ink": "#14294a", "a": "#2f7de1", "b": "#9cc6f2", "c": "#f07a52"}},
    {"key": "owl", "mood": "Night shift", "idea": "The owl", "tether": owl, "room": parliament,
     "why": "Owls are wise and awake all night. Tether keeps working while you sleep. A group of owls is a parliament.",
     "font": "Bricolage Grotesque", "weight": 700, "body": "Bricolage Grotesque", "tagline": "Works the night shift.",
     "pal": {"name": "Midnight & amber", "bg": "#101423", "ink": "#121625", "a": "#4a5a8c", "b": "#e8a33d", "c": "#f6c35b"}},
    {"key": "lantern", "mood": "Cosy", "idea": "The lantern", "tether": lantern, "room": lantern_string,
     "why": "A lantern left on in the window: warm, homely, and a sign that someone is still working.",
     "font": "Gloock", "weight": 400, "body": "Manrope", "tagline": "The light stays on.",
     "pal": {"name": "Deep teal & candle", "bg": "#0f2a2c", "ink": "#e9e2cf", "a": "#ff8a3d", "b": "#1f5a5c", "c": "#ffd27a"}},
    {"key": "bee", "mood": "Busy", "idea": "The bee", "tether": bee, "room": flower,
     "why": "A bee is small, busy and always out doing useful work, then comes home. The company is the flower it works on.",
     "font": "Gabarito", "weight": 700, "body": "Gabarito", "tagline": "Busy so you don't have to be.",
     "pal": {"name": "Honey & black", "bg": "#fff7e0", "ink": "#1b1a17", "a": "#f5b700", "b": "#3f7d3a", "c": "#ffe8a3"}},
    {"key": "leaf", "mood": "Grown tech", "idea": "The circuit leaf", "tether": leaf_circuit, "room": wreath,
     "why": "A leaf whose veins are circuit traces. Close to the sprout you liked, with a technical edge.",
     "font": "Plus Jakarta Sans", "weight": 700, "body": "IBM Plex Mono", "tagline": "Grown, not just built.",
     "pal": {"name": "Mint & charcoal", "bg": "#14181a", "ink": "#14181a", "a": "#6fdc9c", "b": "#2f7a58", "c": "#e8f7ee"}},
]

if __name__ == "__main__":
    build(MOODS2, "moods2.html", "Brand moods, round two",
          "Eight more directions, each with its own idea, colours and fonts. A few grow out of the sprout you liked (the mushroom, acorn, bonsai and circuit leaf); the rest go somewhere new.",
          'Favourite so far: <a href="sprout.html">the sprout</a>. Round one: <a href="moods.html">brand moods</a>.',
          folder="moods2")
