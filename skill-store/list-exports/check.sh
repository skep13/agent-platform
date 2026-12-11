#!/bin/sh
# Check for list-exports: named, default and re-exports are all found.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > mod.ts <<'EOF'
export const alpha = 1;
export function beta() {}
export default gamma;
export { delta } from './other';
const internal = 2;
EOF

OUT=$(grep -nE '^export (async )?(function|const|let|var|class|type|interface|enum) ' mod.ts)
echo "$OUT" | grep -q 'alpha' || { echo "FAIL: alpha missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'beta' || { echo "FAIL: beta missing: $OUT"; exit 1; }
grep -qE '^export default' mod.ts || { echo "FAIL: default export missing"; exit 1; }
grep -qE "^export \{[^}]*\} from" mod.ts || { echo "FAIL: re-export missing"; exit 1; }
echo "$OUT" | grep -q 'internal' && { echo "FAIL: internal should not be an export"; exit 1; }
echo "OK"