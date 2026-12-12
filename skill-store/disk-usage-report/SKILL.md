---
name: disk-usage-report
description: Report disk usage of a folder, largest items first.
category: homelab
---
Use when you want to know what is filling up a disk or folder.

1. Total usage of a folder: `du -sh <folder>`.
2. Per subfolder, sorted largest first: `du -sh <folder>/* | sort -rh | head -20`.
3. Whole disk: `df -h` (macOS/Linux); look at the "Use%" column.
4. `du -sh` gives a human-readable total; `du -sk` gives KB for sorting.
5. `sort -rh` sorts human sizes (K/M/G); without `-h` it sorts alphabetically and lies.