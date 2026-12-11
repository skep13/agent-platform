#!/bin/sh
# Check for disk-usage-report: du totals and sorted largest-first are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p big small
python3 -c "open('big/f.bin','wb').write(b'x'*200000)"
python3 -c "open('small/s.bin','wb').write(b'x'*1000)"

TOTAL=$(du -sh . | awk '{print $1}')
[ -n "$TOTAL" ] || { echo "FAIL: du -sh returned nothing"; exit 1; }
SORTED=$(du -sk ./* | sort -rn | awk '{print $2}')
FIRST=$(echo "$SORTED" | head -1)
[ "$FIRST" = "./big" ] || { echo "FAIL: largest should be ./big, got $FIRST: $SORTED"; exit 1; }
echo "OK"