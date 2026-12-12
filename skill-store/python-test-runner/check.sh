#!/bin/sh
# Check for python-test-runner: discovery finds and runs tests, pass/fail exit codes right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p tests
cat > tests/test_math.py <<'EOF'
import unittest
class MathTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(1 + 1, 2)
EOF
cat > tests/test_bad.py <<'EOF'
import unittest
class BadTest(unittest.TestCase):
    def test_wrong(self):
        self.assertEqual(1 + 1, 3)
EOF

if python3 -m unittest discover -s tests -p 'test_math.py' > /dev/null 2>&1; then :; else echo "FAIL: passing test should exit 0"; exit 1; fi
if python3 -m unittest discover -s tests -p 'test_bad.py' > /dev/null 2>&1; then echo "FAIL: failing test should exit non-zero"; exit 1; fi
# Discovery over the whole folder runs both
if python3 -m unittest discover -s tests > /dev/null 2>&1; then echo "FAIL: folder with a bad test should exit non-zero"; exit 1; fi
echo "OK"