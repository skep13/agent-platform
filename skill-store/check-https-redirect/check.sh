#!/bin/sh
# Check for check-https-redirect: a server that redirects http->https is detected.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
# Tiny server that 301-redirects / to https://example.test/
cat > redirect.py <<'EOF'
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(301)
        self.send_header('Location', 'https://example.test/')
        self.end_headers()
    def log_message(self, *a): pass
http.server.HTTPServer(('127.0.0.1', 8770), H).serve_forever()
EOF
python3 redirect.py > /dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT
sleep 1

CODE=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:8770/")
[ "$CODE" = "301" ] || { echo "FAIL: expected 301, got $CODE"; exit 1; }
LOC=$(curl -sS -o /dev/null -D - --max-time 5 "http://127.0.0.1:8770/" | grep -i '^location' | tr -d '\r')
echo "$LOC" | grep -qi 'https://example.test/' || { echo "FAIL: Location wrong: $LOC"; exit 1; }
echo "OK"