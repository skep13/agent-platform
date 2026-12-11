---
name: habit-streak-check
description: Check a habit log for the current streak and broken days.
category: planning
---
Use when you track a daily habit and want to know your streak.

1. Given one line per day done (`2026-12-01 done`), find the current streak: consecutive days ending today or yesterday.
2. `sort` the dates, then walk backwards counting consecutive days.
3. A gap breaks the streak; note the longest gap.
4. Total days done: `grep -c done habit.log`.
5. Streak motivation: the current streak is what you protect; the longest shows your ceiling.