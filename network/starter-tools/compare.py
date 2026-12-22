"""A line-by-line comparison of two texts."""
import difflib
import re
import sys

parts = re.split(r"^===[ \t]*$", sys.stdin.read(), maxsplit=1, flags=re.M)
if len(parts) != 2:
    sys.exit("put a line with only === between the two texts")
a, b = (p.strip("\n").splitlines() for p in parts)
if a == b:
    print("The two texts are the same.")
    sys.exit()
for line in difflib.unified_diff(a, b, "first", "second", lineterm="", n=2):
    print(line)
print(f"\nAlike: {difflib.SequenceMatcher(None, a, b).ratio():.0%} of the lines")
