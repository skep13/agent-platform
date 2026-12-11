---
name: git-branch-summary
description: List a repo's branches with the date and subject of their last commit.
category: git
---
Use when you want to see which branches exist and how fresh each one is.

1. From the repo root:
   `git for-each-ref --sort=-committerdate refs/heads/ --format='%(refname:short) %(committerdate:short) %(subject)'`
2. That sorts newest branch first. Add `refs/remotes/` to the ref list for remote branches too.
3. To see only local branch names: `git branch --format='%(refname:short)'`.
4. Which branch you are on: `git branch --show-current`.
5. Branches with unmerged work: `git branch --no-merged main`.