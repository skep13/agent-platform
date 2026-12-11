---
name: generate-test-stub
description: Create a starter test file for a JavaScript module.
category: testing
---
Use when you have a module and want a test file to grow into.

1. Look at what the module exports first (see the list-exports skill).
2. Write a stub with the Node test runner:
   `cat > mymodule.test.js <<'EOF'\nimport { test } from 'node:test';\nimport assert from 'node:assert';\nimport { fnName } from './module.js';\n\ntest('fnName does the thing', () => {\n  // arrange\n  // act\n  assert.ok(true, 'replace with a real expectation');\n});\nEOF`
3. Replace `fnName` and the import path with the real ones.
4. Run it: `node --test mymodule.test.js`. It should pass (the assertion is a placeholder).
5. Add one test per exported function; keep each test to one behaviour.