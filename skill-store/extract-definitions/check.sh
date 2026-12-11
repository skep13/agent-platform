#!/bin/sh
# Check for extract-definitions: colon and dash definitions are found.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'Mitochondria: the powerhouse of the cell\nNucleus - control centre of the cell\nSome random line\n' > notes.txt

OUT=$(grep -nE '^[A-Z][A-Za-z -]+(:| -) ' notes.txt)
echo "$OUT" | grep -q 'Mitochondria' || { echo "FAIL: Mitochondria missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'Nucleus' || { echo "FAIL: Nucleus missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'random line' && { echo "FAIL: random line should not match: $OUT"; exit 1; }
COUNT=$(echo "$OUT" | grep -c .)
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 definitions, got $COUNT"; exit 1; }
echo "OK"