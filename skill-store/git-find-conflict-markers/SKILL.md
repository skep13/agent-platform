---
name: git-find-conflict-markers
description: Find leftover merge conflict markers committed into a repo.
category: git
---
Use when you suspect a merge was committed with <<<<<<< markers still in the files.

1. Search tracked files for markers:
   `git grep -nE '^(<{7}|={7}|>{7})( |$)'`
2. `git grep` searches tracked files only, so build output is excluded automatically.
3. To search the whole working tree including untracked: `grep -rnE '^(<{7}|>{7})' .`
4. Each hit is file:line. Open and fix by hand; never auto-pick a side.
5. After fixing, `git diff` to confirm the markers are gone.