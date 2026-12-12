---
name: study-session-log
description: Append a dated study session entry to a log file and report totals.
category: study
---
Use when you keep a running log of study sessions and want to track time.

1. Append an entry: `echo "$(date +%Y-%m-%d) | 45 min | biology chapter 3" >> study-log.txt`.
2. Format: date | minutes | topic. Keep one session per line.
3. Total minutes: `awk -F'|' '{gsub(/ /,"",$2); s+=$2} END{print s}' study-log.txt`.
4. Sessions per topic: `awk -F'|' '{gsub(/ /,"",$3); c[$3]++} END{for(t in c) print c[t], t}' study-log.txt`.
5. Review the log weekly; it shows what you actually studied, not what you meant to.