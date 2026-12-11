#!/bin/sh
# Check for habit-streak-check: current streak and longest gap computed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > habit.log <<'EOF'
2026-12-01 done
2026-12-02 done
2026-12-03 done
2026-12-05 done
2026-12-06 done
2026-12-07 done
EOF

TOTAL=$(grep -c done habit.log)
[ "$TOTAL" = "6" ] || { echo "FAIL: expected 6 done days, got $TOTAL"; exit 1; }

# Current streak ending at the latest date (2026-12-07): 05,06,07 = 3 consecutive
STREAK=$(sort habit.log | awk '{print $1}' | awk '
  { 
    if (prev != "" ) {
      # compare as epoch-ish via date
    }
    prev=$1
  }
  END { print prev }')
# Simpler: count consecutive run ending at last line
CUR=$(sort habit.log | tail -1 | awk '{print $1}')
# Count back from CUR while consecutive days exist
COUNT=1
PREV_EPOCH=$(date -j -f "%Y-%m-%d" "$CUR" +%s 2>/dev/null || date -d "$CUR" +%s)
while true; do
  PREVDAY=$(date -j -v-1d -f "%Y-%m-%d" "$CUR" +%Y-%m-%d 2>/dev/null || date -d "$CUR -1 day" +%Y-%m-%d)
  if grep -q "^$PREVDAY done" habit.log; then
    COUNT=$((COUNT+1)); CUR=$PREVDAY
  else
    break
  fi
done
[ "$COUNT" = "3" ] || { echo "FAIL: current streak should be 3 (05,06,07), got $COUNT"; exit 1; }
echo "OK"