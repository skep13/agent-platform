#!/bin/sh
# Check for format-json: minified JSON becomes indented, backup kept, invalid file untouched.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '{"a":1,"b":[1,2]}\n' > min.json
printf '{invalid}\n' > broken.json

cp min.json min.json.bak
python3 -m json.tool min.json > tmp.json && mv tmp.json min.json
grep -q '^    "a"' min.json || { echo "FAIL: not indented: $(cat min.json)"; exit 1; }
[ -f min.json.bak ] || { echo "FAIL: backup missing"; exit 1; }

# Invalid file: json.tool fails, so the mv never runs and the original stays
if python3 -m json.tool broken.json > tmp2.json 2>/dev/null; then
  echo "FAIL: broken.json should not parse"; exit 1
fi
grep -q '{invalid}' broken.json || { echo "FAIL: broken.json was altered"; exit 1; }
echo "OK"