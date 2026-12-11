#!/bin/sh
# Check for uptime-check: uptime and load are reported and parseable.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"

OUT=$(uptime)
echo "$OUT" | grep -qiE 'up|load' || { echo "FAIL: uptime output missing up/load: $OUT"; exit 1; }
# Load averages: three numbers like "0.12 0.34 0.56"
LOAD=$(echo "$OUT" | grep -oE '[0-9]+\.[0-9]+ [0-9]+\.[0-9]+ [0-9]+\.[0-9]+' | head -1)
[ -n "$LOAD" ] || { echo "FAIL: no load average found in: $OUT"; exit 1; }
# Boot time is available on this platform
if command -v sysctl > /dev/null 2>&1; then
  BOOT=$(sysctl -n kern.boottime 2>/dev/null || true)
  [ -n "$BOOT" ] || { echo "FAIL: kern.boottime empty"; exit 1; }
fi
echo "OK"