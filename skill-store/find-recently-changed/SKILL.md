---
name: find-recently-changed
description: List files modified in the last N days under a folder.
category: files
---
Use when you want to see what changed recently, e.g. the last week.

1. Files modified in the last 7 days, newest first:
   `find . -type f -mtime -7 -exec ls -lt {} + | head -40`
2. `-mtime -7` means "modified less than 7 days ago". Use `-mtime -1` for the last day.
3. For minutes instead of days: `-mmin -60` (last hour), `-mmin -1440` (last day).
4. To only list names: `find . -type f -mtime -7`.