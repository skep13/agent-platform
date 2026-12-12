#!/bin/sh
# Check for find-passive-voice: passive constructions found, active not flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'The ball was cleaned by the dog.\nThe cat sat on the mat.\n' > doc.txt

OUT=$(grep -inoE '\b(is|are|was|were|be|been|being)\s+[a-z]+(ed|en)\b' doc.txt)
echo "$OUT" | grep -q 'was cleaned' || { echo "FAIL: 'was cleaned' missing: $OUT"; exit 1; }
echo "$OUT" | grep -q '1:' || { echo "FAIL: should be on line 1: $OUT"; exit 1; }
echo "$OUT" | grep -q '2:' && { echo "FAIL: line 2 is active, should not match: $OUT"; exit 1; }
echo "OK"