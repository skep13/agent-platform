---
name: tidy-files
description: Sort, rename, move or clean up files and photos without losing any. Folders, duplicates, downloads, freeing space.
category: files
---
Use when files are to be moved, renamed or removed in number. A mistake here can't be seen until someone looks for the file.

1. **Look first.** Count the files, their kinds and sizes: `find . -type f | wc -l`, `du -sh -- * | sort -h`. Are there notes that say what is what?
2. **Learn how the owner names things** from the folders already sorted. Follow that, not a better idea of your own.
3. **Make the plan as a list: from, to.** For more than about twenty files, show the owner the rule and a few lines of it before you begin.
4. **Check the plan:** no two files get the same name, no target exists already, nothing is on it twice.
5. **Move with a script that refuses to overwrite.** Write each move to a log, so that all of it can be undone.
6. **Count again.** The same number of files, the same total size. Open one or two.

```python
import csv, pathlib, shutil
plan = list(csv.reader(open("plan.csv", newline="")))
ends = [b.lower() for _, b in plan]
assert len(set(ends)) == len(ends), "two files would get one name"
assert all(pathlib.Path(a).is_file() for a, _ in plan), "a file is missing"
assert not any(pathlib.Path(b).exists() for _, b in plan), "a target exists already"
for a, b in plan:
    pathlib.Path(b).parent.mkdir(parents=True, exist_ok=True)
    shutil.move(a, b)
    print(a, "->", b, file=open("moved.log", "a"))
```

## Know

- Macs and Windows see `Photo.jpg` and `photo.JPG` as one name. To change only capitals, go by a name in between.
- Names: quote them. They hold spaces, quotes and emoji. In names you choose, dates as 2026-04-03 sort by themselves.
- The date of a photo is inside it (`exiftool`, or `sips -g creation` on a Mac). The file's date changes when it is copied.
- Files that belong together stay together: `IMG_1.HEIC` with `IMG_1.MOV`, a project with its hidden files.
- Duplicates are files with the same content (`shasum -a 256`), not the same name or size.
- A folder with `.git`, an app's library, or a synced folder (iCloud, Dropbox) isn't loose files. Leave its inside alone. A move in a synced folder happens on every device.

## Removing

- Only what the owner said may go. "Clean up" means sort, not delete.
- To the bin, not `rm`: `trash` on a Mac, `gio trash` on Linux. No bin? Move them to a folder called `to-delete` and say so.
- To free space, list the largest first, with what they are, and let the owner choose.

Report: how many moved, how many left alone and why, where the log is and how to undo it.
