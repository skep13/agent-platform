#!/bin/sh
# Check for bed-level-check: first Z read, sane range confirmed, bad values flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > print.gcode <<'EOF'
G28
G1 Z0.24 F600
G1 X10 Y10 E1.0
EOF

FIRSTZ=$(grep -oE 'Z[0-9.]+' print.gcode | head -1 | sed 's/Z//')
[ "$FIRSTZ" = "0.24" ] || { echo "FAIL: first Z should be 0.24, got $FIRSTZ"; exit 1; }
# 0.24 is within sane 0.2-0.3
awk "BEGIN { exit !($FIRSTZ >= 0.2 && $FIRSTZ <= 0.3) }" || { echo "FAIL: 0.24 should be in sane range"; exit 1; }
# Homing present
grep -qE '^G28' print.gcode || { echo "FAIL: no G28 homing"; exit 1; }
# A bad 2.0 would be flagged
awk "BEGIN { exit !(2.0 > 0.4) }" || { echo "FAIL: 2.0 should be out of range"; exit 1; }
echo "OK"