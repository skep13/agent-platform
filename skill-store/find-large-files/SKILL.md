---
name: find-large-files
description: List the biggest files under a folder, largest first.
category: files
---
Use when a disk is filling up and you want to know which files are the biggest.

1. List sizes and sort, largest first (human readable):
   `find . -type f -exec du -h {} + | sort -rh | head -20`
2. To only see files over a size, e.g. 10 MB:
   `find . -type f -size +10M -exec du -h {} + | sort -rh`
3. For exact byte sizes instead of rounded: `find . -type f -exec du -b {} + | sort -rn | head -20`.
4. `sort -rh` needs GNU sort; on macOS use `sort -h` only if available, otherwise
   `find . -type f -exec ls -l {} + | sort -k5 -rn | head -20` (column 5 is bytes).