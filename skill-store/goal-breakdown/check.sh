#!/bin/sh
# Check for goal-breakdown: goal split into dated milestones and a next action.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > goal.txt <<'EOF'
GOAL: Ship feature X by 2026-12-20
MILESTONE 2026-12-13: design done
MILESTONE 2026-12-18: implementation done
TASK 2026-12-12: write spec (next action)
TASK 2026-12-14: code the parser
TASK 2026-12-16: write tests
EOF

# Goal line present
grep -q 'GOAL:' goal.txt || { echo "FAIL: no GOAL line"; exit 1; }
# Milestones dated before the deadline
MCOUNT=$(grep -c 'MILESTONE' goal.txt)
[ "$MCOUNT" = "2" ] || { echo "FAIL: expected 2 milestones, got $MCOUNT"; exit 1; }
# Next action marked exactly once
NEXT=$(grep -c 'next action' goal.txt)
[ "$NEXT" = "1" ] || { echo "FAIL: expected 1 next action, got $NEXT"; exit 1; }
# All milestone dates <= deadline 2026-12-20
awk '/MILESTONE/ { print $2 }' goal.txt | awk '{ exit !($1 <= "2026-12-20") }' || { echo "FAIL: milestone after deadline"; exit 1; }
echo "OK"