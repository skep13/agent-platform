#!/bin/sh
# Check for process-find: a running process is found by name and PID.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
# Start a named background process we can find and clean up
sleep 30 &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
sleep 1

# pgrep -f finds it by command line
FOUND=$(pgrep -f "sleep 30" || true)
echo "$FOUND" | grep -q "$PID" || { echo "FAIL: sleep 30 (pid $PID) not found by pgrep: $FOUND"; exit 1; }
# ps aux also shows it
ps aux | grep -v grep | grep -q "sleep 30" || { echo "FAIL: sleep 30 not in ps aux"; exit 1; }
echo "OK"