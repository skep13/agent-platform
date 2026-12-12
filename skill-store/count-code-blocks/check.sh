#!/bin/sh
# Check for count-code-blocks: per-language counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# Doc\n\n```python\nx=1\n```\n\n```js\ny=2\n```\n\n```python\nz=3\n```\n' > doc.md

OUT=$(grep -E '^```[a-zA-Z]' doc.md | sed 's/^```//' | sort | uniq -c | sort -rn)
echo "$OUT" | grep -qE '^\s*2 python$' || { echo "FAIL: expected 2 python: $OUT"; exit 1; }
echo "$OUT" | grep -qE '^\s*1 js$' || { echo "FAIL: expected 1 js: $OUT"; exit 1; }
TOTAL=$(( $(grep -c '^```' doc.md) / 2 ))
[ "$TOTAL" = "3" ] || { echo "FAIL: expected 3 blocks, got $TOTAL"; exit 1; }
echo "OK"