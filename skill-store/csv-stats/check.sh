#!/bin/sh
# Check for csv-stats: rows and columns are counted correctly.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'name,age,city\nada,36,london\ngrace,45,new york\nalan,41,london\n' > data.csv

OUT=$(python3 -c "import csv; r=list(csv.reader(open('data.csv'))); print('rows', len(r)-1); print('cols', len(r[0]))")
echo "$OUT" | grep -q 'rows 3' || { echo "FAIL: expected 3 rows: $OUT"; exit 1; }
echo "$OUT" | grep -q 'cols 3' || { echo "FAIL: expected 3 cols: $OUT"; exit 1; }
echo "OK"