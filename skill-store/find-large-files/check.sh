#!/bin/sh
# Check for find-large-files: the biggest file is listed first.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
head -c 100 /dev/zero > small.bin
head -c 5000 /dev/zero > big.bin
head -c 500 /dev/zero > mid.bin

# Step 1: biggest first by byte size
OUT=$(find . -type f -exec ls -l {} + | sort -k5 -rn | head -20)
FIRST=$(echo "$OUT" | head -1 | awk '{print $NF}')
case "$FIRST" in
  *big.bin*) echo "OK" ;;
  *) echo "FAIL: expected big.bin first, got $FIRST"; exit 1 ;;
esac
echo "$OUT" | grep -q 'small.bin' || { echo "FAIL: small.bin missing"; exit 1; }