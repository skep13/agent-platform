---
name: list-unique-extensions
description: List the distinct file extensions in a folder with how many files each.
category: files
---
Use when you want to know what kinds of files a folder holds.

1. Count files per extension:
   `find . -type f | sed 's/.*\.//' | sort | uniq -c | sort -rn`
2. Files with no dot are counted under their whole name; filter those out with
   `find . -type f -name '*.*'` first if you only want real extensions.
3. To list just the distinct extensions without counts:
   `find . -type f -name '*.*' | sed 's/.*\.//' | sort -u`.
4. Case matters: `.JPG` and `.jpg` count separately. Lower-case first with
   `tr 'A-Z' 'a-z'` if you want them together.