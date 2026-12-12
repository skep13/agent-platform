---
name: shortcut-log-check
description: Check an exported Shortcut run log for failures and slow steps.
category: iphone
---
Use when you export a Shortcut's run log and want to know what broke.

1. Find error lines: `grep -iE 'error|fail|exception' shortcut.log`.
2. Find slow steps: `grep -iE 'took [0-9]+(\.[0-9]+)?s' shortcut.log | sort -t' ' -k2 -rn | head`.
3. Count steps run vs completed: `grep -c 'step.*start' ` vs `grep -c 'step.*done'`.
4. A step that starts but never completes is where it hung.
5. Note the Shortcut name and version from the log header for reference.