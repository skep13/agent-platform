---
name: git-first-commit-date
description: Find when a repository started — the date of its first commit.
category: git
---
Use when you want to know the age of a project or its first commit date.

1. First commit (oldest) date and subject:
   `git log --reverse --format='%ci %s' | head -1`
2. `--reverse` flips to oldest-first; `head -1` takes the first.
3. Only the date: `git log --reverse --format='%ci' | head -1`.
4. Days since the first commit:
   `echo $(( ( $(date +%s) - $(date -j -f '%Y-%m-%d' "$(git log --reverse --format='%cd' --date=short | head -1)" +%s) ) / 86400 ))` (macOS `date -j`).
5. On Linux use `date -d` instead of `date -j -f`.