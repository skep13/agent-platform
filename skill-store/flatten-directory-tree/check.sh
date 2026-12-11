#!/bin/sh
# Check for flatten-directory-tree: nested files land flat, collisions renamed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
mkdir -p a b
printf 'x\n' > a/data.txt
printf 'y\n' > b/data.txt   # collision with a/data.txt

mkdir -p flat
find a b -type f -exec cp -n {} flat/ \;
COUNT=$(ls flat | wc -l | tr -d ' ')
[ "$COUNT" = "1" ] || { echo "FAIL: cp -n should keep 1 file, got $COUNT"; exit 1; }

# Now rename collisions
rm -rf flat && mkdir -p flat
find a b -type f | while read f; do
  b=$(basename "$f"); d=flat; n=1; base="${b%.*}"; ext="${b##*.}"
  while [ -e "$d/$b" ]; do n=$((n+1)); b="$base-$n.$ext"; done
  cp "$f" "$d/$b"
done
COUNT2=$(ls flat | wc -l | tr -d ' ')
[ "$COUNT2" = "2" ] || { echo "FAIL: rename should keep 2 files, got $COUNT2"; exit 1; }
[ -f flat/data.txt ] && [ -f flat/data-2.txt ] || { echo "FAIL: expected data.txt and data-2.txt"; exit 1; }
echo "OK"