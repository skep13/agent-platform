---
name: flatten-directory-tree
description: Copy a nested folder tree into one flat folder, renaming name collisions.
category: files
---
Use when you need every file from a tree in a single directory, e.g. to attach or scan them.

1. Create the target and copy, keeping the lowest path depth on a tie:
   `mkdir -p flat && find . -type f -exec cp -n {} flat/ \;`
   `-n` means "do not overwrite", so the first file with a name wins.
2. To rename collisions instead of skipping, use a loop:
   `find . -type f | while read f; do b=$(basename "$f"); d=flat; n=1; while [ -e "$d/$b" ]; do n=$((n+1)); b="${basename%.*}-$n.${basename##*.}"; done; cp "$f" "$d/$b"; done`
3. Check nothing was lost: compare `find . -type f | wc -l` with `ls flat | wc -l`.
4. Exclude the target folder itself from the find to avoid copying into itself.