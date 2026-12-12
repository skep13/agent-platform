---
name: spaced-review-dates
description: Print the next review dates for a set of items using spaced repetition.
category: study
---
Use when you want to schedule reviews of items at growing intervals.

1. A simple schedule is 1, 3, 7, 14, 30 days after first learning. Write review.py:
   `import sys
from datetime import date, timedelta
start=date.today()
intervals=[1,3,7,14,30]
for i in intervals:
    print((start+timedelta(days=i)).isoformat())`
2. Run: `python3 review.py` prints the five upcoming review dates.
3. For per-item tracking, store each item's last-review date and add the next interval.
4. If you get an item wrong, reset its interval to the start.
5. Anki does this automatically; this is for a plain-text schedule.