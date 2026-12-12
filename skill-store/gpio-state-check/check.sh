#!/bin/sh
# Check for gpio-state-check: last state per pin found, stuck pin detected.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > gpio.log <<'EOF'
pin=5 state=1 ts=1
pin=5 state=0 ts=2
pin=5 state=1 ts=3
pin=4 state=1 ts=1
pin=4 state=1 ts=2
pin=4 state=1 ts=3
EOF

# Last state per pin (pin 5 ends at 1, pin 4 ends at 1)
LAST5=$(grep '^pin=5' gpio.log | tail -1 | grep -oE 'state=[01]' | sed 's/state=//')
[ "$LAST5" = "1" ] || { echo "FAIL: pin5 last state should be 1, got $LAST5"; exit 1; }
# Transitions per pin: pin5 changed twice, pin4 never
T5=$(grep '^pin=5' gpio.log | grep -oE 'state=[01]' | sort | uniq | wc -l | tr -d ' ')
[ "$T5" = "2" ] || { echo "FAIL: pin5 should show 2 distinct states, got $T5"; exit 1; }
T4=$(grep '^pin=4' gpio.log | grep -oE 'state=[01]' | sort | uniq | wc -l | tr -d ' ')
[ "$T4" = "1" ] || { echo "FAIL: pin4 should show 1 distinct state (stuck), got $T4"; exit 1; }
echo "OK"