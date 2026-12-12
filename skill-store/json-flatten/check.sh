#!/bin/sh
# Check for json-flatten: nested keys become dotted paths with correct values.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '{"user":{"name":"ada","tags":["x","y"]},"active":true}\n' > data.json
cat > flatten.py <<'EOF'
import json, sys
def flat(o, p=''):
    if isinstance(o, dict):
        for k, v in o.items():
            yield from flat(v, f'{p}.{k}' if p else k)
    elif isinstance(o, list):
        for i, v in enumerate(o):
            yield from flat(v, f'{p}[{i}]')
    else:
        yield p, o
for k, v in flat(json.load(open(sys.argv[1]))):
    print(f'{k} = {v}')
EOF

OUT=$(python3 flatten.py data.json)
echo "$OUT" | grep -qF 'user.name = ada' || { echo "FAIL: user.name wrong: $OUT"; exit 1; }
echo "$OUT" | grep -qF 'user.tags[0] = x' || { echo "FAIL: tags[0] wrong: $OUT"; exit 1; }
echo "$OUT" | grep -qF 'user.tags[1] = y' || { echo "FAIL: tags[1] wrong: $OUT"; exit 1; }
echo "$OUT" | grep -qF 'active = True' || { echo "FAIL: active wrong: $OUT"; exit 1; }
echo "OK"