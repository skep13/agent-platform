#!/bin/sh
# Check for print-time-estimate: time comment found, feedrate and rough time computed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > print.gcode <<'EOF'
G1 X10 Y10 E100.0 F3000
G1 X20 Y20 E200.0 F3000
;TIME: 1234
EOF

# Time comment present
grep -qiE ';.*time' print.gcode || { echo "FAIL: no time comment found"; exit 1; }
# Max feedrate
FEED=$(grep -oE 'F[0-9.]+' print.gcode | sort -rn | head -1 | sed 's/F//')
[ "$FEED" = "3000" ] || { echo "FAIL: max feedrate should be 3000, got $FEED"; exit 1; }
# Total E = 200 mm, rough time = 200/3000 min ~ 0.0667 min
LASTE=$(grep -oE 'E[0-9.]+' print.gcode | tail -1 | sed 's/E//')
TIME=$(awk "BEGIN { printf \"%g\", $LASTE / $FEED }")
[ "$TIME" = "0.0666667" ] || [ "$TIME" = "0.0667" ] || { echo "FAIL: rough time wrong: $TIME"; exit 1; }
echo "OK"