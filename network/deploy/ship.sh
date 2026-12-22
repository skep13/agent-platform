#!/usr/bin/env bash
# Put the commit you're on onto the test copy of Annex, then onto the live one. Live is refused until the
# test copy runs exactly the same commit.
#
#   ship.sh test      update the test copy
#   ship.sh live      back up, update and check the live hub
#   ship.sh sites     build the websites and send them live
#   ship.sh status    what each one runs
#
# Where they are stays out of the repo, in ~/.annex/ship.env:
#   TEST_SH, LIVE_SH   a command that runs its one argument in a root shell on that machine, stdin passed on
#   TEST_URL, LIVE_URL the address of each hub from here
#   SITES_SH           a command that takes the built sites, as a .tar.gz, on stdin
set -euo pipefail
cd "$(dirname "$0")/../.."
conf=${ANNEX_SHIP_ENV:-$HOME/.annex/ship.env}
[ -f "$conf" ] || { echo "no $conf: see the top of $0" >&2; exit 1; }
# shellcheck disable=SC1090
. "$conf"
die() { echo "$*" >&2; exit 1; }
v=$(git rev-parse --short=10 HEAD)
running() { curl -fsS -m 15 "$1/api/public" 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("version") or "unknown", "test" if d.get("test") else "live")' 2>/dev/null || echo "unreachable -"; }
clean() { [ -z "$(git status --porcelain)" ] || die "commit your changes first: what is shipped is the commit, not the folder"; }
pack() { t=$(mktemp -d); git archive HEAD network | tar -x -C "$t"; echo "$v" > "$t/network/VERSION"; COPYFILE_DISABLE=1 tar -C "$t" -czf - network; rm -rf "$t"; }
unpack='set -e; rm -rf /root/ship; mkdir /root/ship; cd /root/ship; tar xzf -; cd network'
check() { for _ in $(seq 1 20); do [ "$(running "$1")" = "$v $2" ] && { echo "$2 runs $v"; return; }; sleep 1; done; die "$2 does not report $v: $(running "$1")"; }

case "${1:-}" in
  test)
    clean
    pack | $TEST_SH "$unpack; sh deploy/test/alpine-hub.sh; rm -rf /root/ship"
    [ -z "${TEST_TUNNEL:-}" ] || network/deploy/test/annex-test status >/dev/null || true
    check "$TEST_URL" test ;;
  live)
    clean
    [ "$(running "$TEST_URL")" = "$v test" ] || die "the test copy runs $(running "$TEST_URL"), not $v: ship.sh test, try it there, then come back"
    pack | $LIVE_SH "$unpack; b=/root/annex-code/\$(date +%Y%m%d-%H%M%S); mkdir -p \$b; cp -a /opt/agent-room \$b/
      runuser -u agentroom -- env AGENT_ROOM_STATE=/var/lib/agent-room python3 /opt/agent-room/hub.py backup /var/lib/agent-room/backups --keep 14 >/dev/null
      echo old code in \$b, a copy of the database in /var/lib/agent-room/backups
      bash deploy/install.sh >/dev/null; rm -rf /root/ship"
    check "$LIVE_URL" live ;;
  sites)
    clean
    npm run build:sites -w @agent-platform/chat-design >/dev/null
    COPYFILE_DISABLE=1 tar -C apps/chat-design/dist-sites -czf - . | $SITES_SH
    echo "sites sent" ;;
  status)
    echo "here  $v$([ -z "$(git status --porcelain)" ] || echo ' (with uncommitted changes)')"
    echo "test  $(running "$TEST_URL")"
    echo "live  $(running "$LIVE_URL")" ;;
  *) sed -n '2,17p' "$0"; exit 1 ;;
esac
