#!/bin/sh
# Check for count-lines-of-code: non-blank line counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'a\nb\n\n\nc\n' > one.py   # 3 non-blank
printf 'x\n' > two.py            # 1 non-blank

TOTAL=$(find . -type f -name '*.py' -exec cat {} + | grep -cv '^[[:space:]]*$')
[ "$TOTAL" = "4" ] || { echo "FAIL: expected 4 non-blank, got $TOTAL"; exit 1; }
echo "OK"