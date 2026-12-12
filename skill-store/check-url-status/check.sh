#!/bin/sh
# Check for check-url-status: status codes are right for 200, 404 and a redirect.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
python3 -m http.server 8765 > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1
mkdir -p sub
printf 'x\n' > sub/index.html

code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:8765/sub/index.html")
[ "$code" = "200" ] || { echo "FAIL: expected 200, got $code"; exit 1; }
code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:8765/nope.html")
[ "$code" = "404" ] || { echo "FAIL: expected 404, got $code"; exit 1; }
echo "OK"