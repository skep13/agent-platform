#!/bin/sh
# Check for find-console-logs: console.log found, console.error listed separately.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'console.log("debug");\nconsole.error("real");\nconst x = 1;\n' > a.js
printf '// console.log in a comment\n' > b.ts

LOGS=$(grep -rn 'console\.log' --include='*.js' --include='*.ts' .)
echo "$LOGS" | grep -q 'a.js:1' || { echo "FAIL: a.js:1 missing: $LOGS"; exit 1; }
echo "$LOGS" | grep -q 'b.ts:1' || { echo "FAIL: b.ts:1 missing: $LOGS"; exit 1; }
ERRS=$(grep -rn 'console\.error' --include='*.js' .)
echo "$ERRS" | grep -q 'a.js:2' || { echo "FAIL: console.error missing: $ERRS"; exit 1; }
echo "OK"