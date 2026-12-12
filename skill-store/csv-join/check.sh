#!/bin/sh
# Check for csv-join: left join matches rows on the key, missing matches stay.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'id,name\n1,ada\n2,grace\n3,alan\n' > people.csv
printf 'id,city\n1,london\n2,new york\n' > cities.csv
cat > join.py <<'EOF'
import csv, sys
left = list(csv.DictReader(open(sys.argv[1])))
key = sys.argv[3]
right = {r[key]: r for r in csv.DictReader(open(sys.argv[2]))}
rfields = list(next(iter(right.values())).keys()) if right else []
w = csv.DictWriter(sys.stdout, fieldnames=list(left[0].keys()) + [k for k in rfields if k != key], lineterminator='\n')
w.writeheader()
for l in left:
    r = right.get(l[key], {})
    w.writerow({**l, **{k: v for k, v in r.items() if k != key}})
EOF

OUT=$(python3 join.py people.csv cities.csv id city)
echo "$OUT" | head -1 | grep -q 'id,name,city' || { echo "FAIL: header wrong: $OUT"; exit 1; }
echo "$OUT" | grep -q '1,ada,london' || { echo "FAIL: ada/london missing: $OUT"; exit 1; }
echo "$OUT" | grep -q '2,grace,new york' || { echo "FAIL: grace missing: $OUT"; exit 1; }
echo "$OUT" | grep -q '3,alan,' || { echo "FAIL: alan should have empty city: $OUT"; exit 1; }
echo "OK"