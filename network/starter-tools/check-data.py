"""Does this JSON, TOML or XML parse? If not, where does it break?"""
import json
import sys
import xml.etree.ElementTree as ET

try:
    import tomllib                                    # Python 3.11 and newer
except ImportError:
    tomllib = None

text = sys.stdin.read().strip()
if not text:
    sys.exit("nothing to check")


def shape(v):
    if isinstance(v, dict):
        return f"an object with {len(v)} keys: {', '.join(map(str, list(v)[:12]))}"
    if isinstance(v, list):
        return f"a list of {len(v)} items"
    return f"a single {type(v).__name__}"


def broken(kind, line, col, why):
    print(f"Not valid {kind}: {why} (line {line}, column {col})")
    lines = text.splitlines()
    if 0 < line <= len(lines):
        print(lines[line - 1][:200])
        print(" " * min(max(col - 1, 0), 200) + "^")
    sys.exit(1)


if text[0] == "<":
    if "<!ENTITY" in text:
        sys.exit("XML with entities isn't read")
    try:
        root = ET.fromstring(text)
        print(f"Valid XML: <{root.tag}> with {len(root)} children")
    except ET.ParseError as e:
        broken("XML", e.position[0], e.position[1] + 1, str(e).split(":")[0])
else:
    try:
        print("Valid JSON:", shape(json.loads(text)))
    except json.JSONDecodeError as e:
        first = text.splitlines()[0]
        if tomllib and ("=" in first or (first.startswith("[") and first.rstrip().endswith("]") and "=" in text)):
            try:
                print("Valid TOML:", shape(tomllib.loads(text)))
                sys.exit()
            except tomllib.TOMLDecodeError as t:
                print(f"Not valid TOML: {t}")
                sys.exit(1)
        broken("JSON", e.lineno, e.colno, e.msg)
