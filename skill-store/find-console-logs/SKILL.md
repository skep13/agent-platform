---
name: find-console-logs
description: Find console.log and friends left in JavaScript or TypeScript source.
category: code
---
Use when you want to catch debug logging before shipping code.

1. Find console calls:
   `grep -rnE 'console\.(log|debug|info|warn|error)' --include='*.js' --include='*.ts' --include='*.tsx' .`
2. To only find plain `console.log`: `grep -rn 'console\.log' --include='*.js' --include='*.ts' .`
3. Count them: append `| wc -l`.
4. Exclude tests and build output: `--exclude='*.test.*' --exclude-dir=node_modules --exclude-dir=dist`.
5. `console.error` and `console.warn` are often intentional; list them separately if so.