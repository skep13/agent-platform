---
name: task-priority-sort
description: Sort a task list by priority and deadline.
category: planning
---
Use when you have a task list and want to know what to do first.

1. Given tasks as `priority deadline title` (priority 1-3, deadline YYYY-MM-DD), sort by priority then deadline:
   `sort -t'|' -k1,1n -k2,2 tasks.txt`.
2. Highest priority (1) first; among equals, earliest deadline first.
3. Flag overdue: deadline before today. `today=$(date +%Y-%m-%d)`.
4. Separate "do today", "do this week", "later" by deadline distance.
5. Re-sort after any deadline changes; a task's urgency moves with the date.