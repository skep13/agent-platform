---
name: find-todos
description: List TODO, FIXME and HACK comments with file and line number.
category: code
---
Use when you want the open work items hidden in code comments.

1. Find them:
   `grep -rnE '(TODO|FIXME|HACK|XXX)' --include='*.js' --include='*.ts' --include='*.py' .`
2. `-r` recursive, `-n` line numbers, `-E` extended regex.
3. To count them: append `| wc -l`.
4. To only see the comments (not the whole line), add `-o`.
5. Exclude build output: `-not -path '*/node_modules/*'` with find, or `--exclude-dir=node_modules` with grep.