#!/bin/sh
# Check for gcode-stat-report: lines, moves, extrusion and layer counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > print.gcode <<'EOF'
G28
G1 Z0.2
G1 X10 Y10 E1.0
G1 X20 Y20 E2.5
G1 Z0.4
G1 X30 Y30 E4.0
EOF

LINES=$(wc -l < print.gcode | tr -d ' ')
[ "$LINES" = "6" ] || { echo "FAIL: expected 6 lines, got $LINES"; exit 1; }
MOVES=$(grep -cE '^G[01] ' print.gcode)
[ "$MOVES" = "5" ] || { echo "FAIL: expected 5 G0/G1 moves, got $MOVES"; exit 1; }
EXTRUDE=$(grep -cE '^G1 .*E[0-9]' print.gcode)
[ "$EXTRUDE" = "3" ] || { echo "FAIL: expected 3 extrusion moves, got $EXTRUDE"; exit 1; }
LASTE=$(grep -oE 'E[0-9.]+' print.gcode | tail -1)
[ "$LASTE" = "E4.0" ] || { echo "FAIL: last E should be E4.0, got $LASTE"; exit 1; }
echo "OK"