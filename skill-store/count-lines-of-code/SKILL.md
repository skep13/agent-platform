---
name: count-lines-of-code
description: Count lines of code by file extension, ignoring blank lines.
category: code
---
Use when you want to know the size of a codebase in real lines, not raw lines.

1. Count non-blank lines per extension:
   `find . -type f \( -name '*.js' -o -name '*.ts' -o -name '*.py' \) -exec grep -cv '^\s*$' {} + | sort`
   (grep -c counts matching lines; -v inverts to non-blank; the per-file counts are printed.)
2. For a single grand total of non-blank lines:
   `find . -type f -name '*.ts' -exec cat {} + | grep -cv '^\s*$'`
3. Exclude node_modules and dist: add `-not -path '*/node_modules/*' -not -path '*/dist/*'`.
4. For a true LOC tool (comments excluded) use `tokei` or `cloc` if installed; otherwise
   `grep -cv '^\s*$'` is a good rough measure.