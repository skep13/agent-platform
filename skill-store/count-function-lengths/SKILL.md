---
name: count-function-lengths
description: Roughly measure how long each function in a JavaScript file is.
category: code
---
Use when you want to spot very large functions that should be split up.

1. Print function start lines, then measure the gap between them:
   `grep -nE '^(export )?(async )?function |^  [a-zA-Z_$]+\(.*\) \{' file.js`
2. A simple brace-counting measure with awk:
   `awk '/function/{start=NR; depth=0} /{/{depth+=gsub(/{/,"")} /}/{depth-=gsub(/}/,"")} start && depth==0 {print start"-"NR": "NR-start+1" lines"; start=0}' file.js`
3. That is approximate (strings and comments with braces skew it); good enough for spotting giants.
4. For a real tool use `jsinspect` or a linter's complexity rule if available.