#!/bin/sh
# Check for find-fillers: fillers found with line numbers, clean text not flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'This is very important.\nThe report is clear.\n' > doc.txt

OUT=$(grep -inoE '\b(very|really|just|actually|basically|literally|quite|rather|somewhat|kind of|sort of|in order to|that is to say)\b' doc.txt)
echo "$OUT" | grep -q 'very' || { echo "FAIL: 'very' missing: $OUT"; exit 1; }
echo "$OUT" | grep -q '1:' || { echo "FAIL: should be line 1: $OUT"; exit 1; }
echo "$OUT" | grep -q '2:' && { echo "FAIL: line 2 is clean, should not match: $OUT"; exit 1; }
echo "OK"