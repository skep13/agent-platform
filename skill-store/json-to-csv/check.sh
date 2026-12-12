#!/bin/sh
# Check for json-to-csv: array of objects becomes a CSV with a header.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '[{"name":"ada","age":36},{"name":"grace","age":45,"city":"new york"}]\n' > data.json
python3 -c "import json,csv
d=json.load(open('data.json'))
keys=[]
for row in d:
    for k in row:
        if k not in keys: keys.append(k)
w=csv.DictWriter(open('out.csv','w',newline=''),fieldnames=keys,lineterminator='\n')
w.writeheader(); w.writerows(d)"

head -1 out.csv | grep -q 'name,age' || { echo "FAIL: header wrong: $(head -1 out.csv)"; exit 1; }
grep -q 'ada,36,' out.csv || { echo "FAIL: ada row wrong: $(cat out.csv)"; exit 1; }
grep -q 'grace,45,new york' out.csv || { echo "FAIL: grace row wrong: $(cat out.csv)"; exit 1; }
LINES=$(wc -l < out.csv | tr -d ' ')
[ "$LINES" = "3" ] || { echo "FAIL: expected 3 lines (header+2), got $LINES"; exit 1; }
echo "OK"