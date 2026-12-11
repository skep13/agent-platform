#!/bin/sh
# Check for strip-markdown: markers gone, link text kept.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# Title\n\nSome **bold** and a [link](https://example.com) here.\n\n```\ncode\n```\n' > doc.md

OUT=$(sed -E 's/\[([^]]+)\]\([^)]+\)/\1/g; s/^#+ //; s/\*\*//g; s/`//g; /^```$/d' doc.md)
echo "$OUT" | grep -q 'Title' || { echo "FAIL: Title missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'bold' || { echo "FAIL: bold text missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'link' || { echo "FAIL: link text missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'https://example.com' && { echo "FAIL: URL should be gone: $OUT"; exit 1; }
echo "$OUT" | grep -q '\*\*' && { echo "FAIL: ** should be gone: $OUT"; exit 1; }
echo "OK"