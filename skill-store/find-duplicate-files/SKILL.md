---
name: find-duplicate-files
description: Find groups of files with identical content by hashing them.
category: files
---
Use when a folder has copies of the same file under different names and you want the duplicates.

1. Hash every file and group by hash:
   `find . -type f -exec shasum -a 256 {} + | sort`
2. Identical files share a hash. List the groups that appear more than once:
   `find . -type f -exec shasum -a 256 {} + | sort | awk '{print $1}' | uniq -d`
3. For each duplicated hash, show the files that share it:
   `find . -type f -exec shasum -a 256 {} + | sort | grep "^<hash>"`
4. Empty files all hash the same; ignore that hash if it is not interesting:
   the sha256 of an empty file starts `e3b0c442`.