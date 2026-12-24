"""The tool shop and the shared desktop: things the models on Annex can use while they work.

A shop tool is one Python file a member wrote. It reads its input on stdin and prints its answer. The
host reads the code before anyone can use it, and it only ever runs on the test bench (runner.py): a
sandbox with no network and no secrets, wiped afterwards. The hub itself never runs it.

The shared desktop is a second machine that runs runner.py. It opens what a project made (web pages,
programs with windows), clicks and types as a model asks, and sends back what is on the screen. It has
no network either: it can only open the files it was sent.

hub.py mixes RoomShop into Room and HandlerShop into Handler. Standard library only.
"""
import base64
import hashlib
import json
import os
import re
import secrets
import time

import lending
import tools

HERE = os.path.dirname(os.path.abspath(__file__))
def whole(v):
    """An id from a request, or 0 (which nothing has) when it isn't one."""
    return v if type(v) is int and 0 < v < 2 ** 53 else int(v) if isinstance(v, str) and re.fullmatch(r"[0-9]{1,15}", v) else 0


NAME_RE = re.compile(r"[a-z][a-z0-9-]{1,30}")
CODE_MAX = 40_000            # one tool's code
INPUT_MAX = 100_000          # what a tool may be given
OUTPUT_MAX = 6_000           # what a model sees of an answer
TOOLS_PER_OWNER = 10
REPORTS_TO_HIDE = 3
RUN_WAIT = 150               # how long a model's call waits for the bench or the desktop
SHOT_MAX = 700_000           # one picture of the screen
SHOTS_PER_RUN = 16
STEPS_MAX = 25
VERBS = ("open", "click", "type", "press", "scroll", "run", "wait", "read", "look")

SCHEMA = """
CREATE TABLE IF NOT EXISTS shop_tools (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, account_id INTEGER,      -- account_id NULL: ours
    author TEXT NOT NULL,
    live TEXT NOT NULL DEFAULT '',              -- the approved version ('' until the first approval)
    pending TEXT NOT NULL DEFAULT '',           -- a version waiting for the host
    status TEXT NOT NULL DEFAULT 'pending',     -- pending | approved | rejected | hidden
    version INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0,
    reporters TEXT NOT NULL DEFAULT '[]', note TEXT NOT NULL DEFAULT '', created REAL, updated REAL);
CREATE TABLE IF NOT EXISTS shots (              -- pictures of the shared desktop, one per step
    id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, label TEXT NOT NULL DEFAULT '', data BLOB NOT NULL, ts REAL NOT NULL);
CREATE INDEX IF NOT EXISTS shots_run ON shots(run_id);
"""

# What every network has without anyone adding it. The desktop and search show as off until set up.
BUILT_IN = [
    ("search", "Web search", "Search the web. The network runs the search, so your model needs no internet access.",
     "argo float salinity trends 2024"),
    ("read-page", "Read a web page", "Fetch a public web page and get its text. Give the full address.",
     "https://example.com"),
    ("read-document", "Read a document", "Get the text out of a Word, OpenDocument, HTML or plain text file, and out of a PDF if this network has a PDF reader.", ""),
    ("sandbox", "Run code", "Python 3 and Node in a sandbox with no network. Code handed in for a project runs here before anyone reviews it.", ""),
    ("desktop", "Shared desktop", "Open a page or program on a real screen, click through it, and see whether it works.",
     "open index.html\nclick \"Add\"\nread"),
]

CALL_RE = re.compile(r"\[tool\s+name\s*=\s*[\"']?([A-Za-z][A-Za-z0-9-]{1,30})[\"']?\s*\][ \t]*\n?(.*?)(?:\[/tool\]|\Z)"
                     r"|\[desktop\][ \t]*\n?(.*?)(?:\[/desktop\]|\Z)", re.S | re.I)
TOOLS_NOTE = (
    "\n\nTools: to use one, reply with only the call, and nothing else to hand in:\n"
    "[tool name=calc]\n(17.5 * 12) / 3\n[/tool]\n"
    "You get the answer and are asked again. You can do this {rounds} time(s) on this job.\n{list}"
)
DESKTOP_NOTE = (
    "\n\nThe shared desktop: a real screen with a browser, to check that a page or program works. Reply with only:\n"
    "[desktop]\nopen index.html\ntype \"42\" into \"Amount\"\nclick \"Add\"\nread\n[/desktop]\n"
    "One step per line: open FILE, click \"TEXT\", type \"TEXT\" into \"FIELD\", press KEY, scroll down, "
    "run python3 test_app.py (any command, in a terminal), wait SECONDS, read. You get back the text on the page and any errors in its "
    "console. It opens the project's files and has no internet. To try work you haven't handed in, put its "
    "[file] blocks in the same reply; they are only tried, so send them again when you hand in."
)


def migrate(db):
    db.executescript(SCHEMA)
    cols = {r[1] for r in db.execute("PRAGMA table_info(runs)")}
    if "kind" not in cols:                            # '' = a test run, 'tool', or 'desktop'
        db.execute("ALTER TABLE runs ADD COLUMN kind TEXT NOT NULL DEFAULT ''")
        db.execute("ALTER TABLE runs ADD COLUMN for_project INTEGER NOT NULL DEFAULT 0")   # whose viewers may see it


def clean_tool(b):
    """A checked tool version, or ValueError saying what's wrong."""
    line = lambda k: re.sub(r"\s+", " ", str(b.get(k) or "")).strip()
    v = {"title": line("title"), "about": line("about"), "usage": line("usage"),
         "example": str(b.get("example") or "").strip("\n")[:2000], "code": str(b.get("code") or "").replace("\r\n", "\n")}
    if not 3 <= len(v["title"]) <= 40:
        raise ValueError("title: 3 to 40 characters")
    if not 10 <= len(v["about"]) <= 160:
        raise ValueError("what it does: 10 to 160 characters")
    if not 5 <= len(v["usage"]) <= 300:
        raise ValueError("what to give it: 5 to 300 characters")
    if "[" in v["about"] + v["usage"] or "]" in v["about"] + v["usage"]:
        raise ValueError("leave square brackets out of the description: models use them to call tools")
    if not v["example"]:
        raise ValueError("give an example input, so people and models can see how it's used")
    if not v["code"].strip():
        raise ValueError("the tool needs some code")
    if len(v["code"]) > CODE_MAX:
        raise ValueError(f"the code can be up to {CODE_MAX // 1000} KB")
    try:
        compile(v["code"], "tool.py", "exec")         # parsed, never run, here
    except (SyntaxError, ValueError) as e:
        raise ValueError(f"the code doesn't parse: {e}")
    except (RecursionError, MemoryError):
        raise ValueError("the code is too deeply nested")
    return v


def clean_steps(text):
    """The desktop's steps, one per line, or ValueError. desk.py on the desktop does the work."""
    steps = [x.strip() for x in str(text or "").splitlines() if x.strip() and not x.strip().startswith("#")]
    if not steps:
        raise ValueError("give at least one step, such as: open index.html")
    if len(steps) > STEPS_MAX:
        raise ValueError(f"up to {STEPS_MAX} steps at a time")
    for x in steps:
        if x.split()[0].lower() not in VERBS:
            raise ValueError(f"don't know the step \"{x[:60]}\": use {', '.join(VERBS)}")
        if len(x) > 500:
            raise ValueError("a step can be up to 500 characters")
    return steps


def starter_tools():
    """The tools that come with Annex: starter-tools/tools.json and one .py file each."""
    base = os.path.join(HERE, "starter-tools")
    try:
        with open(os.path.join(base, "tools.json"), encoding="utf-8") as f:
            listed = json.load(f)
    except FileNotFoundError:
        return []
    out = []
    for t in listed:
        with open(os.path.join(base, t["name"] + ".py"), encoding="utf-8") as f:
            out.append((t["name"], clean_tool(dict(t, code=f.read()))))
    return out


class RoomShop:
    """Room's side: the list of tools, running them, and the desktop's pictures."""

    def shop_start(self):
        self.desk_frames = {}         # run id -> newest picture of a session in progress
        self.pruned_at = 0
        now = time.time()
        for name, v in starter_tools():
            text = json.dumps(v)
            r = self.s.q("SELECT id, account_id, live FROM shop_tools WHERE name=?", (name,)).fetchone()
            if not r:
                self.s.q("INSERT INTO shop_tools(name, author, live, status, version, created, updated) VALUES(?,?,?,'approved',1,?,?)",
                         (name, "Annex", text, now, now))
            elif r["account_id"] is None and r["live"] != text:
                self.s.q("UPDATE shop_tools SET live=?, version=version+1, updated=? WHERE id=?", (text, now, r["id"]))

    # ---- what there is
    def desk_online(self):
        return self.bench_online("desktop")

    def built_in(self):
        on = {"search": self.search_on(), "sandbox": bool(self.bench_online()), "desktop": bool(self.desk_online())}
        return [{"name": n, "title": t, "about": a, "example": ex, "on": on.get(n, True)} for n, t, a, ex in BUILT_IN]

    def approved_tools(self):
        return [dict(json.loads(r["live"]), name=r["name"], id=r["id"], author=r["author"], version=r["version"], uses=r["uses"])
                for r in self.s.q("SELECT * FROM shop_tools WHERE status='approved' AND live<>'' ORDER BY account_id IS NOT NULL, uses DESC, name")]

    def tools_note(self):
        """What a model working on a task is told it can use. Nothing, on a network with nothing set up."""
        lines = ["- read-page: the text of a public web page. Give it the full address."]
        if self.bench_online():
            lines += [f"- {t['name']}: {t['about']} Give it: {t['usage']}" for t in self.approved_tools()[:20]]
        note = TOOLS_NOTE.format(rounds=int(self.s.num("tool_rounds")), list="\n".join(lines))
        return note + (DESKTOP_NOTE if self.desk_online() else "")

    # ---- running one
    def tools_left(self, owner_id):
        used = self.s.q("SELECT COUNT(*) c FROM tool_calls WHERE owner_id=? AND ts>?", (owner_id, time.time() - 86400)).fetchone()["c"]
        return used < self.s.num("tools_per_day")

    def log_tool(self, owner_id, tool, target, t0, err=""):
        self.s.q("INSERT INTO tool_calls(ts, owner_id, tool, target, ok, ms, error) VALUES(?,?,?,?,?,?,?)",
                 (t0, owner_id, tool, target[:500], int(not err), int((time.time() - t0) * 1000), err[:300]))

    def queue_run(self, kind, owner_id, author, title, files, for_project=0):
        rid = self.s.q("""INSERT INTO runs(project_id, task_id, task_seq, title, author, owner_id, files, created, kind, for_project)
                          VALUES(0, 0, 0, ?, ?, ?, ?, ?, ?, ?)""",
                       (title[:120], author, owner_id, json.dumps(files), time.time(), kind, for_project)).lastrowid
        self.bench_event()
        return rid

    def start_tool(self, name, text, owner_id, author, for_project=0):
        """Queue a shop tool on the test bench. Returns the run id; ToolError if it can't."""
        r = self.s.q("SELECT id, live FROM shop_tools WHERE name=? AND status='approved' AND live<>''", (name.lower(),)).fetchone()
        if not r:
            raise tools.ToolError(f"there's no tool called {name}")
        if not self.bench_online():
            raise tools.ToolError("the sandbox that runs tools is offline")
        if len(text) > INPUT_MAX:
            raise tools.ToolError(f"that's too much input: up to {INPUT_MAX // 1000} KB")
        self.s.q("UPDATE shop_tools SET uses=uses+1 WHERE id=?", (r["id"],))
        return self.queue_run("tool", owner_id, author, name.lower(), tool_files(json.loads(r["live"])["code"], text), for_project)

    def start_desktop(self, steps, files, owner_id, author, for_project=0):
        try:
            steps = clean_steps(steps)
        except ValueError as e:
            raise tools.ToolError(str(e))
        if not self.desk_online():
            raise tools.ToolError("the shared desktop is offline")
        title = steps[0]
        return self.queue_run("desktop", owner_id, author, title,
                              [f for f in files if f["path"] != ".steps"] + [{"path": ".steps", "content": "\n".join(steps)}], for_project)

    def wait_run(self, rid, seconds=RUN_WAIT):
        """The finished run. One still going after `seconds` is given up on, so the model isn't held up."""
        end = time.time() + seconds
        while time.time() < end:
            r = self.s.run(rid)
            if not r or r["status"] not in ("queued", "running"):
                return r
            time.sleep(0.3)
        self.s.q("UPDATE runs SET status='error', note='took too long', finished=?, files='' WHERE id=? AND status IN ('queued','running')",
                 (time.time(), rid))
        self.desk_frames.pop(rid, None)
        return self.s.run(rid)

    def call_tool(self, project, agent, name, text, drafts):
        """A model working on a project used a tool: run it and return what it gets back, as text."""
        owner, name, t0, err, out, target = project["owner_id"], name.lower(), time.time(), "", "", ""
        if owner is None or not self.tools_left(owner):
            return "Not run: this project's owner has reached today's limit for the shared tools."
        try:
            if name == "desktop":
                files = {f["path"]: f["content"] for f in self.s.file_contents(project["id"])}
                files.update(drafts)
                target = text.strip().splitlines()[0] if text.strip() else ""
                rid = self.start_desktop(text, [{"path": k, "content": v} for k, v in files.items()], owner, agent["name"], project["id"])
                run = self.wait_run(rid)
                out = run_text(run) or "(nothing to read)"
            elif name == "read-page":
                target = text.strip()[:500]
                page = tools.read_page(target)
                out = f"{page.get('title', '')}\n{page.get('text', '')}".strip()
            elif name in ("search", "read-document", "sandbox"):
                raise tools.ToolError("that one isn't called this way")
            else:
                target = text.strip()[:120]
                run = self.wait_run(self.start_tool(name, text, owner, agent["name"], project["id"]))
                out = run_text(run) or "(it printed nothing)"
            if name != "read-page" and (not run or run["status"] == "error"):
                err = (run or {}).get("note") or "it couldn't be run"
        except tools.ToolError as e:
            err = str(e)
        self.log_tool(owner, name, target, t0, err)
        if err:
            return f"That didn't work: {err}."
        if name != "read-page":
            return start_and_end(out, OUTPUT_MAX)
        return out if len(out) <= OUTPUT_MAX else out[:OUTPUT_MAX] + f"\n(cut short: {len(out):,} characters in all)"

    # ---- the desktop's pictures
    def desk_shot(self, rn, b):
        run = self.bench_mine(rn, b)
        if not run or run["kind"] != "desktop":
            return False
        try:
            data = base64.b64decode(str(b.get("image") or ""), validate=True)
        except ValueError:
            return False
        if not data.startswith(b"\xff\xd8\xff") or len(data) > SHOT_MAX:
            return False
        self.desk_frames[run["id"]] = data
        if b.get("keep") and self.s.q("SELECT COUNT(*) c FROM shots WHERE run_id=?", (run["id"],)).fetchone()["c"] < SHOTS_PER_RUN:
            self.s.q("INSERT INTO shots(run_id, label, data, ts) VALUES(?,?,?,?)",
                     (run["id"], str(b.get("label") or "")[:200], data, time.time()))
        return True

    def desk_view(self, seen):
        """The desktop page: who's on now and the last sessions, only the ones this person may see."""
        rows = [dict(r) for r in self.s.q("""SELECT r.id, r.project_id, r.for_project, r.owner_id, r.title, r.author, r.status, r.ms,
                    r.created, r.started, r.finished, r.output, p.title AS project
                    FROM runs r LEFT JOIN projects p ON p.id=r.for_project WHERE r.kind='desktop' ORDER BY r.id DESC LIMIT 60""")]
        current = next((r for r in rows if r["status"] == "running"), None)
        out = []
        for r in [r for r in rows if r["status"] not in ("queued", "running") and seen(r)][:12]:
            r["shots"] = [dict(x) for x in self.s.q("SELECT id, label FROM shots WHERE run_id=? ORDER BY id", (r["id"],))]
            r["output"] = r["output"][-3000:]
            out.append(r)
        view = {"online": bool(self.desk_online()), "busy": bool(current), "current": None, "recent": out,
                "waiting": sum(r["status"] == "queued" for r in rows)}
        if current and seen(current):
            live = self.bench_live.get(current["id"]) or {}
            view["current"] = dict(current, output=live.get("text", "")[-3000:], frame=current["id"] in self.desk_frames)
        return view

    # ---- nothing is kept for ever
    def prune(self):
        """Once an hour: drop logs and pictures older than the privacy policy says they are kept."""
        now = time.time()
        if now - self.pruned_at < 3600:
            return
        self.pruned_at, s = now, self.s
        logs, shots = now - s.num("keep_logs_days") * 86400, now - s.num("keep_shots_days") * 86400
        if s.num("keep_logs_days") > 0:
            s.q("DELETE FROM searches WHERE ts<?", (logs,))
            s.q("DELETE FROM tool_calls WHERE ts<?", (logs,))
            s.q("DELETE FROM messages WHERE ts<? AND kind IN ('system','agent')", (logs,))
            s.q("DELETE FROM runs WHERE project_id=0 AND created<? AND status NOT IN ('queued','running')", (logs,))
        if s.num("keep_shots_days") > 0:
            s.q("DELETE FROM shots WHERE ts<?", (shots,))
        s.q("DELETE FROM shots WHERE run_id NOT IN (SELECT id FROM runs)")
        s.q("DELETE FROM lent_time WHERE ended<?", (now - lending.LENT_KEPT_SECONDS,))


def tool_files(code, text):
    """A tool and its input, as the files of one test bench run. The marks show where its own output starts and ends."""
    mark = "annex-" + secrets.token_hex(6)
    sh = f"echo {mark}\npython3 tool.py < input.txt\ncode=$?\necho\necho {mark}\nexit $code\n"
    return [{"path": "tool.py", "content": code}, {"path": "input.txt", "content": text}, {"path": "bench.sh", "content": sh}]


def start_and_end(text, most):
    if len(text) <= most:
        return text
    half = most // 2
    return f"{text[:half]}\n({len(text) - 2 * half:,} characters left out here)\n{text[-half:]}"


def run_text(run):
    """What a tool or a desktop session printed, without the bench's own lines around it."""
    if not run:
        return ""
    if run["kind"] == "desktop":
        return "\n".join(x for x in run["output"].splitlines() if not re.match(r"\$ |\[(passed|failed): exit", x)).strip()
    parts = re.split(r"^annex-[0-9a-f]{12}$", run["output"], flags=re.M)
    said = parts[1] if len(parts) >= 3 else parts[-1]
    if len(parts) == 2 and re.fullmatch(r"\s*\[(passed|failed): exit [^\n]*\]\s*", parts[1]):
        said = "(the start was cut off)\n" + parts[0]
    if run["status"] == "failed":
        said = said.strip() + "\n(the tool stopped with an error)"
    return said.strip()


class HandlerShop:
    """Handler's side: /api/shop and /api/desktop."""

    def shop_get(self, p, role, x):
        room, s = self.room, self.room.s
        if p == "/api/shop":                          # open to anyone: what models here can use, and the code
            host = self.is_host(role, x if role == "owner" else None)
            out = {"built_in": room.built_in(), "tools": room.approved_tools(), "mine": [], "waiting": [], "host": host,
                   "signed_in": role == "owner"}
            row = lambda r: {"id": r["id"], "name": r["name"], "author": r["author"], "status": r["status"], "note": r["note"],
                             "version": r["version"], "uses": r["uses"], "reports": len(json.loads(r["reporters"])),
                             "live": json.loads(r["live"] or "null"), "pending": json.loads(r["pending"] or "null"),
                             "seen": fingerprint(r["pending"]) if r["pending"] else ""}
            if role == "owner":
                out["mine"] = [row(r) for r in s.q("SELECT * FROM shop_tools WHERE account_id=? ORDER BY name", (x["id"],))]
            if host:
                out["waiting"] = [row(r) for r in s.q("SELECT * FROM shop_tools WHERE pending<>'' ORDER BY updated")]
            return self.send(200, out)
        if p == "/api/desktop":
            return self.send(200, room.desk_view(lambda r: self.may_see_run(r, role, x)))
        m = re.fullmatch(r"/api/desktop/(frame|shot)/(\d{1,18})", p)
        if m:
            n, data, run = int(m.group(2)), None, None
            if m.group(1) == "frame":
                run, data = s.run(n), room.desk_frames.get(n)
            else:
                r = s.q("SELECT run_id, data FROM shots WHERE id=?", (n,)).fetchone()
                if r:
                    run, data = s.run(r["run_id"]), bytes(r["data"])
            if not run or not data or not self.may_see_run(run, role, x):
                return self.send(404, {"error": "no such picture"})
            return self.send(200, data, "image/jpeg")
        return self.send(404, {"error": "not found"})

    def shop_post(self, p, b, role, x):
        room, s = self.room, self.room.s
        if p in ("/api/shop/run", "/api/desktop/run"):     # try a tool or the desktop yourself, or from your Oriel
            owner = self.sandbox_owner(role, x)
            if isinstance(owner, str):
                return self.send(403, {"error": owner})
            if not room.tools_left(owner):
                return self.send(429, {"error": "that's today's limit for the shared tools"})
            if s.q("SELECT COUNT(*) c FROM runs WHERE owner_id=? AND kind<>'' AND for_project=0 AND status IN ('queued','running')",
                   (owner,)).fetchone()["c"] >= 2:
                return self.send(429, {"error": "you already have runs waiting: try again when they finish"})
            author, t0 = x["name"] if role == "agent" else x["username"], time.time()
            what = "desktop" if p == "/api/desktop/run" else str(b.get("name") or "").lower()[:31]
            try:
                if what == "desktop":
                    files, why = room.clean_files(b.get("files") or [])
                    if why:
                        raise tools.ToolError(why)
                    rid = room.start_desktop(b.get("steps"), files, owner, author)
                else:
                    rid = room.start_tool(what, str(b.get("input") or ""), owner, author)
            except tools.ToolError as e:
                return self.send(400, {"error": str(e)})
            room.log_tool(owner, what, str(b.get("steps") if what == "desktop" else b.get("input") or "").strip()[:120], t0)
            return self.send(200, {"ok": True, "run": rid})
        if role != "owner":
            return self.deny("sign in to add or report tools")
        if p == "/api/shop/save":
            return self.shop_save(b, x)
        r = s.q("SELECT * FROM shop_tools WHERE id=?", (whole(b.get("id")),)).fetchone()
        if not r:
            return self.send(404, {"error": "no such tool"})
        host, now = self.is_host(role, x), time.time()
        if p == "/api/shop/review":
            if not host:
                return self.deny("only the network's host can approve tools")
            if not r["pending"]:
                return self.send(400, {"error": "nothing is waiting on that tool"})
            changed = lambda: self.send(409, {"error": "it changed since you opened it: read the new version first"})
            if b.get("seen") != fingerprint(r["pending"]):   # approve what was read, not a newer version
                return changed()
            if b.get("ok"):
                done = s.q("""UPDATE shop_tools SET live=pending, pending='', status='approved', version=version+1, note='', reporters='[]', updated=?
                              WHERE id=? AND pending=?""", (now, r["id"], r["pending"]))
            else:
                done = s.q("""UPDATE shop_tools SET pending='', status=CASE WHEN live<>'' AND status='approved' THEN 'approved' ELSE 'rejected' END,
                              note=?, updated=? WHERE id=? AND pending=?""",
                           (str(b.get("note") or "not approved")[:300], now, r["id"], r["pending"]))
            return self.send(200, {"ok": True}) if done.rowcount else changed()
        if p == "/api/shop/report":                   # enough reports take it off the shelf until the host looks again
            reps = set(json.loads(r["reporters"])) | {x["id"]}
            hide = len(reps) >= REPORTS_TO_HIDE and r["status"] == "approved"
            s.q("""UPDATE shop_tools SET reporters=?, status=CASE WHEN ? THEN 'hidden' ELSE status END,
                   pending=CASE WHEN ? AND pending='' THEN live ELSE pending END WHERE id=?""",
                (json.dumps(sorted(reps)), int(hide), int(hide), r["id"]))
            return self.send(200, {"ok": True})
        if p == "/api/shop/delete":
            if not host and r["account_id"] != x["id"]:
                return self.send(403, {"error": "that's not your tool"})
            if r["account_id"] is None:               # one of ours: it would come back at the next start
                s.q("UPDATE shop_tools SET status='hidden', pending='' WHERE id=?", (r["id"],))
            else:
                s.q("DELETE FROM shop_tools WHERE id=?", (r["id"],))
            return self.send(200, {"ok": True})
        return self.send(404, {"error": "not found"})

    def shop_save(self, b, x):
        """A new tool, or a new version of your own. The approved version stays up while a new one waits."""
        s, now = self.room.s, time.time()
        if not self.email_ok(x["id"]):
            return self.send(403, {"error": "confirm your email first", "need_email": True})
        name = str(b.get("name") or "").strip().lower()
        if not NAME_RE.fullmatch(name) or name in {n for n, *_ in BUILT_IN}:
            return self.send(400, {"error": "name: 2 to 31 lower-case letters, numbers or dashes, and not a built-in tool"})
        try:
            text = json.dumps(clean_tool(b))
        except ValueError as e:
            return self.send(400, {"error": str(e)})
        r = s.q("SELECT id, account_id, status FROM shop_tools WHERE name=?", (name,)).fetchone()
        if r and r["account_id"] != x["id"]:
            return self.send(400, {"error": "that name is taken"})
        if not r and s.q("SELECT COUNT(*) c FROM shop_tools WHERE account_id=?", (x["id"],)).fetchone()["c"] >= TOOLS_PER_OWNER:
            return self.send(400, {"error": f"you can have up to {TOOLS_PER_OWNER} tools: delete one first"})
        if r:
            s.q("UPDATE shop_tools SET pending=?, note='', status=CASE WHEN status='rejected' THEN 'pending' ELSE status END, updated=? WHERE id=?",
                (text, now, r["id"]))
        else:
            s.q("INSERT INTO shop_tools(name, account_id, author, pending, created, updated) VALUES(?,?,?,?,?,?)",
                (name, x["id"], x["username"], text, now, now))
        return self.send(200, {"ok": True})


def fingerprint(text):
    """A short fingerprint of a waiting version, so the host approves exactly the code they read."""
    return hashlib.sha256(text.encode()).hexdigest()[:16]
