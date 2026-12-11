---
name: git-stash-list
description: List a repo's stashes with when they were made and what they touch.
category: git
---
Use when you have stashed work and want to remember what is in each stash.

1. List stashes with dates: `git stash list --date=short --format='%gd %ci %gs'`.
2. Plain list: `git stash list`. Each line is `stash@{n}: <message>`.
3. What a stash changed: `git stash show stash@{n}` (stat) or `git stash show -p stash@{n}` (patch).
4. How many stashes: `git stash list | wc -l`.
5. Apply without removing: `git stash apply stash@{n}`; remove with `git stash drop stash@{n}`.