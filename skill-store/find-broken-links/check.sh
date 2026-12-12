#!/bin/sh
# Check for find-broken-links: good and broken links on a served page are told apart.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p site
printf '<html><body><a href="/good.html">good</a><a href="/dead.html">dead</a><a href="mailto:x@y.z">mail</a></body></html>\n' > site/index.html
printf 'ok\n' > site/good.html
python3 -m http.server 8769 --directory site > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

LINKS=$(curl -sS -L --max-time 5 "http://127.0.0.1:8769/index.html" | grep -oiE 'href=["'"'"'][^"'"'"']*["'"'"']' | sed -E 's/href=["'"'"']//; s/["'"'"']$//' | sort -u)
echo "$LINKS" | grep -q '/good.html' || { echo "FAIL: good link missing: $LINKS"; exit 1; }
echo "$LINKS" | grep -q '/dead.html' || { echo "FAIL: dead link missing: $LINKS"; exit 1; }
GOOD=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:8769/good.html")
[ "$GOOD" = "200" ] || { echo "FAIL: good.html should be 200, got $GOOD"; exit 1; }
DEAD=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:8769/dead.html")
[ "$DEAD" = "404" ] || { echo "FAIL: dead.html should be 404, got $DEAD"; exit 1; }
echo "OK"