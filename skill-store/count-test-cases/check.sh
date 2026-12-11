#!/bin/sh
# Check for count-test-cases: JS and Python test counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > a.test.js <<'EOF'
test('one', () => {});
it('two', () => {});
EOF
cat > test_b.py <<'EOF'
def test_alpha(): pass
def test_beta(): pass
EOF

JS=$(grep -rE '^\s*(it|test)\(' --include='*.test.js' . | wc -l | tr -d ' ')
[ "$JS" = "2" ] || { echo "FAIL: expected 2 JS tests, got $JS"; exit 1; }
PY=$(grep -r 'def test_' --include='test_*.py' . | wc -l | tr -d ' ')
[ "$PY" = "2" ] || { echo "FAIL: expected 2 Python tests, got $PY"; exit 1; }
PERFILE=$(grep -rcE '^\s*(it|test)\(' --include='*.test.js' . | grep 'a.test.js')
echo "$PERFILE" | grep -q ':2' || { echo "FAIL: per-file count wrong: $PERFILE"; exit 1; }
echo "OK"