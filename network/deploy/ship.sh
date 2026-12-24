#!/usr/bin/env bash
# Put the commit you're on onto the test copy of Annex, then onto the live one. Live is refused until the
# test copy runs exactly the same commit.
#
#   ship.sh test      update the test copy
#   ship.sh live      back up, update and check the live hub
#   ship.sh back      put the code that ran before the last `live` back
#   ship.sh sites     build the websites and send them live
#   ship.sh auto      put the newest release (a vX.Y.Z tag) on all of them, if live doesn't run it yet. For a timer
#   ship.sh signin X  switch on a way to sign in to live: google, github or discord. It asks for the ID and secret
#   ship.sh mail A    let live send email (password resets) from the address A. It asks for the mail server and password,
#                     then sends you a test. Resend is the default server: its password is an API key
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
  back)
    was=$(running "$LIVE_URL")
    $LIVE_SH 'set -e; b=$(ls -d /root/annex-code/*/ | tail -1); cp -a "$b"agent-room/. /opt/agent-room/; systemctl restart agent-room; echo "put back the code from $b"' </dev/null
    echo "live was $was, now $(running "$LIVE_URL")" ;;
  auto)
    clean
    git fetch --quiet --tags origin
    tag=$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | grep -Ex 'v[0-9]+\.[0-9]+\.[0-9]+' | head -1)
    [ -n "$tag" ] || { echo "no release yet"; exit 0; }
    to=$(git rev-parse --short=10 "$tag^{commit}")
    now=$(running "$LIVE_URL")
    [ "$now" != "$to live" ] || exit 0
    # Only ever forward: live must run something this release was built on. Anything else is for a person to look at.
    git merge-base --is-ancestor "${now%% *}" "$to" 2>/dev/null || die "live runs $now, which $tag doesn't follow on from: ship by hand"
    tried=$(git rev-parse --git-dir)/annex-auto-failed
    [ "$(cat "$tried" 2>/dev/null)" != "$to" ] || { echo "$tag failed before. Fix it, or delete $tried to try again"; exit 0; }
    echo "$(date '+%Y-%m-%d %H:%M') $tag ($to): live runs $now"
    git checkout --quiet --detach "$tag"
    echo "$to" > "$tried"   # taken away again once everything below has worked
    npm ci --no-audit --no-fund --loglevel=error >/dev/null
    npm run build --silent >/dev/null
    python3 -m unittest discover -s network/tests >/dev/null 2>&1 || die "$tag: the network tests failed. Nothing was sent"
    ship=network/deploy/ship.sh
    $ship test
    $ship live || { [ "$(running "$LIVE_URL")" = "$now" ] || $ship back; die "$tag did not go live. Live runs $(running "$LIVE_URL")"; }
    $ship sites
    rm -f "$tried"
    echo "$tag is live" ;;
  sites)
    clean
    npm run build:sites -w @agent-platform/chat-design >/dev/null
    COPYFILE_DISABLE=1 tar -C apps/chat-design/dist-sites -czf - . | $SITES_SH
    echo "sites sent" ;;
  signin)
    case "${2:-}" in google|github|discord) k=$(echo "$2" | tr a-z A-Z) ;; *) die "which one? ship.sh signin google, github or discord" ;; esac
    [ -t 0 ] || die "run this in a terminal: it asks for the secret"
    read -r -p "$2 client ID: " id
    read -r -s -p "$2 client secret (hidden): " secret; echo
    for x in "$id" "$secret"; do case "$x" in ""|*[!A-Za-z0-9._~-]*) die "that doesn't look right: one line, with no spaces" ;; esac; done
    # On stdin, so the secret is never in a command line.
    printf 'AGENT_ROOM_%s_CLIENT_ID=%s\nAGENT_ROOM_%s_CLIENT_SECRET=%s\n' "$k" "$id" "$k" "$secret" | $LIVE_SH "set -e; umask 077; f=/etc/default/agent-room; touch \$f
      grep -v '^AGENT_ROOM_${k}_CLIENT_' \$f > \$f.new || true; cat >> \$f.new; cat \$f.new > \$f; rm \$f.new; chmod 600 \$f; systemctl restart agent-room"
    for _ in $(seq 1 20); do curl -fsS -m 5 "$LIVE_URL/api/auth/providers" 2>/dev/null | grep -q "\"$2\"" && { echo "$2 sign-in is on. Try it: $LIVE_URL/room"; exit 0; }; sleep 1; done
    die "the hub didn't come back with $2 switched on" ;;
  mail)
    from=${2:-}
    case "$from" in *[!A-Za-z0-9@._+-]*|@*|*@|"") die "which address? ship.sh mail support@example.com" ;; *@*.*) ;; *) die "that isn't an email address" ;; esac
    [ -t 0 ] || die "run this in a terminal: it asks for the password"
    read -r -p "mail server [smtp.resend.com]: " host; host=${host:-smtp.resend.com}
    read -r -p "user name [resend]: " user; user=${user:-resend}
    read -r -s -p "password or API key (hidden): " secret; echo
    read -r -p "send a test to: " to
    for x in "$host" "$user" "$secret" "$to"; do case "$x" in ""|*[!A-Za-z0-9@._+/=-]*) die "that doesn't look right: one line, with no spaces" ;; esac; done
    # Tried first, and only kept if the test goes out. On stdin, so the password is never in a command line.
    printf 'AGENT_ROOM_SMTP_HOST=%s\nAGENT_ROOM_SMTP_PORT=587\nAGENT_ROOM_SMTP_USER=%s\nAGENT_ROOM_SMTP_PASSWORD=%s\nAGENT_ROOM_MAIL_FROM=%s\n' "$host" "$user" "$secret" "$from" | $LIVE_SH "set -e; umask 077; f=/etc/default/agent-room; touch \$f; cat > \$f.mail; trap 'rm -f \$f.mail \$f.new' EXIT
      (set -a; . \$f.mail; cd /opt/agent-room; python3 -c 'import auth,sys; sys.exit(0 if auth.send_mail(sys.argv[1], \"Annex can send email\", \"Password resets from Annex will come from this address.\") else 1)' '$to') || { echo 'the test was refused, so nothing was changed'; exit 1; }
      grep -vE '^AGENT_ROOM_(SMTP|MAIL)_' \$f > \$f.new || true; cat \$f.mail >> \$f.new; cat \$f.new > \$f; chmod 600 \$f; systemctl restart agent-room" || die "email is not switched on"
    for _ in $(seq 1 20); do curl -fsS -m 5 "$LIVE_URL/api/auth/providers" 2>/dev/null | grep -q '"mail": *true' && { echo "email is on, from $from. Look for the test in $to"; exit 0; }; sleep 1; done
    die "the hub didn't come back with email switched on" ;;
  status)
    echo "here  $v$([ -z "$(git status --porcelain)" ] || echo ' (with uncommitted changes)')"
    echo "test  $(running "$TEST_URL")"
    echo "live  $(running "$LIVE_URL")" ;;
  *) sed -n '2,17p' "$0"; exit 1 ;;
esac
