#!/bin/sh
# Check for port-open-check: an open port is detected, a closed one is not.
set -e
TMP=$(mktemp -d)
cd "$TMP"

cat > listener.py <<'EOF'
import socket, time, sys
s = socket.socket()
s.bind(('127.0.0.1', 0))
s.listen(1)
with open(sys.argv[1], 'w') as f:
    f.write(str(s.getsockname()[1]))
time.sleep(15)
EOF

python3 listener.py port.txt &
LPID=$!
trap 'kill $LPID 2>/dev/null; rm -rf "$TMP"' EXIT
sleep 1
PORT=$(cat port.txt)

# Open port: bash /dev/tcp should succeed
if (echo > /dev/tcp/127.0.0.1/$PORT) 2>/dev/null; then :; else echo "FAIL: port $PORT should be open"; exit 1; fi
# Closed port: a high port nothing listens on
if (echo > /dev/tcp/127.0.0.1/59999) 2>/dev/null; then echo "FAIL: port 59999 should be closed"; exit 1; fi
echo "OK"