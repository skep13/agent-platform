---
name: git-commit-counts
description: Count commits per author in a repo.
category: git
---
Use when you want to know who has committed what to a repository.

1. Counts per author, most first:
   `git shortlog -sn --all`
2. `--all` covers every branch; drop it for the current branch only.
3. For a date range: `git shortlog -sn --since=2026-01-01 --until=2026-12-31`.
4. Total commits: `git rev-list --count --all`.
5. Commits in the last week: `git rev-list --count --all --since=1.week`.