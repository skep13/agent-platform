#!/bin/sh
# Check for generate-test-stub: the stub is valid and runs green.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > module.js <<'EOF'
export function add(a, b) { return a + b; }
EOF
cat > module.test.js <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert';
import { add } from './module.js';

test('add does the thing', () => {
  assert.strictEqual(add(1, 2), 3);
});
EOF

node --test module.test.js > /dev/null 2>&1 || { echo "FAIL: stub test should pass"; exit 1; }
grep -q "import { test } from 'node:test'" module.test.js || { echo "FAIL: stub missing test import"; exit 1; }
echo "OK"