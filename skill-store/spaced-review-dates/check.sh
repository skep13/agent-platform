#!/bin/sh
# Check for spaced-review-dates: the five review dates are computed from today.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > review.py <<'EOF'
from datetime import date, timedelta
start = date.today()
intervals = [1, 3, 7, 14, 30]
for i in intervals:
    print((start + timedelta(days=i)).isoformat())
EOF

OUT=$(python3 review.py)
COUNT=$(echo "$OUT" | grep -c .)
[ "$COUNT" = "5" ] || { echo "FAIL: expected 5 dates, got $COUNT"; exit 1; }
TODAY=$(date +%Y-%m-%d)
FIRST=$(echo "$OUT" | head -1)
# First review is tomorrow
EXPECTED=$(python3 -c "from datetime import date,timedelta; print((date.today()+timedelta(days=1)).isoformat())")
[ "$FIRST" = "$EXPECTED" ] || { echo "FAIL: first review should be $EXPECTED, got $FIRST"; exit 1; }
echo "OK"