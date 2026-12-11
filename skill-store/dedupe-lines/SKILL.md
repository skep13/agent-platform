---
name: dedupe-lines
description: Remove duplicate lines from a file, keeping the first occurrence and the order.
category: files
---
Use when a list has repeated lines and you want each line once, in order.

1. Keep unique lines, order preserved:
   `awk '!seen[$0]++' input.txt > output.txt`
2. `sort -u` also dedupes but sorts alphabetically; use `awk` when order matters.
3. To see how many duplicates were removed:
   `echo $(( $(wc -l < input.txt) - $(wc -l < output.txt) ))`
4. Case-insensitive dedupe: `awk '!seen[tolower($0)]++' input.txt`.