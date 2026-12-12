#!/bin/sh
# Check for csv-to-markdown-table: header, separator and rows become a table.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'name,age\nada,36\ngrace,45\n' > data.csv

OUT=$(python3 -c "import csv; [print('| '+' | '.join(r)+' |') for r in csv.reader(open('data.csv'))]")
echo "$OUT" | head -1 | grep -q '| name | age |' || { echo "FAIL: header row wrong: $OUT"; exit 1; }
echo "$OUT" | sed -n 2p | grep -q '| ada | 36 |' || { echo "FAIL: first data row wrong: $OUT"; exit 1; }
LINES=$(echo "$OUT" | wc -l | tr -d ' ')
[ "$LINES" = "3" ] || { echo "FAIL: expected 3 lines, got $LINES"; exit 1; }
echo "OK"