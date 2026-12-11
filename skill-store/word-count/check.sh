#!/bin/sh
# Check for word-count: per-file and total word counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'one two three\n' > a.txt
printf 'four five\n' > b.txt

OUT=$(wc -w a.txt b.txt)
echo "$OUT" | grep -q '3 a.txt' || { echo "FAIL: a.txt should be 3: $OUT"; exit 1; }
echo "$OUT" | grep -q '2 b.txt' || { echo "FAIL: b.txt should be 2: $OUT"; exit 1; }
echo "$OUT" | grep -q '5 total' || { echo "FAIL: total should be 5: $OUT"; exit 1; }
TOTAL=$(cat a.txt b.txt | wc -w | tr -d ' ')
[ "$TOTAL" = "5" ] || { echo "FAIL: cat total should be 5, got $TOTAL"; exit 1; }
echo "OK"