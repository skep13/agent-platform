#!/bin/sh
# Check for service-up-check: a listening service is up, a dead port is down.
set -e
TMP=$(mktemp -d)
cd "$TMP"

cat > server.py <<'EOF'
import http.server, socketserver, sys, threading
Handler = http.server.SimpleHTTPRequestHandler
with socketserver.TCPServer(('127.0.0.1', 0), Handler) as httpd:
    with open(sys.argv[1], 'w') as f:
        f.write(str(httpd.server_address[1]))
    httpd.serve_forever()
EOF

python3 server.py port.txt &
SPID=$!
trap 'kill $SPID 2>/dev/null; rm -rf "$TMP"' EXIT
sleep 1
PORT=$(cat port.txt)

# Service answers
CODE=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$PORT/" 2>/dev/null || echo 000)
[ "$CODE" = "200" ] || { echo "FAIL: service should answer 200, got $CODE"; exit 1; }
# A port nothing listens on is down
if nc -z -w 2 127.0.0.1 59998 2>/dev/null; then echo "FAIL: 59998 should be down"; exit 1; fi
echo "OK"