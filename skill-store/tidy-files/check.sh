#!/bin/sh
# Check for tidy-files: the script in SKILL.md moves by the plan, swaps names, and refuses a plan that would lose a file.
set -e
SKILL="${SKILL_DIR:-$(dirname "$0")}/SKILL.md"
mkdir work files
sed -n '/^```python$/,/^```$/p' "$SKILL" | sed '1d;$d' > work/move.py
[ -s work/move.py ] || { echo "FAIL: no script found in SKILL.md"; exit 1; }
cd files
echo one > a.txt; echo two > "b c.txt"; echo three > other.txt
refuse() { if python3 ../work/move.py ../work 2>/dev/null; then echo "FAIL: it accepted a plan where $1"; exit 1; fi; [ "$(cat a.txt "b c.txt" other.txt | tr '\n' ' ')" = "one two three " ] || { echo "FAIL: it moved a file before it refused"; exit 1; }; }
printf 'a.txt,out/x.txt\n"b c.txt",out/X.txt\n' > ../work/plan.csv; refuse "two files get one name"
printf 'a.txt,other.txt\n' > ../work/plan.csv; refuse "a target exists already"
printf 'a.txt,x.txt\ngone.txt,y.txt\n' > ../work/plan.csv; refuse "a file is missing"
printf 'a.txt,x.txt\n' > ../work/plan.csv; echo half > .moving-0; refuse "an earlier run stopped halfway"; rm .moving-0
printf 'a.txt,b c.txt\n"b c.txt",a.txt\nother.txt,out/z.txt\n' > ../work/plan.csv
python3 ../work/move.py ../work
[ "$(cat "b c.txt" a.txt out/z.txt | tr '\n' ' ')" = "one two three " ] || { echo "FAIL: a file is wrong"; exit 1; }
[ "$(wc -l < ../work/moved.log | tr -d ' ')" = 3 ] || { echo "FAIL: the log is not complete"; exit 1; }
[ "$(find . -type f | wc -l | tr -d ' ')" = 3 ] || { echo "FAIL: it left a file behind"; exit 1; }
echo "OK"
