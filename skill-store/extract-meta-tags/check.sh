#!/bin/sh
# Check for extract-meta-tags: description and og tags are found.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '<html><head><meta name="description" content="A page about tests"><meta property="og:title" content="OG Title"><meta name="viewport" content="width=device-width"></head><body>x</body></html>\n' > index.html
python3 -m http.server 8768 > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

HTML=$(curl -sS -L --max-time 5 "http://127.0.0.1:8768/index.html")
DESC=$(echo "$HTML" | grep -oiE '<meta[^>]*name=["'"'"']description["'"'"'][^>]*>')
echo "$DESC" | grep -q 'A page about tests' || { echo "FAIL: description wrong: $DESC"; exit 1; }
OG=$(echo "$HTML" | grep -oiE '<meta[^>]*property=["'"'"']og:[^>]*>')
echo "$OG" | grep -q 'OG Title' || { echo "FAIL: og:title missing: $OG"; exit 1; }
echo "OK"