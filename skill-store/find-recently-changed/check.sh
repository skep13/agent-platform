#!/bin/sh
# Check for find-recently-changed: a fresh file is found, an old one is not.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'fresh\n' > new.txt
printf 'old\n' > old.txt
# Make old.txt look 30 days old
touch -t "$(date -v-30d +%Y%m%d%H%M.%S 2>/dev/null || date -d '30 days ago' +%Y%m%d%H%M.%S)" old.txt

FOUND=$(find . -type f -mtime -7 | grep -c 'new.txt' || true)
[ "$FOUND" = "1" ] || { echo "FAIL: new.txt not found as recent"; exit 1; }
OLD=$(find . -type f -mtime -7 | grep -c 'old.txt' || true)
[ "$OLD" = "0" ] || { echo "FAIL: old.txt should not be recent"; exit 1; }
echo "OK"