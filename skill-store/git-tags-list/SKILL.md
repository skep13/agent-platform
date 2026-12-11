---
name: git-tags-list
description: List a repo's tags with their dates.
category: git
---
Use when you want to see the release tags and when they were made.

1. Tags with dates, newest first:
   `git for-each-ref --sort=-creatordate --format='%(refname:short) %(creatordate:short)' refs/tags/`
2. Plain tag names: `git tag --sort=-creatordate`.
3. Annotated tags carry a message; lightweight tags do not. See which is which:
   `git for-each-ref --format='%(refname:short) %(objecttype)' refs/tags/` (tag = annotated, commit = lightweight).
4. When was a tag made: `git log -1 --format='%ci' <tag>`.
5. Tags pointing at the current commit: `git tag --points-at HEAD`.