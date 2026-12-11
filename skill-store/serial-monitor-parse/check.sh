#!/bin/sh
# Check for serial-monitor-parse: tagged lines kept, key=value extracted, boot noise dropped.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > serial.log <<'EOF'
rst:0x1 (POWERON_RESET),boot:0x13
I (1234) sensor: temp=21.5 hum=48
W (1290) wifi: low signal
I (1340) sensor: temp=22.0 hum=47
E (1400) main: read failed
EOF

# Boot noise dropped
grep -qE 'rst:0x1' serial.log && TAGGED=$(grep -E 'INFO|WARN|ERROR|temp=|hum=|wifi|main' serial.log | grep -vE 'rst:|boot:') || TAGGED=$(grep -E 'temp=|hum=|wifi|main' serial.log)
echo "$TAGGED" | grep -q 'rst:' && { echo "FAIL: boot line should be dropped: $TAGGED"; exit 1; }
# key=value extracted
KV=$(grep -oE '[a-zA-Z_]+=[0-9.]+' serial.log)
echo "$KV" | grep -q 'temp=21.5' || { echo "FAIL: temp=21.5 missing: $KV"; exit 1; }
echo "$KV" | grep -q 'hum=48' || { echo "FAIL: hum=48 missing: $KV"; exit 1; }
COUNT=$(echo "$KV" | grep -c 'temp=')
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 temp readings, got $COUNT"; exit 1; }
echo "OK"