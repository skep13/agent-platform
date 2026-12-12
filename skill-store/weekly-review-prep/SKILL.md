---
name: weekly-review-prep
description: Prepare a weekly review from a task log and calendar notes.
category: planning
---
Use when you do a weekly review and want the raw material gathered.

1. List what was done: `grep -iE 'done|completed|finished' week-log.txt`.
2. List what slipped: tasks with a past deadline and no "done": `grep -v done` past-deadline lines.
3. Count tasks completed vs planned: `grep -c done` vs total lines.
4. Pull next week's deadlines from the calendar export.
5. Write three sections: Done, Slipped, Next. Keep each to a few lines.