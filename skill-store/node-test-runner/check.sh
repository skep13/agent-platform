#!/bin/sh
# Check for node-test-runner: a passing suite exits 0, a failing one exits non-zero.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > pass.test.js <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert';
test('adds', () => { assert.strictEqual(1 + 1, 2); });
EOF
cat > fail.test.js <<'EOF'
import { test } from 'node:test';
import assert from 'node:assert';
test('wrong', () => { assert.strictEqual(1 + 1, 3); });
EOF

if node --test pass.test.js > /dev/null 2>&1; then :; else echo "FAIL: passing suite should exit 0"; exit 1; fi
if node --test fail.test.js > /dev/null 2>&1; then echo "FAIL: failing suite should exit non-zero"; exit 1; fi
echo "OK"