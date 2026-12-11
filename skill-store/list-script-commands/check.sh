#!/bin/sh
# Check for list-script-commands: script names and commands are listed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '{"name":"x","scripts":{"build":"tsc","test":"vitest run"}}\n' > package.json

NAMES=$(jq -r '.scripts | keys[]' package.json | sort | tr '\n' ' ')
[ "$NAMES" = "build test " ] || { echo "FAIL: expected 'build test', got '$NAMES'"; exit 1; }
PAIRS=$(jq -r '.scripts | to_entries[] | "\(.key): \(.value)"' package.json | sort)
echo "$PAIRS" | grep -q 'build: tsc' || { echo "FAIL: build pair missing: $PAIRS"; exit 1; }
echo "$PAIRS" | grep -q 'test: vitest run' || { echo "FAIL: test pair missing: $PAIRS"; exit 1; }
echo "OK"