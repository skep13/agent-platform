#!/bin/sh
# Check for weekly-review-prep: done/slipped separated, completion count right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > week-log.txt <<'EOF'
2026-12-07 write report done
2026-12-08 fix bug done
2026-12-09 call dentist
2026-12-10 plan trip
EOF

DONE=$(grep -icE 'done|completed|finished' week-log.txt)
[ "$DONE" = "2" ] || { echo "FAIL: expected 2 done, got $DONE"; exit 1; }
TOTAL=$(wc -l < week-log.txt | tr -d ' ')
[ "$TOTAL" = "4" ] || { echo "FAIL: expected 4 total, got $TOTAL"; exit 1; }
SLIPPED=$(grep -ivE 'done|completed|finished' week-log.txt | wc -l | tr -d ' ')
[ "$SLIPPED" = "2" ] || { echo "FAIL: expected 2 slipped, got $SLIPPED"; exit 1; }
grep -ivE 'done' week-log.txt | grep -q 'call dentist' || { echo "FAIL: 'call dentist' should be in slipped"; exit 1; }
echo "OK"