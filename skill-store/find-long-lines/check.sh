#!/bin/sh
# Check for find-long-lines: long lines found with file:line, short ones not.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'short\n' > a.js
# Build a line clearly over 120 characters
LONG=$(printf 'x%.0s' $(seq 1 150))
printf '%s\n' "$LONG" >> a.js
printf 'x\n' > b.js

OUT=$(awk 'length > 120 {print FILENAME":"FNR}' a.js)
echo "$OUT" | grep -q 'a.js:2' || { echo "FAIL: a.js:2 missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'a.js:1' && { echo "FAIL: a.js:1 is short, should not match"; exit 1; }
COUNT=$(awk 'length > 120' a.js | wc -l | tr -d ' ')
[ "$COUNT" = "1" ] || { echo "FAIL: expected 1 long line, got $COUNT"; exit 1; }
echo "OK"