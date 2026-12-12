---
name: find-long-lines
description: List lines longer than N characters in a file or folder.
category: code
---
Use when you want to find wrapped-or-unwrapped long lines, e.g. over 120 characters.

1. Lines over 120 chars in one file:
   `awk 'length > 120 {print FILENAME":"FNR": "length" chars"}' file.js`
2. Across a folder:
   `find . -type f \( -name '*.js' -o -name '*.ts' \) -exec awk 'length > 120 {print FILENAME":"FNR": "length}' {} +`
3. To only get the count: `awk 'length > 120' file.js | wc -l`.
4. To see the longest line: `awk '{if(length>m){m=length; l=$0}} END{print m": "l}' file.js`.
5. Minified files are one huge line; exclude them with `--exclude='*.min.js'`.