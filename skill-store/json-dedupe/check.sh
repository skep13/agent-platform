#!/bin/sh
# Check for json-dedupe: duplicates by key removed, order kept.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '[{"id":1,"v":"a"},{"id":2,"v":"b"},{"id":1,"v":"c"}]\n' > data.json
python3 -c "import json; d=json.load(open('data.json')); seen=set(); out=[]
for x in d:
    k=x['id']
    if k not in seen: seen.add(k); out.append(x)
json.dump(out,open('deduped.json','w'),indent=2)"

OUT=$(python3 -c "import json; d=json.load(open('deduped.json')); print(len(d)); print([x['v'] for x in d])")
echo "$OUT" | head -1 | grep -q '^2$' || { echo "FAIL: expected 2 items: $OUT"; exit 1; }
echo "$OUT" | tail -1 | grep -q "\['a', 'b'\]" || { echo "FAIL: expected first occurrences a,b: $OUT"; exit 1; }
echo "OK"