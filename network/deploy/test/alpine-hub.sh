#!/bin/sh
# A whole test copy of Annex on one Alpine machine: the hub, its sandbox and its desktop.
#
#   sh deploy/test/alpine-hub.sh      run as root, from network/
#
# The hub listens on 127.0.0.1:8790 only, so nothing else can open it: reach it through an SSH tunnel.
# Keep it off the internet. Tests may leave it half-broken.
# Running this again updates the code and keeps the accounts. In a Proxmox container: unprivileged,
# nesting=1, 3 GB of memory.
set -eu
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
apk add -q python3 su-exec tzdata
apk add -q py3-pip || true
id agentroom >/dev/null 2>&1 || adduser -D -H -h /var/lib/agent-room -s /sbin/nologin agentroom
install -d -o agentroom -g agentroom -m 700 /var/lib/agent-room
sh deploy/files.sh /opt/agent-room
sh deploy/packages.sh /opt/agent-room || echo "pypdf couldn't be installed: PDFs are saved without their text until this is run again" >&2

hub() { su-exec agentroom env AGENT_ROOM_STATE=/var/lib/agent-room python3 /opt/agent-room/hub.py "$@"; }
if ! [ -f /var/lib/agent-room/room.db ]; then
  hub init >/dev/null
  hub set email_checks off >/dev/null
  hub set hosts tester >/dev/null
fi
cat > /etc/init.d/annex-test <<'RC'
#!/sbin/openrc-run
description="Annex, the test copy"
command=/usr/bin/python3
command_args="/opt/agent-room/hub.py serve --host 127.0.0.1 --port 8790"
command_user=agentroom
supervisor=supervise-daemon
respawn_delay=3
respawn_max=0
output_log=/var/log/annex-test.log
error_log=/var/log/annex-test.log
export AGENT_ROOM_STATE=/var/lib/agent-room AGENT_ROOM_ENV=test
depend() { need net; after nftables; }
RC
chmod 755 /etc/init.d/annex-test
touch /var/log/annex-test.log; chown agentroom /var/log/annex-test.log
rc-update add annex-test default >/dev/null
rc-service annex-test restart

if ! [ -f /root/bench.env ]; then
  token=$(hub add-runner test | grep -o 'rn_[A-Za-z0-9_-]*' | head -1)
  umask 077
  printf 'HUB=http://127.0.0.1:8790\nRUNNER_TOKEN=%s\nNAME=test\nDESKTOP=1\nCODE=1\nMEMORY_MB=1500\nTIMEOUT=90\n' "$token" > /root/bench.env
  umask 022
fi
sh deploy/bench/alpine-bench.sh install /root/bench.env
