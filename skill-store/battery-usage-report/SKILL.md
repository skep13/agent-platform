---
name: battery-usage-report
description: Report battery drain per app from an exported battery log.
category: iphone
---
Use when you export battery usage and want to know what drains the most.

1. Find the per-app drain lines: `grep -iE 'battery|drain|%' battery.log`.
2. Extract app name and percent: `grep -oE '[A-Za-z]+ [0-9]+%' battery.log`.
3. Sort by percent descending: `sort -t'%' -k1 -rn` or sort the numeric column.
4. Background vs foreground: note which apps drain in background (they may be misbehaving).
5. The top drainer is your first suspect; check if it is expected (maps, music) or not.