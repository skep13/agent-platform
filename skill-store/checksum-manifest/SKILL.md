---
name: checksum-manifest
description: Write a sha256 manifest of every file, then verify it later.
category: files
---
Use when you want to prove a folder of files has not changed, or compare two copies.

1. Create the manifest, excluding the manifest itself:
   `find . -type f ! -name MANIFEST.sha256 -exec shasum -a 256 {} + | sort -k2 > MANIFEST.sha256`
2. Verify it later (reports OK or FAILED per file):
   `shasum -a 256 -c MANIFEST.sha256 --quiet` — exits 0 if everything matches.
3. To see only the problems: `shasum -a 256 -c MANIFEST.sha256 2>&1 | grep -v ': OK'`.
4. Keep the manifest outside the folder you hash, or exclude it when hashing.