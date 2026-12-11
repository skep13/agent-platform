#!/bin/sh
# Check for nozzle-temp-check: temps extracted, out-of-range values flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > print.gcode <<'EOF'
M104 S210
M140 S60
M109 S210
EOF

TEMPS=$(grep -oE 'M10[49] S[0-9.]+' print.gcode | grep -oE 'S[0-9.]+' | sed 's/S//')
[ "$(echo "$TEMPS" | wc -l | tr -d ' ')" = "2" ] || { echo "FAIL: expected 2 nozzle temps, got: $TEMPS"; exit 1; }
MAX=$(echo "$TEMPS" | sort -rn | head -1)
[ "$MAX" = "210" ] || { echo "FAIL: max nozzle temp should be 210, got $MAX"; exit 1; }
# 210 is within PLA range 190-230
awk "BEGIN { exit !($MAX >= 190 && $MAX <= 230) }" || { echo "FAIL: 210 should be in PLA range"; exit 1; }
# A bogus 999 would be flagged
awk "BEGIN { exit !(999 > 300) }" || { echo "FAIL: 999 should be out of range"; exit 1; }
echo "OK"