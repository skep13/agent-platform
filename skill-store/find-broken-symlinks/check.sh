#!/bin/sh
# Check for find-broken-symlinks: a broken link is found, a good one is not.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'real\n' > target.txt
ln -s target.txt good-link
ln -s nowhere.txt broken-link

OUT=$(find . -type l ! -exec test -e {} \; -print)
echo "$OUT" | grep -q 'broken-link' || { echo "FAIL: broken-link not found"; exit 1; }
echo "$OUT" | grep -q 'good-link' && { echo "FAIL: good-link should not be listed"; exit 1; }
echo "OK"