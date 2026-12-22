#!/bin/sh
# Make an Alpine Linux machine (a container, a VM or a box of its own) the room's test bench.
# The Raspberry Pi gets the same thing over the network: see ../pi-boot.
#
#   ./alpine-bench.sh install bench.env     packages, the runner, its firewall and service; starts it
#   ./alpine-bench.sh status                is it running, and its last log lines
#
# Run as root on the Alpine machine, from a copy of the repo (it needs ../../runner.py).
# bench.env is the same file the Pi uses (../pi-boot/bench.env.example); PI_IP, ZRAM_MB and
# TAILSCALE_* are ignored here.
#
# With DESKTOP=1 in bench.env the machine becomes the shared desktop instead (../../desk.py): it gets a
# virtual screen, a window manager and Chromium, and takes desktop sessions rather than test runs. Give
# it 2 GB or more, and MEMORY_MB=1500 TIMEOUT=90. CODE=1 as well: it takes test runs too.
#
# In a Proxmox container: unprivileged, with nesting=1 (bubblewrap needs it to mount /proc).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
die() { echo "error: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root"
[ -f /etc/alpine-release ] || die "this is for Alpine Linux"

install() {
  ENV=${1:-}; [ -f "$ENV" ] || die "usage: $0 install bench.env"
  # shellcheck disable=SC1090
  . "$ENV"
  : "${HUB:?set HUB in $ENV}" "${RUNNER_TOKEN:?set RUNNER_TOKEN in $ENV (hub.py add-runner NAME)}"
  case "$RUNNER_TOKEN" in rn_*) ;; *) die "RUNNER_TOKEN should start with rn_";; esac
  [ -f "$HERE/../../runner.py" ] || die "runner.py not found next to deploy/"
  NAME=${NAME:-bench}

  apk update -q
  apk add -q python3 py3-pytest nodejs npm git bubblewrap nftables su-exec chrony
  id bench >/dev/null 2>&1 || adduser -D -H -h /var/lib/bench -s /sbin/nologin bench
  umask 022                                  # the bench user has to read these, whatever the caller's umask
  mkdir -p /opt/bench /etc/bench /var/lib/bench
  chmod 755 /opt/bench /etc/bench
  chown bench:bench /var/lib/bench
  command install -m 644 "$HERE/../../runner.py" /opt/bench/runner.py
  EXTRA=
  if [ "${DESKTOP:-}" = 1 ]; then
    apk add -q xvfb xsetroot openbox chromium chromium-chromedriver xdotool xterm imagemagick imagemagick-jpeg \
      font-dejavu font-noto font-noto-emoji fontconfig python3-tkinter
    fc-cache -s
    command install -m 644 "$HERE/../../desk.py" /opt/bench/desk.py
    CAN='"desktop"'; [ "${CODE:-}" != 1 ] || CAN='"code", "desktop"'
    EXTRA=", \"can\": [$CAN], \"desk\": \"/opt/bench/desk.py\", \"pids\": 600"
  fi
  cat > /etc/bench/bench.json <<EOF
{"hub": "$HUB", "token": "$RUNNER_TOKEN", "name": "$NAME", "work": "/var/lib/bench",
 "sandbox": "bwrap", "timeout": ${TIMEOUT:-60}, "memory_mb": ${MEMORY_MB:-400}, "cgroup": "/sys/fs/cgroup/bench"$EXTRA}
EOF
  chown root:bench /etc/bench/bench.json; chmod 640 /etc/bench/bench.json

  # Firewall: nothing on the home network can be reached from here except DNS on the router.
  # The internet (the hub, Alpine's mirror) stays open. Nothing gets in except replies.
  GW=${GATEWAY:-$(ip -4 route | awk '/^default/ {print $3; exit}')}
  [ -n "$GW" ] || die "no default route: set GATEWAY in $ENV"
  cat > /etc/nftables.nft <<EOF
#!/usr/sbin/nft -f
flush ruleset
table inet bench {
  chain input {
    type filter hook input priority 0; policy drop;
    iif lo accept
    ct state established,related accept
    udp dport 68 accept                                  # DHCP replies
    icmp type echo-request limit rate 5/second accept
  }
  chain output {
    type filter hook output priority 0; policy accept;
    oif lo accept
    ct state established,related accept
    ip daddr $GW udp dport 53 accept                     # DNS on the router
    ip daddr $GW tcp dport 53 accept
    udp dport 67 accept                                  # DHCP renewals
    ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 100.64.0.0/10 } counter reject
    # IPv6: the home network's own prefix is global, so it can't be told apart by address. The bench
    # talks IPv4 only; neighbour discovery still works.
    meta nfproto ipv6 icmpv6 type { nd-router-solicit, nd-neighbor-solicit, nd-neighbor-advert } accept
    meta nfproto ipv6 counter reject
  }
}
EOF
  printf 'rules_file="/etc/nftables.nft"\n' > /etc/conf.d/nftables

  # As root, before the runner starts: a cgroup the runner owns, so each run gets a memory cap.
  command install -m 755 "$HERE/start.sh" /opt/bench/start.sh

  # The runner, as a service (start.sh checks the sandbox first).
  cat > /etc/init.d/bench-runner <<'EOF'
#!/sbin/openrc-run
description="agent-room test bench"
command=/opt/bench/start.sh
supervisor=supervise-daemon
respawn_delay=10
respawn_max=0
output_log=/var/log/bench-runner.log
error_log=/var/log/bench-runner.log
depend() { need net; after chronyd nftables; }
EOF
  chmod 755 /etc/init.d/bench-runner
  for s in nftables bench-runner; do rc-update add "$s" default >/dev/null; done
  grep -q container /proc/1/environ 2>/dev/null || rc-update add chronyd default >/dev/null
  rc-service nftables restart >/dev/null
  rc-service bench-runner restart
  status
}

status() {
  rc-service bench-runner status || true
  echo "--- /var/log/bench-runner.log"
  tail -n 12 /var/log/bench-runner.log 2>/dev/null
}

case "${1:-}" in
  install) shift; install "$@" ;;
  status) status ;;
  *) sed -n '2,12p' "$0"; exit 1 ;;
esac
