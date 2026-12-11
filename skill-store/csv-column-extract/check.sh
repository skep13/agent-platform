#!/bin/sh
# Check for csv-column-extract: unique sorted column values are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'name,city\nada,london\ngrace,new york\nalan,london\n' > data.csv

# cut form (no quoted commas here)
OUT=$(cut -d, -f2 data.csv | tail -n +2 | sort -u | tr '\n' '|')
[ "$OUT" = "london|new york|" ] || { echo "FAIL: expected 'london|new york|', got '$OUT'"; exit 1; }
# python form with the city column by name
PY=$(python3 -c "import csv; rows=list(csv.reader(open('data.csv'))); i=rows[0].index('city'); print('\n'.join(sorted({r[i] for r in rows[1:]})))")
echo "$PY" | grep -q 'london' || { echo "FAIL: london missing: $PY"; exit 1; }
echo "$PY" | grep -q 'new york' || { echo "FAIL: new york missing: $PY"; exit 1; }
echo "OK"