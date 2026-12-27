#!/bin/sh
# Check for work-with-data: the script in SKILL.md reads quoted fields and rounds money the usual way.
set -e
SKILL="${SKILL_DIR:-$(dirname "$0")}/SKILL.md"
sed -n '/^```python$/,/^```$/p' "$SKILL" | sed '1d;$d' > sum.py
[ -s sum.py ] || { echo "FAIL: no script found in SKILL.md"; exit 1; }
printf 'what,amount\n"Tea, milk",0.10\nBread,0.20\n"A ""big"" cake",12.33\n' > costs.csv
GOT=$(python3 sum.py)
[ "$GOT" = "3 rows, total 12.63 vat 2.53" ] || { echo "FAIL: got $GOT"; exit 1; }
echo "OK"
