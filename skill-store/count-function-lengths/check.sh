#!/bin/sh
# Check for count-function-lengths: a short and a long function are measured.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > a.js <<'EOF'
function small() {
  return 1;
}
function big() {
  const a = 1;
  const b = 2;
  const c = 3;
  const d = 4;
  const e = 5;
  return a + b + c + d + e;
}
EOF

OUT=$(awk '/function/{start=NR; depth=0} /{/{depth+=gsub(/{/,"")} /}/{depth-=gsub(/}/,"")} start && depth==0 {print start"-"NR": "NR-start+1; start=0}' a.js)
echo "$OUT" | grep -q '1-3: 3' || { echo "FAIL: small function wrong: $OUT"; exit 1; }
echo "$OUT" | grep -q '4-11: 8' || { echo "FAIL: big function wrong: $OUT"; exit 1; }
echo "OK"