---
name: git-diff-stat
description: Show the diff stat between two refs — which files changed and by how much.
category: git
---
Use when you want a quick summary of what changed between two commits or branches.

1. Stat between two refs: `git diff --stat main..feature`.
2. Names only: `git diff --name-only main..feature`.
3. Names with status (A/M/D): `git diff --name-status main..feature`.
4. Commits on feature not on main: `git log --oneline main..feature`.
5. Total lines changed: `git diff --shortstat main..feature`.