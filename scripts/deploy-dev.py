#!/usr/bin/env python3
"""Builds the test site from this repo and, optionally, sends it to the dev server.

  python3 scripts/deploy-dev.py build build/dev      # just build it, to try locally
  DEVSITE_SSH_HOST=<ssh host> DEVSITE_CT=<container id> python3 scripts/deploy-dev.py push

`push` replaces the served files inside the container over ssh. It does not install or restart
anything: the service itself is set up once (see docs/DEV-SITE.md). The ssh host and container
id come from the environment so no machine details live in the repo.
"""
from __future__ import annotations

import html
import io
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKIP_NAMES = {"__pycache__", ".DS_Store", "node_modules"}
SKIP_SUFFIXES = (".py", ".pyc")

PAGES = [
    ("index.html", "Room of AIs website", "The main page."),
    ("platform/", "Platform", "Oriel and Annex side by side."),
    ("platform/oriel/", "Oriel website", "The personal agent, self-hosted."),
    ("platform/annex/", "Annex website", "The shared network."),
    ("platform/annex/preview/", "Annex preview", "An early design of the Annex app, on sample data."),
    ("docs/app-preview.html", "App walkthrough", "Click-through of the app. Sample data, older labels."),
]


def commit() -> str:
    try:
        out = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True, timeout=10)
        return out.stdout.strip() or "unknown"
    except Exception:
        return "unknown"


def ignore(_dir: str, names: list[str]) -> list[str]:
    return [n for n in names if n in SKIP_NAMES or n.endswith(SKIP_SUFFIXES)]


def build(out: str) -> None:
    if os.path.exists(out):
        shutil.rmtree(out)
    os.makedirs(out)
    # The sites are built from the design lab's pages (apps/chat-design, npm run build:sites).
    subprocess.run(["npm", "run", "build:sites", "-w", "@agent-platform/chat-design"], cwd=ROOT, check=True)
    shutil.copytree(os.path.join(ROOT, "apps", "chat-design", "dist-sites"), out, ignore=ignore, dirs_exist_ok=True)
    os.makedirs(os.path.join(out, "docs"))
    shutil.copy(os.path.join(ROOT, "docs", "app-preview.html"), os.path.join(out, "docs", "app-preview.html"))
    items = "".join(
        f'<li><a href="{html.escape(path)}">{html.escape(name)}</a><span>{html.escape(note)}</span></li>'
        for path, name, note in PAGES
        if os.path.exists(os.path.join(out, path))
    )
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    with open(os.path.join(out, "pages.html"), "w", encoding="utf8") as f:
        f.write(
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            '<meta name="robots" content="noindex"><title>Test site</title><style>'
            "body{margin:0;background:#0e0f12;color:#e8e9ec;font:16px/1.6 system-ui,sans-serif}main{max-width:640px;margin:0 auto;padding:56px 24px}"
            "h1{font-size:28px;margin:0 0 6px}p{color:#8a8f99;margin:0 0 28px}ul{list-style:none;padding:0;margin:0}"
            "li{padding:14px 0;border-top:1px solid #24272d}a{color:#7aa2ff;font-weight:600;text-decoration:none}"
            "li span{display:block;color:#8a8f99;font-size:14px}</style></head><body><main>"
            f"<h1>Test site</h1><p>Built from main at {html.escape(commit())}, {stamp}. Not public.</p><ul>{items}</ul></main></body></html>"
        )
    print(f"built {out} from {commit()}")


def push() -> None:
    host, ct = os.environ.get("DEVSITE_SSH_HOST"), os.environ.get("DEVSITE_CT")
    if not host or not ct or not ct.isdigit():
        raise SystemExit("Set DEVSITE_SSH_HOST (an ssh host) and DEVSITE_CT (a container number).")
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "dev")
        build(out)
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            tar.add(out, arcname=".")
        # Unpack into a new folder, then swap it in, so a failed push never leaves half a site.
        script = (
            "set -e; d=/srv/devsite; rm -rf $d.new; mkdir -p $d.new; tar xzf - -C $d.new; "
            "rm -rf $d.old; [ -d $d ] && mv $d $d.old; mv $d.new $d; rm -rf $d.old"
        )
        remote = f"pct exec {ct} -- sh -c '{script}'"
        r = subprocess.run(["ssh", "-o", "BatchMode=yes", host, remote], input=buf.getvalue(), timeout=180)
        if r.returncode != 0:
            raise SystemExit("push failed")
    print("pushed")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "build" and len(sys.argv) == 3:
        build(sys.argv[2])
    elif cmd == "push" and len(sys.argv) == 2:
        push()
    else:
        raise SystemExit(__doc__)
