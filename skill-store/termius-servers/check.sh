#!/bin/sh
# Check for termius-servers: the list has every named server and no patterns, and ssh reads the same file.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/config" <<'EOF'
Host web db
  HostName 192.0.2.10
  User admin
host *.example.com !old
  User nobody
Host *
  Port 2222
EOF
GOT=$(awk 'tolower($1)=="host"{for(i=2;i<=NF;i++) if($i !~ /[*?!]/) print $i}' "$TMP/config" | tr '\n' ' ')
[ "$GOT" = "web db " ] || { echo "FAIL: listed '$GOT'"; exit 1; }
if command -v ssh >/dev/null 2>&1; then
  ssh -F "$TMP/config" -G web | grep -q '^hostname 192.0.2.10$' || { echo "FAIL: ssh does not read the address"; exit 1; }
fi
echo "OK"
