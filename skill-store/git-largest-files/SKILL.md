---
name: git-largest-files
description: Find the biggest files in a repo's history, not just the working tree.
category: git
---
Use when a repo is huge and you want to know which blobs bloated it.

1. Biggest blobs ever committed:
   `git rev-list --objects --all | git cat-file --batch-check='%(objecttype) %(objectname) %(objectsize) %(rest)' | awk '$1=="blob"{print $3, $4}' | sort -rn | head -20`
2. That prints size in bytes then path. Sizes are raw bytes; divide by 1048576 for MB.
3. To see sizes human readable, pipe through `numfmt --to=iec` if available.
4. The biggest current file is simpler: `git ls-files | xargs du -h | sort -rh | head`.
5. Removing a big file from history needs `git filter-repo`; ask before rewriting history.