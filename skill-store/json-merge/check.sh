#!/bin/sh
# Check for json-merge: nested merge works, later file wins, arrays replace.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '{"a":1,"nested":{"x":1,"y":2},"arr":[1,2]}\n' > base.json
printf '{"b":2,"nested":{"y":9,"z":3},"arr":[3]}\n' > override.json
cat > merge.py <<'EOF'
import json, sys
def merge(a, b):
    out = dict(a)
    for k, v in b.items():
        out[k] = merge(out[k], v) if isinstance(out.get(k), dict) and isinstance(v, dict) else v
    return out
result = {}
for f in sys.argv[1:]:
    result = merge(result, json.load(open(f)))
print(json.dumps(result, indent=2))
EOF

OUT=$(python3 merge.py base.json override.json)
echo "$OUT" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d['a']==1; assert d['b']==2; assert d['nested']=={'x':1,'y':9,'z':3}; assert d['arr']==[3]; print('OK')" || { echo "FAIL: merge result wrong: $OUT"; exit 1; }
echo "OK"