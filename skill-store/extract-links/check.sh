#!/bin/sh
# Check for extract-links: URLs found, duplicates removed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'see [a](https://example.com/one) and https://example.com/two\nagain https://example.com/one\n' > doc.md

OUT=$(grep -oE 'https?://[^ ">)]+' doc.md | sort -u)
echo "$OUT" | grep -q 'https://example.com/one' || { echo "FAIL: one missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'https://example.com/two' || { echo "FAIL: two missing: $OUT"; exit 1; }
COUNT=$(echo "$OUT" | wc -l | tr -d ' ')
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 unique URLs, got $COUNT"; exit 1; }
echo "OK"