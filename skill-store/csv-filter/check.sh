#!/bin/sh
# Check for csv-filter: only matching rows are kept, header preserved.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'name,age,city\nada,36,london\ngrace,45,new york\nalan,41,london\n' > data.csv

OUT=$(python3 -c "import csv,sys
rows=list(csv.DictReader(open('data.csv')))
out=[r for r in rows if float(r['age'])>40]
w=csv.DictWriter(sys.stdout,fieldnames=rows[0].keys()); w.writeheader(); w.writerows(out)")
echo "$OUT" | head -1 | grep -q 'name,age,city' || { echo "FAIL: header missing: $OUT"; exit 1; }
COUNT=$(echo "$OUT" | tail -n +2 | grep -c .)
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 rows >40, got $COUNT: $OUT"; exit 1; }
echo "$OUT" | grep -q 'ada' && { echo "FAIL: ada (36) should be filtered out"; exit 1; }
echo "$OUT" | grep -q 'grace' || { echo "FAIL: grace (45) missing: $OUT"; exit 1; }
echo "OK"