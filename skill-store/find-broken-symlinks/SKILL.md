---
name: find-broken-symlinks
description: List symlinks that point to a file or directory that does not exist.
category: files
---
Use when links in a folder have gone stale and you want to find and clean them.

1. List broken symlinks:
   `find . -type l ! -exec test -e {} \; -print`
2. `-type l` is a symlink; `! -exec test -e {} \;` keeps only those whose target is missing.
3. To remove them after reviewing: `find . -type l ! -exec test -e {} \; -delete`.
4. Print where each broken link points: `find . -type l ! -exec test -e {} \; -exec ls -l {} +`.