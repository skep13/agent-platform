#!/bin/sh
# Check for json-api-quick-check: a good endpoint passes, a bad one fails.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p api
printf '{"items":[1,2],"count":2}\n' > api/good.json
printf 'not json at all\n' > api/bad.json
python3 -m http.server 8771 --directory api > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

# Good endpoint: valid JSON with 'items'
curl -sS -L --max-time 5 "http://127.0.0.1:8771/good.json" | python3 -c "import json,sys; d=json.load(sys.stdin); assert 'items' in d; print('ok')" > /dev/null || { echo "FAIL: good endpoint should pass"; exit 1; }
# Bad endpoint: not JSON, so json.load must raise
if curl -sS -L --max-time 5 "http://127.0.0.1:8771/bad.json" | python3 -c "import json,sys; json.load(sys.stdin)" > /dev/null 2>&1; then
  echo "FAIL: bad endpoint should fail JSON parse"; exit 1
fi
echo "OK"