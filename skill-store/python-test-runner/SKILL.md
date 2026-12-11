---
name: python-test-runner
description: Run Python unittest discovery over a folder.
category: testing
---
Use when a project uses Python's built-in unittest and you want to run its tests.

1. From the project root: `python3 -m unittest discover -s <folder> -p 'test_*.py'`.
2. `-s` is the start directory, `-p` the filename pattern (default `test*.py`).
3. Run one file: `python3 -m unittest <folder>.<module>` or `python3 -m unittest test_thing.ThingTestCase.test_name`.
4. Verbose output: add `-v`.
5. Exit code 0 when all pass; use it in scripts. pytest, if installed, is an alternative: `python3 -m pytest <folder>`.