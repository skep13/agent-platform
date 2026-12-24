#!/bin/sh
# Copy what a hub runs into a folder. Run from network/: sh deploy/files.sh /opt/agent-room
set -eu
to=${1:?usage: files.sh FOLDER}
mkdir -p "$to/static/fonts" "$to/static/icons" "$to/static/snow" "$to/starter-tools"
install -m 644 hub.py auth.py tools.py shop.py connector.py "$to/"   # connector.py is served at /connector.py
install -m 644 lending.py carry.py lead.py pdftext.py pictures.py reading.py whose.py "$to/"
install -m 644 starter-tools/* "$to/starter-tools/"
install -m 644 static/*.html static/annex.css static/manifest.webmanifest static/sw.js static/snow.js "$to/static/"
install -m 644 static/fonts/* "$to/static/fonts/"
install -m 644 static/icons/* "$to/static/icons/"
install -m 644 static/snow/* "$to/static/snow/"
if [ -f VERSION ]; then install -m 644 VERSION "$to/"; else rm -f "$to/VERSION"; fi
