#!/usr/bin/env python3
"""The shared desktop's hands: runs inside the sandbox, on the machine with a screen.

runner.py starts this for each session, cut off from the network, with the project's files in /work and
the steps in /work/.steps. It starts a virtual screen, a window manager and Chromium, follows the steps,
prints what a model needs to know (page text, errors), and leaves pictures in /out for runner.py to send.

Standard library only, plus the programs it drives: Xvfb, openbox, chromium, chromedriver, xdotool,
xterm and ImageMagick's import.
"""
import functools
import http.server
import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

WORK, OUT = "/work", "/out"
W, H = 1280, 800
DRIVER = "http://127.0.0.1:9515"
KEY_NAMES = {"enter": "Return", "return": "Return", "tab": "Tab", "escape": "Escape", "esc": "Escape", "space": "space",
             "backspace": "BackSpace", "delete": "Delete", "up": "Up", "down": "Down", "left": "Left", "right": "Right",
             "pageup": "Prior", "pagedown": "Next", "home": "Home", "end": "End"}
# Finds what a person would mean by some words on the page: exact match first, then the shortest that contains them.
FIND = """
const want = arguments[0].trim().toLowerCase(), field = arguments[1];
const seen = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
const names = e => [e.innerText, e.value && e.type !== 'password' && !field ? e.value : '', e.getAttribute('aria-label'), e.placeholder, e.title, e.alt, e.name, e.id,
  ...(e.labels ? [...e.labels].map(l => l.innerText) : [])].filter(Boolean).map(t => String(t).trim().toLowerCase());
const sets = field ? ['input,textarea,select,[contenteditable]'] : ['button,a,input,select,textarea,label,summary,option,[role=button],[role=tab],[role=menuitem],[onclick]', 'body *'];
for (const q of sets) {
  const all = [...document.querySelectorAll(q)].filter(e => seen(e) || e.tagName === 'OPTION');
  const exact = all.filter(e => names(e).includes(want));
  if (exact.length) return q === 'body *' ? exact[exact.length - 1] : exact[0];
  const part = all.map(e => [Math.min(...names(e).filter(n => n.includes(want)).map(n => n.length), 1e9), e]).filter(x => x[0] < 1e9).sort((a, b) => a[0] - b[0]);
  if (part.length) return part[0][1];
}
return null;
"""
WHERE = """
const r = arguments[0].getBoundingClientRect();
return [Math.round(window.screenX + r.left + r.width / 2), Math.round(window.screenY + (window.outerHeight - window.innerHeight) + r.top + r.height / 2)];
"""
READ = """
const fields = [...document.querySelectorAll('input,textarea,select')].filter(e => e.type !== 'hidden' && e.type !== 'password' && e.type !== 'submit' && e.type !== 'button')
  .map(e => `${(e.labels && e.labels[0] && e.labels[0].innerText.trim().split('\\n')[0]) || e.name || e.id || e.placeholder || e.type}: ${e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 'on' : 'off') : e.value}`);
return document.title + '\\n' + document.body.innerText.replace(/\\n{3,}/g, '\\n\\n') + (fields.length ? '\\n\\nFields: ' + fields.join('; ') : '');
"""


class StepError(Exception):
    pass


def start(*argv, **kw):
    return subprocess.Popen(argv, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)


def wait_for(ok, seconds, what):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if ok():
                return
        except Exception:
            pass
        time.sleep(0.1)
    raise StepError(f"{what} didn't start")


class Browser:
    """Just enough WebDriver, over plain HTTP to chromedriver."""

    def __init__(self):
        self.id = None

    def call(self, method, path, body=None, timeout=25):
        data = json.dumps(body if body is not None else {}).encode() if method == "POST" else None
        req = urllib.request.Request(DRIVER + path, data=data, method=method, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read())["value"]
        except urllib.error.HTTPError as e:
            v = json.loads(e.read() or b"{}").get("value") or {}
            raise StepError(str(v.get("message", "the browser refused")).splitlines()[0][:300])

    def open(self):
        if self.id:
            return
        start("chromedriver", "--port=9515", "--allowed-ips=127.0.0.1")
        wait_for(lambda: self.call("GET", "/status")["ready"], 15, "the browser")
        args = ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--disable-extensions",      # the whole
                "--disable-background-networking", "--disable-sync", "--window-position=0,0", f"--window-size={W},{H}",    # session is
                "--user-data-dir=/tmp/browser", "--test-type", "--password-store=basic"]                                   # sandboxed
        got = self.call("POST", "/session", {"capabilities": {"alwaysMatch": {
            "browserName": "chrome", "unhandledPromptBehavior": "accept", "goog:loggingPrefs": {"browser": "ALL"},
            "goog:chromeOptions": {"args": args, "excludeSwitches": ["enable-automation"]}}}}, timeout=60)
        self.id = "/session/" + got["sessionId"]
        self.call("POST", self.id + "/timeouts", {"pageLoad": 20000, "script": 8000, "implicit": 0})

    def js(self, code, *args):
        return self.call("POST", self.id + "/execute/sync", {"script": code, "args": list(args)})

    def errors(self):
        if not self.id:
            return []
        try:
            logs = self.call("POST", self.id + "/se/log", {"type": "browser"})
        except StepError:
            return []
        return [re.sub(r"^http://localhost:8000/", "", x["message"])[:400] for x in logs
                if x["level"] in ("SEVERE", "WARNING") and "favicon.ico" not in x["message"]]


browser = Browser()


def quoted(text, usage):
    try:
        parts = shlex.split(text)
    except ValueError:
        parts = []
    if not parts:
        raise StepError(f"write it as: {usage}")
    return parts


def find(words, field=False):
    if not browser.id:
        raise StepError("open a page first")
    el = browser.js(FIND, words, field)
    if not el:
        raise StepError(f"nothing on the page {'to type into ' if field else ''}matches \"{words}\"")
    return el


def point(el):
    """Move the real pointer there too, so people watching can follow."""
    browser.js("arguments[0].scrollIntoView({block: 'center'})", el)
    try:
        x, y = browser.js(WHERE, el)
        subprocess.run(["xdotool", "mousemove", str(x), str(y)], timeout=5, stderr=subprocess.DEVNULL)
    except Exception:
        pass


def do(step):
    """Follow one step. Returns what to tell the model, if anything."""
    verb, _, rest = step.partition(" ")
    verb, rest = verb.lower(), rest.strip()
    if verb == "open":
        name = quoted(rest or ".", "open index.html")[0]
        if re.match(r"[a-z]+://", name) and not name.startswith("http://localhost"):
            raise StepError("there's no internet here: open one of the project's files, such as index.html")
        path = re.sub(r"^http://localhost(:8000)?/", "", name).lstrip("/")
        real = os.path.realpath(os.path.join(WORK, path.split("?")[0].split("#")[0]))
        if not (real + "/").startswith(WORK + "/") or not os.path.exists(real):
            files = sorted(os.path.relpath(os.path.join(r, f), WORK) for r, _, fs in os.walk(WORK) for f in fs if f != ".steps")
            raise StepError(f"there's no file {path}. The files are: {', '.join(files[:20]) or 'none'}")
        browser.open()
        browser.call("POST", browser.id + "/url", {"url": "http://localhost:8000/" + path})
        time.sleep(0.6)
        return "Title: " + browser.call("GET", browser.id + "/title")
    if verb == "click":
        el = find(quoted(rest, 'click "Add"')[0])
        point(el)
        eid = next(iter(el.values()))
        browser.call("POST", f"{browser.id}/element/{eid}/click", {})
        time.sleep(0.4)
        return None
    if verb == "type":
        parts = quoted(rest, 'type "42" into "Amount"')
        if len(parts) >= 3 and parts[1].lower() == "into":
            el = find(parts[2], field=True)
            point(el)
            eid, tag = next(iter(el.values())), browser.js("return arguments[0].tagName", el)
            if tag != "SELECT":
                browser.call("POST", f"{browser.id}/element/{eid}/clear", {})
            browser.call("POST", f"{browser.id}/element/{eid}/value", {"text": parts[0]})
        else:
            subprocess.run(["xdotool", "type", "--delay", "15", "--", parts[0]], timeout=20)
        time.sleep(0.2)
        return None
    if verb == "press":
        keys = [KEY_NAMES.get(k.lower(), k) for k in (rest or "Enter").split("+")]
        if not all(re.fullmatch(r"[A-Za-z0-9_]{1,20}", k) for k in keys):
            raise StepError("write it as: press Enter, or press ctrl+a")
        subprocess.run(["xdotool", "key", "+".join(keys)], timeout=5)
        time.sleep(0.4)
        return None
    if verb == "scroll":
        if browser.id:
            way = {"up": "-600", "top": "-1e6", "bottom": "1e6"}.get(rest.lower(), "600")
            browser.js(f"window.scrollBy({{top: {way}, behavior: 'instant'}})")
            time.sleep(0.3)
        return None
    if verb == "run":
        if not rest:
            raise StepError("write it as: run python3 main.py")
        log = "/tmp/run.log"
        open(log, "w").close()
        shell = f"{{ {rest}\n}} 2>&1 | tee {log}; echo; echo '[finished]' >> {log}"
        start("xterm", "-fa", "monospace", "-fs", "11", "-geometry", "110x32+60+60", "-bg", "#0e0f10", "-fg", "#e4e4e4", "-hold",
              "-T", rest[:60], "-e", "sh", "-c", shell, cwd=WORK)
        for _ in range(60):                       # until it ends, or 6 seconds if it stays open like a game would
            time.sleep(0.1)
            if open(log, errors="replace").read().endswith("[finished]\n"):
                break
        return open(log, errors="replace").read()[-2500:].strip() or "(it's running, and printed nothing yet)"
    if verb == "wait":
        time.sleep(min(10.0, max(0.0, float(rest or 1))))
        return None
    if verb == "read":
        if not browser.id:
            return "(no page is open)"
        text = browser.js(READ)
        return text if len(text) <= 5000 else text[:5000] + "\n(cut short)"
    if verb == "look":
        return None
    raise StepError(f"don't know the step \"{step[:60]}\"")


def picture(path, quality=72):
    """The whole screen as a JPEG, put in place in one move so a half-written file is never sent."""
    tmp = path + ".part"
    r = subprocess.run(["import", "-window", "root", "-quality", str(quality), "jpeg:" + tmp], timeout=15,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if r.returncode == 0:
        os.replace(tmp, path)


def film(stop):
    while not stop.wait(0.8):
        try:
            picture(OUT + "/live.jpg", 60)
        except Exception:
            pass


def serve_files():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8000), functools.partial(Quiet, directory=WORK))
    threading.Thread(target=srv.serve_forever, daemon=True).start()


def main():
    steps = [x for x in open(WORK + "/.steps", encoding="utf-8").read().splitlines() if x.strip()]
    os.environ.update(DISPLAY=":9", HOME="/tmp")
    start("Xvfb", ":9", "-screen", "0", f"{W}x{H}x24", "-nolisten", "tcp")
    wait_for(lambda: os.path.exists("/tmp/.X11-unix/X9"), 10, "the screen")
    subprocess.run(["xsetroot", "-solid", "#151617", "-cursor_name", "left_ptr"], stderr=subprocess.DEVNULL)
    start("openbox")
    serve_files()
    stop = threading.Event()
    threading.Thread(target=film, args=(stop,), daemon=True).start()
    failed = False
    for n, step in enumerate(steps, 1):
        print(f"> {step}", flush=True)
        try:
            said = do(step)
        except StepError as e:
            said, failed = f"Didn't work: {e}", True
        except Exception as e:
            said, failed = f"Didn't work: {type(e).__name__}", True
        if said:
            print(said, flush=True)
        for e in browser.errors():
            print(f"Console: {e}", flush=True)
        try:
            with open(f"{OUT}/{n:02}.txt", "w", encoding="utf-8") as f:
                f.write(step[:200])
            picture(f"{OUT}/{n:02}.jpg")
        except Exception:
            pass
        if failed:
            left = len(steps) - n
            if left:
                print(f"Stopped there, with {left} step{'s' if left > 1 else ''} left.", flush=True)
            break
    stop.set()
    time.sleep(1.2)                                # let runner.py pick up the last picture
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
