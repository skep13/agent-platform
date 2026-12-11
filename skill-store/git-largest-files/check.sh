#!/bin/sh
# Check for git-largest-files: the biggest blob is found.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
head -c 200 /dev/zero > small.bin
head -c 5000 /dev/zero > big.bin
git add .; git commit -qm "add files"

OUT=$(git rev-list --objects --all | git cat-file --batch-check='%(objecttype) %(objectname) %(objectsize) %(rest)' | awk '$1=="blob"{print $3, $4}' | sort -rn | head -20)
FIRST=$(echo "$OUT" | head -1 | awk '{print $2}')
case "$FIRST" in
  *big.bin*) echo "OK" ;;
  *) echo "FAIL: expected big.bin largest, got $FIRST"; exit 1 ;;
esac
echo "$OUT" | grep -q 'small.bin' || { echo "FAIL: small.bin missing"; exit 1; }