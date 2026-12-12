#!/bin/sh
# Check for merge-markdown-files: both files present with separators.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# One\ncontent one\n' > a.md
printf '# Two\ncontent two\n' > b.md

for f in a.md b.md; do echo -e "\n\n<!-- from: $f -->\n"; cat "$f"; done > merged.md
grep -q 'content one' merged.md || { echo "FAIL: a.md content missing"; exit 1; }
grep -q 'content two' merged.md || { echo "FAIL: b.md content missing"; exit 1; }
SEPS=$(grep -c '<!-- from:' merged.md)
[ "$SEPS" = "2" ] || { echo "FAIL: expected 2 separators, got $SEPS"; exit 1; }
echo "OK"