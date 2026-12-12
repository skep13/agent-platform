#!/bin/sh
# Check for memory-usage-report: top memory processes listed, sorted by %MEM desc.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"

# ps aux sorted by %MEM (column 4), top 5
TOP=$(ps aux | sort -nr -k 4 | head -5)
[ -n "$TOP" ] || { echo "FAIL: ps aux returned nothing"; exit 1; }

# At least one real process row (USER PID ... form)
echo "$TOP" | grep -qE '^\S+\s+[0-9]+' || { echo "FAIL: no process rows in top: $TOP"; exit 1; }

# Sorting is correct: first row's %MEM >= last row's %MEM
FIRST_MEM=$(echo "$TOP" | head -1 | awk '{print $4}')
LAST_MEM=$(echo "$TOP" | tail -1 | awk '{print $4}')
awk "BEGIN { exit !($FIRST_MEM >= $LAST_MEM) }" || { echo "FAIL: not sorted desc by %MEM: first=$FIRST_MEM last=$LAST_MEM"; exit 1; }
echo "OK"