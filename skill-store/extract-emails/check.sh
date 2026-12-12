#!/bin/sh
# Check for extract-emails: addresses found, duplicates removed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'contact: ada@example.com or grace@navy.mil\nalso ada@example.com\n' > doc.txt

OUT=$(grep -oE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' doc.txt | sort -u)
echo "$OUT" | grep -q 'ada@example.com' || { echo "FAIL: ada missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'grace@navy.mil' || { echo "FAIL: grace missing: $OUT"; exit 1; }
COUNT=$(echo "$OUT" | wc -l | tr -d ' ')
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 unique, got $COUNT"; exit 1; }
echo "OK"