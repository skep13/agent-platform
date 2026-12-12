---
name: deadline-countdown
description: Report days remaining until each deadline in a list.
category: planning
---
Use when you want to know how long you have for upcoming deadlines.

1. Given `deadline title` lines, compute days from today: `days=$(( (deadline_epoch - today_epoch) / 86400 ))`.
2. Get epoch days: `date -j -f "%Y-%m-%d" "$d" +%s` (macOS) or `date -d "$d" +%s` (Linux).
3. Negative days means overdue.
4. Sort by days remaining so the nearest deadline is first.
5. Flag anything under 3 days as "urgent".