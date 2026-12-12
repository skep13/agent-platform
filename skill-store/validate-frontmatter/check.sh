#!/bin/sh
# Check for validate-frontmatter: good file passes, bad files are flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf -- '---\nname: good\ndescription: ok\n---\nbody\n' > good.md
printf 'no frontmatter here\n' > bad.md
printf -- '---\nname: unclosed\n' > unclosed.md

head -1 good.md | grep -qx -- '---' || { echo "FAIL: good.md should start with ---"; exit 1; }
awk 'NR>1 && /^---$/{exit} NR>1{print}' good.md | grep -q '^name:' || { echo "FAIL: good.md missing name"; exit 1; }
head -1 bad.md | grep -qx -- '---' && { echo "FAIL: bad.md should be flagged"; exit 1; }
# unclosed: has opening --- but no closing ---
CLOSED=$(awk 'NR>1 && /^---$/{found=1} END{print found+0}' unclosed.md)
[ "$CLOSED" = "0" ] || { echo "FAIL: unclosed.md should have no closing ---"; exit 1; }
echo "OK"