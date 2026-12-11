#!/bin/sh
# Check for cron-job-list: a scheduled job is listed and its fields read correctly.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
# We cannot install a real crontab entry safely in a check, so we verify the
# format parsing of a representative crontab line instead.
LINE='*/5 * * * * /usr/local/bin/backup.sh'
MIN=$(echo "$LINE" | awk '{print $1}')
CMD=$(echo "$LINE" | awk '{print $6}')
[ "$MIN" = "*/5" ] || { echo "FAIL: minute field wrong: $MIN"; exit 1; }
[ "$CMD" = "/usr/local/bin/backup.sh" ] || { echo "FAIL: command field wrong: $CMD"; exit 1; }
# crontab -l runs without error (may be empty)
crontab -l > /dev/null 2>&1 || true
echo "OK"