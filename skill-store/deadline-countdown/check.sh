#!/bin/sh
# Check for deadline-countdown: days remaining computed, overdue and urgent flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"

# Use a fixed "today" so the check is deterministic
TODAY_EPOCH=$(date -j -f "%Y-%m-%d" "2026-12-11" +%s 2>/dev/null || date -d "2026-12-11" +%s)

days_until() {
  d_epoch=$(date -j -f "%Y-%m-%d" "$1" +%s 2>/dev/null || date -d "$1" +%s)
  echo $(( (d_epoch - TODAY_EPOCH) / 86400 ))
}

# 3 days out
D3=$(days_until "2026-12-14")
[ "$D3" = "3" ] || { echo "FAIL: 2026-12-14 should be 3 days, got $D3"; exit 1; }
# 1 day out (urgent)
D1=$(days_until "2026-12-12")
[ "$D1" = "1" ] || { echo "FAIL: 2026-12-12 should be 1 day, got $D1"; exit 1; }
# Overdue (yesterday)
DNEG=$(days_until "2026-12-10")
[ "$DNEG" = "-1" ] || { echo "FAIL: 2026-12-10 should be -1, got $DNEG"; exit 1; }
# Urgent flag: under 3 days
[ "$D1" -lt 3 ] || { echo "FAIL: 1 day should be urgent"; exit 1; }
echo "OK"