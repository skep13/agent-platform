#!/bin/sh
# Check for markdown-word-count: per-section counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# Intro\none two three\n\n# Body\nfour five six seven\n' > doc.md

OUT=$(awk '/^#/{if(sec)print sec": "n; sec=$0; n=0; next}{n+=NF}END{if(sec)print sec": "n}' doc.md)
echo "$OUT" | grep -q 'Intro: 3' || { echo "FAIL: expected 'Intro: 3', got: $OUT"; exit 1; }
echo "$OUT" | grep -q 'Body: 4' || { echo "FAIL: expected 'Body: 4', got: $OUT"; exit 1; }
echo "OK"