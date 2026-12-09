"""Builds sites/tether/finalists.html: the names that feel right, shown in context side by side.
Run: python3 make_finalists.py
"""
import math
from make_names import build


def totality(p):
    """Total eclipse: a black disc with the corona flaring round it."""
    rays = "".join(
        f'<path d="M{50 + 30 * math.cos(math.radians(a)):.1f} {50 + 30 * math.sin(math.radians(a)):.1f}L{50 + (40 if i % 2 else 36) * math.cos(math.radians(a)):.1f} {50 + (40 if i % 2 else 36) * math.sin(math.radians(a)):.1f}" stroke="{p["c"]}" stroke-width="3" stroke-linecap="round"/>'
        for i, a in enumerate(range(0, 360, 20)))
    return rays + f'<circle cx="50" cy="50" r="29" fill="{p["a"]}"/><circle cx="50" cy="50" r="25" fill="{p["bg"]}"/>'


def penumbra(p):
    """Soft layered shadows: a disc with two fainter rings behind it."""
    return (f'<circle cx="58" cy="50" r="36" fill="{p["b"]}" opacity=".25"/><circle cx="54" cy="50" r="30" fill="{p["b"]}" opacity=".45"/>'
            f'<circle cx="46" cy="50" r="24" fill="{p["a"]}"/>')


def analemma(p):
    """The figure-eight the sun traces over a year, with the sun on it."""
    pts = " ".join(f"{50 + 18 * math.sin(2 * t):.1f},{50 - 38 * math.sin(t):.1f}" for t in [i / 40 * 2 * math.pi for i in range(41)])
    return (f'<polyline points="{pts}" fill="none" stroke="{p["a"]}" stroke-width="5" stroke-linejoin="round"/>'
            f'<circle cx="{50 + 18 * math.sin(2 * 0.7):.1f}" cy="{50 - 38 * math.sin(0.7):.1f}" r="8" fill="{p["c"]}"/>')


def inertialess(p):
    """A body moving with no drag: a sharp chevron with speed lines peeling off."""
    return (f'<path d="M30 20l34 30-34 30h18l34-30-34-30z" fill="{p["a"]}"/>'
            f'<path d="M8 38h20M4 50h28M8 62h20" stroke="{p["b"]}" stroke-width="5" stroke-linecap="round"/>')


def juniper(p):
    """Juniper, made serious: three sharp needles fanned like an arrowhead, one colour."""
    return "".join(f'<path d="M50 88L{50 + dx} 14" stroke="{p["a"]}" stroke-width="9" stroke-linecap="round" transform="rotate({r} 50 88)"/>'
                   for dx, r in ((0, 0), (0, -22), (0, 22))) + f'<circle cx="50" cy="88" r="6" fill="{p["c"]}"/>'


FINALISTS = [
    ("totality", "Totality", totality, "The moment the sun is fully covered in an eclipse. Grand and calm, with the feel of Eclipse you liked.",
     "Space Grotesk", 600, "Your whole setup, in one place.", {"name": "Corona", "bg": "#07080c", "ink": "#ecedf2", "a": "#ecedf2", "b": "#3a67e0", "c": "#ffcf7a"}),
    ("penumbra", "Penumbra", penumbra, "The soft outer shadow of an eclipse. Moody and a little sci-fi.",
     "Sora", 600, "Works quietly in the background.", {"name": "Dusk violet", "bg": "#0f0d1a", "ink": "#ece8ff", "a": "#8b7bf2", "b": "#8b7bf2", "c": "#f0abfc"}),
    ("analemma", "Analemma", analemma, "The figure-eight the sun draws in the sky over a year. Rare and unmistakable.",
     "Fraunces", 600, "Keeps to its course.", {"name": "Brass & ink", "bg": "#f3efe6", "ink": "#1b1c20", "a": "#1b1c20", "b": "#1b1c20", "c": "#d9822b"}),
    ("inertialess", "Inertialess", inertialess, "Your own find: moves instantly, with nothing holding it back. The most Antigravity of the set.",
     "Space Grotesk", 700, "Nothing holding it back.", {"name": "Red & blue", "bg": "#0e0f12", "ink": "#e8e9ec", "a": "#c8203e", "b": "#3a67e0", "c": "#7aa2ff"}),
    ("juniper", "Juniper", juniper, "The one you ticked. Drawn as a sharp, one-colour mark so it reads as serious, not cute.",
     "Instrument Serif", 400, "Evergreen.", {"name": "Deep juniper", "bg": "#0f1a16", "ink": "#e4eee8", "a": "#6fae94", "b": "#6fae94", "c": "#9fb6e8"}),
]

if __name__ == "__main__":
    build(FINALISTS, "finalists.html", "Names that feel right",
          "Five names chosen for how they feel, not what they mean, each shown with an icon, colours, a font and its start command.",
          'Earlier rounds: <a href="names.html">one</a>, <a href="names2.html">two</a>.')
