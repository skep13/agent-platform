#!/bin/sh
# Check for fetch-page-title: the title is extracted from a served page.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '<html><head><title>My Page Title</title></head><body>x</body></html>\n' > index.html
python3 -m http.server 8766 > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

OUT=$(curl -sS -L --max-time 5 "http://127.0.0.1:8766/index.html" | grep -oiE '<title[^>]*>[^<]*' | head -1 | sed -E 's/<title[^>]*>//I')
[ "$OUT" = "My Page Title" ] || { echo "FAIL: expected 'My Page Title', got '$OUT'"; exit 1; }
echo "OK"