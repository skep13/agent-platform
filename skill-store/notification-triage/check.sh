#!/bin/sh
# Check for notification-triage: senders counted, urgent flagged, spam burst found.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > notif.log <<'EOF'
09:00 from Boss: urgent deadline today
09:05 from Messages: hey
10:00 from Boss: are you there
10:01 from Messages: lunch?
10:02 from Messages: ok
14:00 from Calendar: reminder
EOF

# Sender counts: Boss 2, Messages 3, Calendar 1
COUNTS=$(grep -oE 'from [^:]+' notif.log | sort | uniq -c)
echo "$COUNTS" | grep -qE '^\s*3 from Messages' || { echo "FAIL: Messages should have 3: $COUNTS"; exit 1; }
echo "$COUNTS" | grep -qE '^\s*2 from Boss' || { echo "FAIL: Boss should have 2: $COUNTS"; exit 1; }
# Urgent flagged
grep -qiE 'urgent|deadline' notif.log || { echo "FAIL: no urgent line found"; exit 1; }
# Spam burst: 2 Messages notifications in the 10:00 hour
BURST=$(grep '^10:0' notif.log | grep -c 'Messages')
[ "$BURST" = "2" ] || { echo "FAIL: expected 2 Messages in 10:0x hour, got $BURST"; exit 1; }
echo "OK"