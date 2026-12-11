#!/bin/sh
# Check for key-terms-list: frequent content words rise, stop words drop.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'The cell is the unit of life. The cell membrane controls the cell.\n' > doc.txt

OUT=$(tr 'A-Z' 'a-z' < doc.txt | tr -c 'a-z' '\n' | grep -vE '^(the|a|an|and|or|of|to|in|is|it|that|for|on|with|as|at|be|this|by|from)$' | sort | uniq -c | sort -rn)
TOP=$(echo "$OUT" | head -1 | awk '{$1=""; print $0}' | tr -d ' ')
[ "$TOP" = "cell" ] || { echo "FAIL: top term should be 'cell', got '$TOP': $OUT"; exit 1; }
echo "$OUT" | grep -qE '^\s+[0-9]+ the$' && { echo "FAIL: stop word 'the' should be removed: $OUT"; exit 1; }
echo "$OUT" | grep -q 'membrane' || { echo "FAIL: 'membrane' missing: $OUT"; exit 1; }
echo "OK"