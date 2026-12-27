#!/bin/sh
# Check for tidy-files: the script in SKILL.md moves by the plan, and refuses one that would lose a file.
set -e
SKILL="${SKILL_DIR:-$(dirname "$0")}/SKILL.md"
sed -n '/^```python$/,/^```$/p' "$SKILL" | sed '1d;$d' > move.py
[ -s move.py ] || { echo "FAIL: no script found in SKILL.md"; exit 1; }
echo one > a.txt; echo two > "b c.txt"
printf 'a.txt,out/x.txt\n"b c.txt",out/X.txt\n' > plan.csv
if python3 move.py 2>/dev/null; then echo "FAIL: two files got one name"; exit 1; fi
[ -f a.txt ] && [ -f "b c.txt" ] || { echo "FAIL: it moved a file before it refused"; exit 1; }
printf 'a.txt,out/x.txt\n"b c.txt",out/y.txt\n' > plan.csv
python3 move.py
[ "$(cat out/x.txt out/y.txt | tr '\n' ' ')" = "one two " ] || { echo "FAIL: a file is wrong"; exit 1; }
[ "$(wc -l < moved.log | tr -d ' ')" = 2 ] || { echo "FAIL: the log is not complete"; exit 1; }
echo three > c.txt; echo 'c.txt,out/x.txt' > plan.csv
if python3 move.py 2>/dev/null; then echo "FAIL: it wrote over a file"; exit 1; fi
echo "OK"
