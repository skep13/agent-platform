#!/bin/sh
# Check for battery-usage-report: per-app drain extracted and ranked.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > battery.log <<'EOF'
Battery usage since last full charge
Maps 35%
Music 25%
Messages 10%
Other 30%
EOF

# Extract app + percent
DRAIN=$(grep -oE '[A-Za-z]+ [0-9]+%' battery.log)
echo "$DRAIN" | grep -q 'Maps 35%' || { echo "FAIL: Maps 35% missing: $DRAIN"; exit 1; }
# Top drainer is Maps (35%)
TOP=$(echo "$DRAIN" | sort -t' ' -k2 -rn | head -1)
echo "$TOP" | grep -q 'Maps' || { echo "FAIL: top drainer should be Maps, got: $TOP"; exit 1; }
# Percentages sum to 100
SUM=$(echo "$DRAIN" | grep -oE '[0-9]+%' | tr -d '%' | awk '{s+=$1} END{print s}')
[ "$SUM" = "100" ] || { echo "FAIL: percentages should sum to 100, got $SUM"; exit 1; }
echo "OK"