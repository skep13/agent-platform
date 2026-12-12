---
name: count-test-cases
description: Count the test cases in a folder of JS or Python test files.
category: testing
---
Use when you want to know how many tests a suite has, per file.

1. JS (describe/it/test):
   `grep -rcE '^\s*(it|test)\(' --include='*.test.js' --include='*.test.ts' .`
   (`-c` prints a per-file count.)
2. Python (def test_): `grep -rc 'def test_' --include='test_*.py' .`
3. Total JS tests: `grep -rE '^\s*(it|test)\(' --include='*.test.js' . | wc -l`.
4. Total Python tests: `grep -r 'def test_' --include='test_*.py' . | wc -l`.
5. Skipped ones are counted too; subtract `.skip` and `xit` if you want only active tests.