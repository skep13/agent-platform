#!/bin/sh
# Check for find-todos: markers found with file:line, others ignored.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'const a = 1; // TODO: fix this\nconst b = 2;\n' > a.js
printf '# FIXME: broken\nprint(1)\n' > b.py
printf 'nothing here\n' > c.js

OUT=$(grep -rnE '(TODO|FIXME|HACK|XXX)' --include='*.js' --include='*.py' .)
echo "$OUT" | grep -q 'a.js:1' || { echo "FAIL: a.js:1 missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'b.py:1' || { echo "FAIL: b.py:1 missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'c.js' && { echo "FAIL: c.js has no marker"; exit 1; }
echo "OK"