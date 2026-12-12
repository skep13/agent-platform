---
name: count-lines-in-folder
description: Count lines per file and the grand total for a folder of text files.
category: files
---
Use when you need to know how big a folder of text files is, per file and in total.

1. From the folder, list every file with its line count, smallest first:
   `find . -type f \( -name '*.txt' -o -name '*.md' -o -name '*.csv' -o -name '*.log' \) -exec wc -l {} + | sort -n`
2. The last line of that output is the `total`. Read it off.
3. To count every file type instead, drop the `-name` filters and use `-exec wc -l {} +`.
4. To get just the grand total as one number: `find . -type f -exec cat {} + | wc -l`.