#!/bin/sh
# Check for robots-sitemap-check: robots and sitemap are fetched and parsed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p site
printf 'User-agent: *\nDisallow: /private/\nSitemap: http://example.com/sitemap.xml\n' > site/robots.txt
printf '<?xml version="1.0"?>\n<urlset>\n<url><loc>http://example.com/a</loc></url>\n<url><loc>http://example.com/b</loc></url>\n</urlset>\n' > site/sitemap.xml
python3 -m http.server 8767 --directory site > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

ROBOTS=$(curl -sS -L --max-time 5 "http://127.0.0.1:8767/robots.txt")
echo "$ROBOTS" | grep -q 'Disallow: /private/' || { echo "FAIL: Disallow missing: $ROBOTS"; exit 1; }
echo "$ROBOTS" | grep -q 'Sitemap:' || { echo "FAIL: Sitemap line missing: $ROBOTS"; exit 1; }
COUNT=$(curl -sS -L --max-time 5 "http://127.0.0.1:8767/sitemap.xml" | grep -c '<loc>')
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 sitemap locs, got $COUNT"; exit 1; }
echo "OK"