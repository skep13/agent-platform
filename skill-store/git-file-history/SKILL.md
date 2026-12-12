---
name: git-file-history
description: Show the commits that touched a given file, newest first.
category: git
---
Use when you want to know who changed a file and when, and why.

1. Commits touching a path: `git log --oneline -- <path>`.
2. With dates and authors: `git log --format='%ci %an %s' -- <path>`.
3. How many times it changed: `git log --oneline -- <path> | wc -l`.
4. When it was last changed: `git log -1 --format='%ci %an' -- <path>`.
5. For a folder, pass the folder path; git matches everything under it.