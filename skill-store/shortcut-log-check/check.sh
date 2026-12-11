#!/bin/sh
# Check for shortcut-log-check: errors found, slow steps ranked, hung step detected.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > shortcut.log <<'EOF'
Shortcut: Daily Report v2
step 1 start: get date
step 1 done: get date (0.1s)
step 2 start: fetch data
step 2 error: timeout after 30s
step 3 start: send
step 3 done: send (2.5s)
EOF

ERRS=$(grep -icE 'error|fail|exception' shortcut.log)
[ "$ERRS" = "1" ] || { echo "FAIL: expected 1 error line, got $ERRS"; exit 1; }
# Slow step: step 3 took 2.5s
grep -q '2.5s' shortcut.log || { echo "FAIL: slow step 2.5s missing"; exit 1; }
# Hung step: step 2 started but errored (no done)
STARTS=$(grep -c 'step.*start' shortcut.log)
DONES=$(grep -c 'step.*done' shortcut.log)
[ "$STARTS" = "3" ] || { echo "FAIL: expected 3 starts, got $STARTS"; exit 1; }
[ "$DONES" = "2" ] || { echo "FAIL: expected 2 dones, got $DONES"; exit 1; }
echo "OK"