#!/bin/sh
# Check for validate-json-files: good files pass, bad files are flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '{"a": 1}\n' > good.json
printf '{"a": 1,}\n' > bad.json   # trailing comma = invalid

python3 -m json.tool good.json > /dev/null 2>&1 || { echo "FAIL: good.json should parse"; exit 1; }
if python3 -m json.tool bad.json > /dev/null 2>&1; then
  echo "FAIL: bad.json should not parse"; exit 1
fi
# The loop form
BAD=$(for f in *.json; do python3 -m json.tool "$f" > /dev/null 2>&1 || echo "BAD: $f"; done)
echo "$BAD" | grep -q 'bad.json' || { echo "FAIL: loop should flag bad.json: $BAD"; exit 1; }
echo "$BAD" | grep -q 'good.json' && { echo "FAIL: loop should not flag good.json"; exit 1; }
echo "OK"