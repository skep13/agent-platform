"""WCAG 2 contrast between two colours."""
import re
import sys


def light(hex_):
    h = hex_.lstrip("#")
    h = "".join(c * 2 for c in h) if len(h) == 3 else h
    parts = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    r, g, b = (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in parts)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


found = False
for line in sys.stdin.read().splitlines():
    pair = re.findall(r"#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b", line)
    if len(pair) != 2:
        continue
    found = True
    a, b = sorted(map(light, pair), reverse=True)
    ratio = (a + 0.05) / (b + 0.05)
    ok = lambda least: "pass" if ratio >= least else "fail"
    print(f"{pair[0]} on {pair[1]}: {ratio:.2f}:1. Normal text: AA {ok(4.5)}, AAA {ok(7)}. Large text and icons: AA {ok(3)}.")
if not found:
    sys.exit("give two hex colours on a line, such as #ffffff #0b7a73")
