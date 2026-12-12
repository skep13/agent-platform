#!/bin/sh
# Check for find-skipped-tests: skip/only markers found, clean files not flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > a.test.js <<'EOF'
test.skip('later', () => {});
test.only('now', () => {});
EOF
cat > b.test.js <<'EOF'
test('clean', () => {});
EOF
cat > test_c.py <<'EOF'
import unittest
@unittest.skip("wip")
class C(unittest.TestCase):
    pass
EOF

OUT=$(grep -rnE '\.(skip|only)\(|\b(xit|xdescribe|fdescribe|fit)\(' --include='*.test.js' .)
echo "$OUT" | grep -q 'a.test.js' || { echo "FAIL: a.test.js missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'b.test.js' && { echo "FAIL: b.test.js is clean"; exit 1; }
PY=$(grep -rnE '@unittest.skip|@pytest.mark.skip|skipIf|skipUnless' --include='*.py' .)
echo "$PY" | grep -q 'test_c.py' || { echo "FAIL: python skip missing: $PY"; exit 1; }
echo "OK"