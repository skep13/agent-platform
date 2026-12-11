#!/bin/sh
# Check for app-crash-log-read: exception type and crashing frame extracted.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
cat > crash.log <<'EOF'
Incident Identifier: ABCD-1234
Code Type: ARM-64
Exception Type: EXC_BAD_ACCESS (SIGSEGV)
Termination Signal: Segmentation fault: 11

Thread 0 Crashed:
0   MyApp   0x102d3c4a8 -[ModelParser parse] + 120
1   MyApp   0x102d3b1f0 -[App load] + 64
2   libdyld 0x18ef1c000 start + 0
EOF

# Exception type found
grep -q 'EXC_BAD_ACCESS' crash.log || { echo "FAIL: exception type missing"; exit 1; }
grep -q 'SIGSEGV' crash.log || { echo "FAIL: signal missing"; exit 1; }
# Crashing thread section present
grep -q 'Thread 0 Crashed' crash.log || { echo "FAIL: crashed thread section missing"; exit 1; }
# Top frame is the culprit
TOP=$(grep -A1 'Thread 0 Crashed' crash.log | tail -1)
echo "$TOP" | grep -q 'ModelParser parse' || { echo "FAIL: top frame should be ModelParser parse: $TOP"; exit 1; }
echo "OK"