#!/bin/sh
# Check for checksum-manifest: manifest verifies on unchanged files, fails on a changed one.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'hello\n' > a.txt
printf 'world\n' > b.txt

find . -type f ! -name MANIFEST.sha256 -exec shasum -a 256 {} + | sort -k2 > MANIFEST.sha256
shasum -a 256 -c MANIFEST.sha256 --quiet || { echo "FAIL: verify failed on unchanged files"; exit 1; }

printf 'changed\n' > a.txt
if shasum -a 256 -c MANIFEST.sha256 --quiet 2>/dev/null; then
  echo "FAIL: verify should fail after a file changed"; exit 1
fi
echo "OK"