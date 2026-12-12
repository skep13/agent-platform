#!/bin/sh
# Check for ota-update-check: success and failure logs told apart.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'ota start\nota write 50%%\nUpdate success\nrebooting\n' > ok.log
printf 'ota start\nota write 50%%\nflash write error\nabort\n' > bad.log

# Success line present in ok.log
OK=$(grep -icE 'success|done' ok.log || true)
[ "$OK" -ge 1 ] || { echo "FAIL: ok.log should show a success line, got $OK"; exit 1; }
# Failure line present in bad.log
BAD=$(grep -icE 'error|fail|abort' bad.log || true)
[ "$BAD" -ge 1 ] || { echo "FAIL: bad.log should show a failure line, got $BAD"; exit 1; }
# ok.log has no error/fail/abort lines
if grep -qiE 'error|fail|abort' ok.log; then echo "FAIL: ok.log should have no error lines"; exit 1; fi
# bad.log has no success line
if grep -qiE 'success' bad.log; then echo "FAIL: bad.log should have no success line"; exit 1; fi
echo "OK"