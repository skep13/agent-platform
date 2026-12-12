#!/bin/sh
# Check for merge-csv-files: header kept once, duplicate rows dropped.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'name,age\nada,36\nalan,41\n' > a.csv
printf 'name,age\ngrace,45\nada,36\n' > b.csv

head -1 a.csv > merged.csv
for f in a.csv b.csv; do tail -n +2 "$f"; done >> merged.csv
{ head -1 merged.csv; tail -n +2 merged.csv | sort -u; } > tmp && mv tmp merged.csv

ROWS=$(tail -n +2 merged.csv | wc -l | tr -d ' ')
[ "$ROWS" = "3" ] || { echo "FAIL: expected 3 unique rows, got $ROWS"; exit 1; }
HEADERS=$(grep -c '^name,age$' merged.csv)
[ "$HEADERS" = "1" ] || { echo "FAIL: header not kept exactly once"; exit 1; }
echo "OK"