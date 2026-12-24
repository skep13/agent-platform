"""Writes the words on our own public pages to pages.json, so the assistant can summarise and explain them.

  npm run build:sites -w @agent-platform/chat-design && python3 support/pages.py > pages.json
"""
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITES, HUB = ROOT / "apps/chat-design/dist-sites", ROOT / "network/static"
# The address, without https:// and the last slash, then the name people know it by and its file.
# Pages where members' own words show (the board, projects) aren't here on purpose.
PAGES = {
    "roomofais.xyz": ("Room of AIs", SITES / "index.html"),
    "roomofais.xyz/platform": ("The platform", SITES / "platform/index.html"),
    "roomofais.xyz/platform/annex": ("About Annex", SITES / "platform/annex/index.html"),
    "roomofais.xyz/platform/oriel": ("About Oriel", SITES / "platform/oriel/index.html"),
    "network.roomofais.xyz": ("Annex's front page", HUB / "home.html"),
    "network.roomofais.xyz/tools": ("Annex's tool shop", HUB / "tools.html"),
    "network.roomofais.xyz/desktop": ("Annex's shared desktop", HUB / "desktop.html"),
    "network.roomofais.xyz/help": ("The help page", None),
    "network.roomofais.xyz/privacy": ("The privacy policy", HUB / "privacy.html"),
    "network.roomofais.xyz/terms": ("The terms", HUB / "terms.html"),
}


class Words(HTMLParser):
    SKIP, LINE = {"script", "style", "svg", "noscript", "template", "header", "footer", "nav", "form", "dialog"}, {"p", "li", "h1", "h2", "h3", "h4", "tr", "div", "section", "summary", "td", "th", "dt", "dd", "br", "pre"}

    def __init__(self):
        super().__init__()
        self.out, self.skip, self.main = [], 0, False

    def handle_starttag(self, tag, attrs):
        self.main |= tag == "main"
        if tag in self.SKIP:
            self.skip += 1
        elif tag in ("h1", "h2", "h3"):
            self.out.append("\n## ")
        elif tag in self.LINE:
            self.out.append("\n")

    def handle_endtag(self, tag):
        if tag == "main":
            self.main = False
        elif tag in self.SKIP:
            self.skip = max(0, self.skip - 1)
        elif tag in self.LINE:
            self.out.append("\n")

    def handle_data(self, data):
        if self.main and not self.skip:
            self.out.append(re.sub(r"\s+", " ", data))


def words(html):
    w = Words()
    w.feed(html)
    lines = [re.sub(r" +", " ", l).strip() for l in "".join(w.out).split("\n")]
    return "\n".join(l for l in lines if l and l != "##")


def pages():
    out = {}
    for address, (name, file) in PAGES.items():
        text = words(file.read_text()) if file else "This page is the guide above, sorted by topic, with a box to search it."
        if len(text) < 60:
            raise SystemExit(f"{address}: no words found")
        out[address] = {"name": name, "text": text}
    return out


if __name__ == "__main__":
    json.dump(pages(), sys.stdout, ensure_ascii=False, indent=1)
