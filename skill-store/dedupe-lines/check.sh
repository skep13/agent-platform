#!/bin/sh
# Check for dedupe-lines: duplicates removed, order kept.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'b\na\nb\nc\na\n' > input.txt

awk '!seen[$0]++' input.txt > output.txt
OUT=$(cat output.txt | tr '\n' ' ')
[ "$OUT" = "b a c " ] || { echo "FAIL: expected 'b a c', got '$OUT'"; exit 1; }
LINES=$(wc -l < output.txt | tr -d ' ')
[ "$LINES" = "3" ] || { echo "FAIL: expected 3 lines, got $LINES"; exit 1; }
echo "OK"