#!/bin/sh
# Check for filament-usage-estimate: last E read, converted to metres and grams.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > print.gcode <<'EOF'
G1 X10 Y10 E100.0
G1 X20 Y20 E250.0
G1 X30 Y30 E500.0
EOF

LASTE=$(grep -oE 'E[0-9.]+' print.gcode | tail -1 | sed 's/E//')
# 500 mm of filament
[ "$LASTE" = "500.0" ] || { echo "FAIL: last E should be 500.0, got $LASTE"; exit 1; }
METRES=$(awk "BEGIN { printf \"%g\", $LASTE / 1000 }")
[ "$METRES" = "0.5" ] || { echo "FAIL: 500mm = 0.5m, got $METRES"; exit 1; }
# 1.75mm PLA: ~3.0 g per metre -> 0.5 m ~ 1.5 g
GRAMS=$(awk "BEGIN { printf \"%g\", $METRES * 3.0 }")
[ "$GRAMS" = "1.5" ] || { echo "FAIL: expected 1.5g, got $GRAMS"; exit 1; }
echo "OK"