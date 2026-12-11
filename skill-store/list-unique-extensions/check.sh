#!/bin/sh
# Check for list-unique-extensions: counts per extension are correct.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'a\n' > one.txt
printf 'b\n' > two.txt
printf 'c\n' > three.md
printf 'd\n' > four.txt

OUT=$(find . -type f -name '*.*' | sed 's/.*\.//' | sort | uniq -c | sort -rn)
echo "$OUT" | grep -qE '^\s*3 txt$' || { echo "FAIL: expected 3 txt, got: $OUT"; exit 1; }
echo "$OUT" | grep -qE '^\s*1 md$' || { echo "FAIL: expected 1 md, got: $OUT"; exit 1; }
echo "OK"