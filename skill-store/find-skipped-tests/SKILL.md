---
name: find-skipped-tests
description: Find skipped or focused tests left behind in a codebase.
category: testing
---
Use when CI is green but you suspect tests were skipped or a `.only` was left in.

1. JS skips and focuses:
   `grep -rnE '\.(skip|only)\(|\b(xit|xdescribe|fdescribe|fit)\(' --include='*.test.js' --include='*.test.ts' .`
2. Python skips: `grep -rnE '@unittest.skip|@pytest.mark.skip|skipIf|skipUnless' --include='*.py' .`
3. Each hit is file:line. A leftover `.only` is the dangerous one — it silences every other test.
4. Count them: append `| wc -l`.
5. Fix by removing the modifier, not the test.