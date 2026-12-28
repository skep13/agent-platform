---
name: tidy-files
description: Sort, rename, move or clean up files and photos without losing any. Folders, duplicates, downloads, freeing space.
category: files
---
Use when files are to be moved, renamed or removed in number. A mistake here can't be seen until someone looks for the file.

1. **Look first.** Count the files, their kinds and sizes: `find . -type f | wc -l`, `du -sh -- * | sort -h`. Are there notes that say what is what?
2. **Learn how the owner names things** from the folders already sorted. Follow that, not a better idea of your own.
3. **Make the plan as a list: from, to.** For more than about twenty files, show the owner the rule and a few lines of it before you begin.
4. **Check the plan:** no two files get the same name, nothing is on it twice, and a target that exists is itself about to move.
5. **Move with a script that refuses to overwrite.** Write each move to a log, so that all of it can be undone. Keep the plan and the log out of the folders you tidy, in a temporary folder: the owner asked for tidy files, not for more of them.
6. **Count again.** The same number of files, the same total size. Open one or two.

```python
import csv, pathlib, sys
work = pathlib.Path(sys.argv[1])  # a temporary folder: plan.csv is in it, and the log goes there
plan = [(pathlib.Path(a), pathlib.Path(b)) for a, b in csv.reader(open(work / "plan.csv", newline=""))]
olds, ends = {str(a).lower() for a, _ in plan}, [str(b).lower() for _, b in plan]
assert len(olds) == len(plan) and len(set(ends)) == len(ends), "a file is on it twice, or two get one name"
assert all(a.is_file() for a, _ in plan), "a file is missing"
assert not any(b.exists() and str(b).lower() not in olds for _, b in plan), "a target exists already"
assert not any(a.with_name(f".moving-{n}").exists() for n, (a, _) in enumerate(plan)), "an earlier run stopped halfway: see moved.log"
with open(work / "moved.log", "a") as log:
    for n, (a, b) in enumerate(plan):  # first to names in between, so that files can swap names
        a.rename(a.with_name(f".moving-{n}"))
        print(a, "->", b, file=log, flush=True)
    for n, (a, b) in enumerate(plan):
        b.parent.mkdir(parents=True, exist_ok=True)
        a.with_name(f".moving-{n}").rename(b)
```

## Know

- Macs and Windows see `Photo.jpg` and `photo.JPG` as one name. To change only capitals, go by a name in between, as the script does.
- Names: quote them. They hold spaces, quotes and emoji. In names you choose, dates as 2026-04-03 sort by themselves.
- The date of a photo is inside it (`exiftool`, or `sips -g creation` on a Mac). The file's date changes when it is copied.
- Files that belong together stay together: `IMG_1.HEIC` with `IMG_1.MOV`, a project with its hidden files.
- Duplicates are files with the same content (`shasum -a 256`), not the same name or size.
- A folder with `.git`, an app's library, or a synced folder (iCloud, Dropbox) isn't loose files. Leave its inside alone. A move in a synced folder happens on every device.

## Removing

- Only what the owner said may go. "Clean up" means sort, not delete.
- To the bin, not `rm`: `trash` on a Mac, `gio trash` on Linux. No bin? Move them to a folder called `to-delete` and say so.
- To free space, list the largest first, with what they are, and let the owner choose.

The script works in one disk. To another disk, copy, compare, and only then remove.

Report: how many moved, how many left alone and why, where the log is and how to undo it.
