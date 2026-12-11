"""The Cteno icon: a comb jelly. Red bell with glowing comb rows, trailing tentacles in white, blue and orange.

Writes the icon used by the web app, the sites and the desktop app. Run: python3 make_jelly.py
"""
import math, pathlib

BG, INK, BLUE, SKY, RED, DEEP, PINK, ORANGE = "#0f1115", "#f2f4f8", "#4f7af0", "#9bb5ff", "#e8485f", "#b01f3d", "#ffb3bf", "#ff9f43"

def tentacle(x0, y0, length, amp, phase, colour, width, dot):
    pts = []
    for i in range(41):
        t = i / 40
        y = y0 + t * length
        x = x0 + math.sin(t * math.pi * 2.2 + phase) * amp * (0.35 + t)
        pts.append(f"{x:.1f},{y:.1f}")
    end = pts[-1].split(",")
    return (f'<polyline points="{" ".join(pts)}" fill="none" stroke="{colour}" stroke-width="{width}" '
            f'stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>'
            f'<circle cx="{end[0]}" cy="{end[1]}" r="{dot}" fill="{colour}"/>')

def icon(tile=True):
    parts = []
    if tile:
        parts.append(f'<rect width="256" height="256" rx="56" fill="{BG}"/>')
    parts.append(f'<defs><radialGradient id="bell" cx="0.4" cy="0.3" r="0.8">'
                 f'<stop offset="0" stop-color="{RED}"/><stop offset="1" stop-color="{DEEP}"/></radialGradient></defs>')
    # tentacles first, so the bell sits on top of them
    for x, length, amp, phase, colour, width, dot in [
        (92, 66, 7, 0.0, INK, 4, 4.5), (110, 80, 9, 1.4, BLUE, 4, 4), (128, 72, 7, 2.6, INK, 4.5, 5),
        (146, 82, 9, 0.7, ORANGE, 4, 4), (164, 64, 7, 2.0, INK, 4, 4.5)]:
        parts.append(tentacle(x, 138, length, amp, phase, colour, width, dot))
    # the bell: a dome with a soft scalloped rim
    parts.append(f'<path d="M58 134 C58 76 92 40 128 40 C164 40 198 76 198 134 '
                 f'Q184 146 170 136 Q156 148 142 137 Q128 149 114 137 Q100 148 86 136 Q72 146 58 134 Z" fill="url(#bell)"/>')
    # comb rows: the glowing lines comb jellies are named for
    for i, colour in enumerate([INK, SKY, ORANGE, INK]):
        cx = 84 + i * 29.3
        top = 66 + abs(1.5 - i) * 12
        for j in range(5):
            y = top + j * 12
            parts.append(f'<circle cx="{cx + (i - 1.5) * j * 1.6:.1f}" cy="{y:.1f}" r="{3.4 - j * 0.35:.2f}" fill="{colour}" opacity="{0.95 - j * 0.12:.2f}"/>')
    parts.append(f'<ellipse cx="100" cy="60" rx="12" ry="7" fill="{PINK}" opacity="0.5" transform="rotate(-25 100 60)"/>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="512" height="512" role="img">'
            '<title>Cteno</title>' + "".join(parts) + "</svg>")

root = pathlib.Path(__file__).resolve().parents[3]
for path in ["apps/web/public/icon.svg", "apps/web/public/orb.svg", "sites/cteno/icon.svg", "sites/cteno/logo-orb.svg"]:
    (root / path).write_text(icon())
(root / "apps/desktop/src-tauri/icons/source.svg").write_text(icon())
print("written")
