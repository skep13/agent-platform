---
name: node-test-runner
description: Run the Node built-in test runner over a folder of test files.
category: testing
---
Use when a project uses `node --test` and you want to run its tests.

1. Run all test files in a folder: `node --test <folder>/` (Node 18+).
2. Run specific files: `node --test a.test.js b.test.js`.
3. Watch mode: `node --test --watch <folder>/`.
4. Only files matching `*.test.js`, `*-test.js`, `test-*.js` or under `test/` are picked up
   by default; name yours accordingly.
5. Exit code is 0 when all pass, non-zero when any fail — safe to use in scripts.