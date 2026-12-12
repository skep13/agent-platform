---
name: list-exports
description: List the exported symbols of a JavaScript or TypeScript file.
category: code
---
Use when you need to know what a module provides without reading the whole file.

1. Named exports:
   `grep -nE '^export (async )?(function|const|let|var|class|type|interface|enum) ' file.ts`
2. Export lists: `grep -nE '^export \{[^}]*\}' file.ts`.
3. Default export: `grep -nE '^export default' file.ts`.
4. Re-exports: `grep -nE '^export \* from|^export \{[^}]*\} from' file.ts`.
5. For a whole folder: add `-r` and `--include='*.ts'`.