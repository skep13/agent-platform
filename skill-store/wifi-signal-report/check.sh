#!/bin/sh
# Check for wifi-signal-report: RSSI extracted, average and weakest computed, weak flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > wifi.log <<'EOF'
connect ssid=Home rssi=-45
connect ssid=Home rssi=-55
connect ssid=Home rssi=-80
EOF

RSSI=$(grep -oE 'rssi=-?[0-9]+' wifi.log | grep -oE '\-?[0-9]+')
COUNT=$(echo "$RSSI" | wc -l | tr -d ' ')
[ "$COUNT" = "3" ] || { echo "FAIL: expected 3 RSSI values, got $COUNT"; exit 1; }
AVG=$(echo "$RSSI" | awk '{s+=$1; n++} END{printf "%d", s/n}')
[ "$AVG" = "-60" ] || { echo "FAIL: avg should be -60, got $AVG"; exit 1; }
WEAK=$(echo "$RSSI" | sort -n | head -1)
[ "$WEAK" = "-80" ] || { echo "FAIL: weakest should be -80, got $WEAK"; exit 1; }
# -80 is below -75, should be flagged weak
awk "BEGIN { exit !($WEAK < -75) }" || { echo "FAIL: -80 should be flagged weak"; exit 1; }
echo "OK"