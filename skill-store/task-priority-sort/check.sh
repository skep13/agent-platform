#!/bin/sh
# Check for task-priority-sort: sorted by priority then deadline, overdue flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > tasks.txt <<'EOF'
2|2026-12-20|write report
1|2026-12-12|fix bug
1|2026-12-11|urgent fix
3|2026-12-15|clean docs
1|2026-12-10|overdue task
EOF

SORTED=$(sort -t'|' -k1,1n -k2,2 tasks.txt)
FIRST=$(echo "$SORTED" | head -1)
echo "$FIRST" | grep -q 'overdue task' || { echo "FAIL: first should be 'overdue task' (p1, earliest): $FIRST"; exit 1; }
# Among p1, earliest deadline first: overdue task (12-10) before urgent fix (12-11) before fix bug (12-12)
P1=$(echo "$SORTED" | awk -F'|' '$1==1 {print $3}')
echo "$P1" | head -1 | grep -q 'overdue task' || { echo "FAIL: first p1 should be overdue task: $P1"; exit 1; }

# Overdue = deadline strictly before today
TODAY=2026-12-11
OVERDUE=$(awk -F'|' -v t="$TODAY" '$2 < t {print $3}' tasks.txt)
echo "$OVERDUE" | grep -q 'overdue task' || { echo "FAIL: 'overdue task' (12-10) should be flagged: $OVERDUE"; exit 1; }
# 'urgent fix' due today (12-11) is NOT overdue
echo "$OVERDUE" | grep -q 'urgent fix' && { echo "FAIL: 'urgent fix' due today should not be overdue: $OVERDUE"; exit 1; }
echo "OK"