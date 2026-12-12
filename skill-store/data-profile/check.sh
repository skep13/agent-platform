#!/bin/sh
# Check for data-profile: numeric and text columns are classified and summarised.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'name,age,city\nada,36,london\ngrace,45,new york\nalan,41,london\n' > data.csv
cat > profile.py <<'EOF'
import csv, sys
rows = list(csv.DictReader(open(sys.argv[1])))
for col in rows[0].keys():
    vals = [r[col] for r in rows]
    nums = []
    for v in vals:
        try:
            nums.append(float(v))
        except ValueError:
            pass
    if nums and len(nums) == len(vals):
        print(f'{col}: numeric n={len(nums)} min={min(nums)} max={max(nums)} mean={sum(nums)/len(nums):.2f}')
    else:
        print(f'{col}: text n={len(vals)} unique={len(set(vals))} sample={vals[0]!r}')
EOF

OUT=$(python3 profile.py data.csv)
echo "$OUT" | grep -q 'age: numeric n=3 min=36.0 max=45.0 mean=40.67' || { echo "FAIL: age profile wrong: $OUT"; exit 1; }
echo "$OUT" | grep -q 'name: text n=3 unique=3' || { echo "FAIL: name profile wrong: $OUT"; exit 1; }
echo "$OUT" | grep -q 'city: text n=3 unique=2' || { echo "FAIL: city profile wrong: $OUT"; exit 1; }
echo "OK"