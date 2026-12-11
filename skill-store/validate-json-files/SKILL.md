---
name: validate-json-files
description: Check that every .json file in a folder parses, and list the bad ones.
category: code
---
Use when a folder of JSON files may have syntax errors (missing comma, trailing comma).

1. Check one file: `python3 -m json.tool file.json > /dev/null && echo OK`.
2. Check many and list failures:
   `for f in $(find . -name '*.json' -not -path '*/node_modules/*'); do python3 -m json.tool "$f" > /dev/null 2>&1 || echo "BAD: $f"; done`
3. `python3 -m json.tool` pretty-prints; redirect to /dev/null to only use its exit code.
4. Trailing commas and comments are invalid JSON and will be reported as BAD.