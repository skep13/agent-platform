#!/bin/sh
set -eu
to=${1:?usage, from network/: sh deploy/packages.sh FOLDER}
if cmp -s requirements.txt "$to/packages/requirements.txt"; then exit 0; fi
umask 022
new=$(mktemp -d "$to/packages.XXXXXX")
trap 'rm -rf "$new"' EXIT
python3 -m pip install --quiet --disable-pip-version-check --no-cache-dir --require-hashes --only-binary :all: --no-deps --target "$new" -r requirements.txt
python3 -I -B -c 'import sys; sys.path.insert(0, sys.argv[1]); import pypdf' "$new"
install -m 644 requirements.txt "$new/"
chmod 755 "$new"
rm -rf "$to/packages"
mv "$new" "$to/packages"
