#!/bin/sh
# Check for log-rotate-check: big logs found, small ones not flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p logs
python3 -c "open('logs/big.log','wb').write(b'x'*(2*1024*1024))"   # 2 MB
python3 -c "open('logs/small.log','wb').write(b'x'*1024)"          # 1 KB

# Threshold in k for the test (real use would be +100M)
BIG=$(find logs -name '*.log' -size +1024k)
echo "$BIG" | grep -q 'big.log' || { echo "FAIL: big.log missing: $BIG"; exit 1; }
echo "$BIG" | grep -q 'small.log' && { echo "FAIL: small.log should not match +1024k"; exit 1; }
LARGEST=$(ls -S logs/*.log | head -1)
[ "$LARGEST" = "logs/big.log" ] || { echo "FAIL: largest should be big.log, got $LARGEST"; exit 1; }
echo "OK"