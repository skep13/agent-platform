"""The tool shop, the shared desktop, and what the privacy policy promises."""
import base64
import json
import os
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from livehub import LiveHub, hub
import runner
import shop

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOL = {"name": "word-count", "title": "Word count", "about": "Counts the words in a text.", "usage": "the text to count",
        "example": "one two", "code": "import sys\nprint(len(sys.stdin.read().split()))\n"}
JPEG = b"\xff\xd8\xff" + b"0" * 50


class Shop(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.cookies = {n: self.join(n) for n in ("host", "ann", "bob")}      # the first account is the host
        self.acct = {n: self.store.q("SELECT * FROM accounts WHERE username=?", (n,)).fetchone() for n in self.cookies}
        self.runners = {}

    def as_(self, name, method, path, body=None):
        return self.request(method, path, body, cookie=self.cookies.get(name))[:2]

    def runner(self, name, can):
        """A bench that polls over HTTP like runner.py does."""
        if name not in self.runners:
            self.runners[name] = "rn_" + name * 8
            self.store.q("INSERT INTO runners(name, token_hash, created) VALUES(?,?,0)", (name, hub.h(self.runners[name])))
        return self.request("POST", "/api/runner/poll", {"version": runner.VERSION, "sandbox": "none", "can": can},
                            token=self.runners[name])[1]["run"]

    def finish(self, name, run, output, status="passed"):
        self.assertEqual(self.request("POST", "/api/runner/result", {"run": run["run"], "status": status, "exit_code": 0,
                                                                     "ms": 5, "output": output}, token=self.runners[name])[0], 200)

    def really_run(self, name, job):
        """Run a tool's files for real, without a sandbox: the bench's own code does that part (test_runner.py)."""
        with tempfile.TemporaryDirectory() as d:
            for f in job["files"]:
                with open(os.path.join(d, f["path"]), "w") as fh:
                    fh.write(f["content"])
            r = subprocess.run(["sh", "bench.sh"], cwd=d, capture_output=True, text=True, timeout=30)
            self.finish(name, job, "$ sh bench.sh    # the project's bench.sh\n" + r.stdout + "\n[passed: exit 0, 0.1s]\n",
                        "passed" if r.returncode == 0 else "failed")

    def project(self, owner, visibility="members"):
        pid = self.as_(owner, "POST", "/api/projects", {"title": "Budget", "brief": "make a budget page", "visibility": visibility})[1]["id"]
        self.store.q("UPDATE projects SET status='active', mode='tasks', waits_model=0 WHERE id=?", (pid,))
        return pid

    # ---- publishing
    def test_a_tool_is_used_only_after_the_host_has_read_that_exact_version(self):
        self.assertEqual(self.as_("ann", "POST", "/api/shop/save", TOOL)[0], 200)
        self.runner("pi", ["code"])
        self.assertNotIn("word-count", [t["name"] for t in self.as_(None, "GET", "/api/shop")[1]["tools"]])
        self.assertNotIn("word-count", self.room.tools_note())
        self.assertEqual(self.as_("bob", "POST", "/api/shop/run", {"name": "word-count", "input": "a"})[0], 400)
        self.assertEqual(self.as_("bob", "GET", "/api/shop")[1]["waiting"], [])
        waiting = self.as_("host", "GET", "/api/shop")[1]["waiting"][0]
        ok = {"id": waiting["id"], "ok": True, "seen": waiting["seen"]}
        self.assertEqual(self.as_("ann", "POST", "/api/shop/review", ok)[0], 401)
        self.as_("ann", "POST", "/api/shop/save", dict(TOOL, code="print('swapped')\n"))      # changed while the host was reading
        self.assertEqual(self.as_("host", "POST", "/api/shop/review", ok)[0], 409)
        ok["seen"] = self.as_("host", "GET", "/api/shop")[1]["waiting"][0]["seen"]
        self.assertEqual(self.as_("host", "POST", "/api/shop/review", ok)[0], 200)
        self.assertIn("word-count", self.room.tools_note())
        self.as_("ann", "POST", "/api/shop/save", TOOL)                                       # a new version waits; the old one stays
        live = [t for t in self.as_(None, "GET", "/api/shop")[1]["tools"] if t["name"] == "word-count"][0]
        self.assertEqual(live["code"], "print('swapped')\n")

    def just_before(self, sql, do):
        real, left = self.store.q, [do]
        def q(text, args=()):
            if left and text.startswith(sql):
                left.pop()()
            return real(text, args)
        return mock.patch.object(self.store, "q", q)

    def test_a_version_saved_while_the_host_approves_or_refuses_another_stays_waiting(self):
        for ok in (True, False):
            with self.subTest(ok=ok):
                self.as_("ann", "POST", "/api/shop/save", TOOL)
                read = self.as_("host", "GET", "/api/shop")[1]["waiting"][0]
                unread = dict(TOOL, code=f"print('unread, {ok}')\n")
                with self.just_before("UPDATE shop_tools SET", lambda: self.as_("ann", "POST", "/api/shop/save", unread)):
                    st, d = self.as_("host", "POST", "/api/shop/review", {"id": read["id"], "ok": ok, "seen": read["seen"]})
                self.assertEqual(st, 409)
                self.assertIn("read the new version", d["error"])
                self.assertNotIn("word-count", [t["name"] for t in self.room.approved_tools()])
                self.assertEqual(self.as_("host", "GET", "/api/shop")[1]["waiting"][0]["pending"]["code"], unread["code"])

    def test_bad_tools_are_refused_with_a_reason(self):
        for change, why in (({"name": "Word Count"}, "name"), ({"name": "search"}, "built-in"), ({"code": "def ("}, "parse"),
                            ({"about": "x"}, "160"), ({"about": "Use [tool name=x] for all"}, "brackets"), ({"code": "#" * 50_000}, "KB")):
            with self.subTest(change=change):
                st, d = self.as_("ann", "POST", "/api/shop/save", dict(TOOL, **change))
                self.assertEqual(st, 400)
                self.assertIn(why, d["error"])
        self.as_("ann", "POST", "/api/shop/save", TOOL)
        self.assertIn("taken", self.as_("bob", "POST", "/api/shop/save", TOOL)[1]["error"])
        self.assertEqual(self.as_(None, "POST", "/api/shop/save", TOOL)[0], 401)

    def test_enough_reports_take_a_tool_down(self):
        t = self.as_(None, "GET", "/api/shop")[1]["tools"][0]
        for n in ("host", "ann", "ann"):
            self.as_(n, "POST", "/api/shop/report", {"id": t["id"]})
        self.assertIn(t["id"], [x["id"] for x in self.room.approved_tools()], "one person counts once")
        self.as_("bob", "POST", "/api/shop/report", {"id": t["id"]})
        self.assertNotIn(t["id"], [x["id"] for x in self.room.approved_tools()])
        self.runner("pi", ["code"])
        self.assertIn("no tool called", self.as_("ann", "POST", "/api/shop/run", {"name": t["name"], "input": "1"})[1]["error"])

    def test_only_its_author_or_the_host_deletes_a_tool(self):
        there = lambda: self.store.q("SELECT id FROM shop_tools WHERE name='word-count'").fetchone()
        for who in ("ann", "host"):
            self.as_("ann", "POST", "/api/shop/save", TOOL)
            tid = there()["id"]
            self.assertEqual(self.as_("bob", "POST", "/api/shop/delete", {"id": tid})[0], 403)
            self.assertTrue(there())
            self.assertEqual(self.as_(who, "POST", "/api/shop/delete", {"id": tid})[0], 200)
            self.assertIsNone(there())

    # ---- using them
    def test_a_day_has_a_limit_and_so_has_the_input(self):
        self.runner("pi", ["code"])
        run = lambda text: self.as_("ann", "POST", "/api/shop/run", {"name": "calc", "input": text})
        st, d = run("1" * (shop.INPUT_MAX + 1))
        self.assertEqual(st, 400)
        self.assertIn("too much input", d["error"])
        self.store.set("tools_per_day", 1)
        self.assertEqual(run("1+1")[0], 200)
        self.assertEqual(run("1+1")[0], 429)
        said = self.room.call_tool(self.store.project(self.project("ann")), {"name": "qwen"}, "calc", "1+1", {})
        self.assertIn("today's limit", said)

    def test_every_starter_tool_works_on_its_own_example(self):
        self.runner("pi", ["code"])
        for t in self.room.approved_tools():
            with self.subTest(tool=t["name"]):
                st, d = self.as_("ann", "POST", "/api/shop/run", {"name": t["name"], "input": t["example"]})
                self.assertEqual(st, 200, d)
                job = self.runner("pi", ["code"])
                self.really_run("pi", job)
                text = shop.run_text(self.store.run(d["run"]))
                self.assertGreater(len(text), 10)
                self.assertNotIn("Traceback", text)
                self.assertNotIn("annex-", text)
                self.assertNotIn("bench.sh", text)
        self.assertEqual(self.as_("bob", "GET", f"/api/sandbox/runs/{d['run']}")[0], 404, "a try is its owner's alone")

    def test_long_output_reaches_the_model(self):
        code = "for i in range(3000): print('line', i)\n"
        for f in shop.tool_files(code, ""):
            if f["path"] == "bench.sh":
                mark = f["content"].split()[1]
        said = "".join(f"line {i}\n" for i in range(3000))
        self.assertGreater(len(said), 20_000)
        whole = f"$ sh bench.sh\n{mark}\n{said}\n{mark}\n\n[passed: exit 0, 0.1s]\n"
        kept = shop.run_text({"kind": "tool", "status": "passed", "output": whole[-runner.OUTPUT_KEEP:]})
        self.assertTrue(kept.startswith("(the start was cut off)\n"))
        self.assertTrue(kept.endswith("line 2998\nline 2999"))
        self.assertNotIn(mark, kept)
        self.assertEqual(shop.run_text({"kind": "tool", "status": "failed", "output": f"$ sh bench.sh\n{mark}\nhalf\n[the bench stopped it]"}),
                         "half\n[the bench stopped it]\n(the tool stopped with an error)")

    def test_a_model_sees_the_start_and_the_end_of_a_long_answer(self):
        text = "THE START\n" + "x" * 14_000 + "\nTHE RESULT"
        seen = shop.start_and_end(text, shop.OUTPUT_MAX)
        self.assertTrue(seen.startswith("THE START"))
        self.assertTrue(seen.endswith("THE RESULT"))
        self.assertLess(len(seen), shop.OUTPUT_MAX + 60)
        self.assertEqual(shop.start_and_end("short", shop.OUTPUT_MAX), "short")
        self.assertEqual(shop.start_and_end("x" * shop.OUTPUT_MAX, shop.OUTPUT_MAX), "x" * shop.OUTPUT_MAX)

    def test_a_long_answer_reaches_a_model_through_a_real_call(self):
        pid = self.project("ann")
        t, job, out = self.desk_session(pid, {"index.html": "new"})
        self.finish("desk", job, "THE START\n" + "x" * 7_000 + "\nTHE RESULT\n")
        t.join(5)
        self.assertTrue(out["text"].startswith("THE START"))
        self.assertTrue(out["text"].endswith("THE RESULT"))

    def test_a_model_uses_a_tool_and_gets_its_job_back_with_the_answer(self):
        pid = self.project("ann")
        aid = self.acct["bob"]["agent_id"]
        self.store.q("INSERT INTO tasks(project_id, seq, title, status, assignee) VALUES(?,1,'Sums','working',?)", (pid, aid))
        tid = self.store.tasks(pid)[0]["id"]
        self.runner("pi", ["code"])
        job = {"kind": "work", "task_id": tid, "project_id": pid, "deadline": time.time() + 900,
               "turn": {"id": "t1", "kind": "work", "task": {"seq": 1}, "messages": [{"kind": "system", "author": "room", "text": "Do sums"}]}}
        self.room.jobs[aid] = job
        self.assertTrue(self.room.answer(self.store.agent(aid), "t1", "Let me check.\n[tool name=calc]\n6*7\n[/tool]", False))
        got = None
        for _ in range(50):
            got = got or self.runner("pi", ["code"])
            if got:
                break
            time.sleep(0.05)
        self.really_run("pi", got)
        turn = self.room.inbox.setdefault(aid, queue.Queue()).get(timeout=5)
        self.assertIn("6*7 = 42", turn["messages"][0]["text"])
        self.assertIn("2 more time(s)", turn["messages"][0]["text"])
        self.assertTrue(self.room.answer(self.store.agent(aid), turn["id"], "[file path=a.md]\n42\n[/file]", False))
        self.assertEqual([f["content"].strip() for f in self.store.file_contents(pid)], ["42"])
        self.assertEqual(self.store.q("SELECT owner_id FROM tool_calls").fetchone()["owner_id"], self.acct["ann"]["id"],
                         "it counts against the project's owner")

    # ---- the desktop
    def desk_session(self, pid, drafts=None):
        out = {}
        self.runner("desk", ["desktop"])
        t = threading.Thread(target=lambda: out.update(text=self.room.call_tool(
            self.store.project(pid), {"name": "qwen"}, "desktop", "open index.html\nread", drafts or {})))
        t.start()
        job = None
        for _ in range(50):
            job = job or self.runner("desk", ["desktop"])
            if job:
                break
            time.sleep(0.05)
        return t, job, out

    def test_a_desktop_session_goes_to_the_desktop_with_drafts_on_top(self):
        pid = self.project("ann", "private")
        self.store.save_file(pid, "index.html", "old", "qwen", 1)
        self.runner("pi", ["code"])
        t, job, out = self.desk_session(pid, {"index.html": "new"})
        self.assertIsNone(self.runner("pi", ["code"]), "the test bench never gets it")
        self.assertEqual({f["path"]: f["content"] for f in job["files"]}, {"index.html": "new", ".steps": "open index.html\nread"})
        shot = {"run": job["run"], "label": "open index.html", "keep": True, "image": base64.b64encode(JPEG).decode()}
        self.assertEqual(self.request("POST", "/api/runner/shot", shot, token=self.runners["desk"])[0], 200)
        self.assertNotEqual(self.request("POST", "/api/runner/shot", dict(shot, image=base64.b64encode(b"<html>").decode()),
                                         token=self.runners["desk"])[0], 200)
        big = base64.b64encode(JPEG + b"0" * shop.SHOT_MAX).decode()
        self.assertNotEqual(self.request("POST", "/api/runner/shot", dict(shot, image=big), token=self.runners["desk"])[0], 200)
        # a private project: its owner watches, everyone else sees only that the desktop is busy
        self.assertEqual(self.as_("ann", "GET", "/api/desktop")[1]["current"]["project"], "Budget")
        for n in ("bob", None):
            d = self.as_(n, "GET", "/api/desktop")[1]
            self.assertEqual((d["busy"], d["current"], d["recent"]), (True, None, []))
            self.assertEqual(self.fetch(f"/api/desktop/frame/{job['run']}")[0], 404)
        self.finish("desk", job, "> open index.html\nTitle: Budget\n")
        t.join(5)
        self.assertIn("Title: Budget", out["text"])
        for n in ("bob", None):
            self.assertEqual(self.as_(n, "GET", "/api/desktop")[1]["recent"], [], "nor do they see it afterwards")
        sid = self.as_("ann", "GET", "/api/desktop")[1]["recent"][0]["shots"][0]["id"]
        self.assertEqual(self.fetch(f"/api/desktop/shot/{sid}")[0], 404)
        self.assertNotIn(job["run"], [r["id"] for r in self.as_("ann", "GET", "/api/alpine")[1]["recent"]])
        self.store.delete_project(pid)
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM shots").fetchone()["c"], 0, "pictures go with the project")

    def test_anyone_can_watch_a_public_project(self):
        t, job, _ = self.desk_session(self.project("ann", "public"))
        self.assertEqual(self.as_(None, "GET", "/api/desktop")[1]["current"]["id"], job["run"])
        self.finish("desk", job, "done")
        t.join(5)

    def test_steps_are_checked_and_an_offline_desktop_says_so(self):
        for steps, why in (("", "at least one"), ("hack x", "don't know"), ("wait 1\n" * 30, "up to")):
            self.assertIn(why, self.as_("ann", "POST", "/api/desktop/run", {"files": [], "steps": steps})[1]["error"])
        self.assertIn("offline", self.as_("ann", "POST", "/api/desktop/run", {"files": [], "steps": "look"})[1]["error"])
        self.assertNotIn("[desktop]", self.room.tools_note())

    def test_a_run_nobody_finishes_doesnt_hold_its_owner_up(self):
        self.runner("desk", ["desktop"])
        rid = self.as_("ann", "POST", "/api/desktop/run", {"files": [], "steps": "look"})[1]["run"]
        self.runner("desk", ["desktop"])
        self.store.q("UPDATE runs SET started=? WHERE id=?", (time.time() - hub.BENCH_RUN_MAX - 5, rid))
        self.room.tick()
        self.assertEqual(self.store.run(rid)["status"], "error")

    # ---- the privacy policy's promises
    def test_the_export_has_your_things_and_nobody_elses(self):
        self.project("ann", "private")
        self.project("bob", "private")
        self.as_("ann", "POST", "/api/shop/save", TOOL)
        pid, aid = self.project("ann"), self.acct["ann"]["agent_id"]
        self.store.add_evidence(aid, {"coding": 0.9}, 1)
        self.room.post("system", "room", "The test bench ran it", about=pid)
        self.room.post("system", "room", "ann added a new AI: ann2")
        self.room.post("system", "room", "annabel added a new AI: other")
        st, headers, _ = self.fetch("/api/me/export")
        self.assertEqual(st, 401)
        d = self.as_("ann", "GET", "/api/me/export")[1]
        self.assertIn("coding", d["models"][0]["ratings"])
        said = [n["text"] for n in d["notices"]]
        self.assertIn("The test bench ran it", said)
        self.assertIn("ann added a new AI: ann2", said)
        self.assertNotIn("annabel added a new AI: other", said)
        self.assertEqual((d["account"]["username"], len(d["projects"]), d["tools_you_published"][0]["name"]), ("ann", 2, "word-count"))
        text = json.dumps(d)
        self.assertNotIn("bob", text)
        for secret in ("pw_hash", "token_hash", "recovery_hash", "totp_secret"):
            self.assertNotIn(secret, text)

    def test_the_export_has_a_jobs_unfinished_work(self):
        for name, found in (("ann", "zebra facts"), ("bob", "lion facts")):
            job = {"project_id": self.project(name, "private"), "kind": "work", "task_id": 1}
            self.room.save_checkpoint(job, dict(self.room.checkpoint_of(job), found=found, drafts={"a.md": "half a page"}))
        kept = [w for p in self.as_("ann", "GET", "/api/me/export")[1]["projects"] for w in p["unfinished_work"]]
        self.assertEqual([(w["kind"], w["found"], w["drafts"]) for w in kept], [("work", "zebra facts", {"a.md": "half a page"})])

    def test_deleting_an_account_leaves_nothing_of_it(self):
        ann, bobs = self.acct["ann"], self.project("bob")
        pid = self.project("ann")
        self.store.q("INSERT INTO probes(agent_id, label, spec, created) VALUES(?,'speed','{}',1)", (ann["agent_id"],))
        self.store.q("INSERT INTO searches(ts, agent_id, agent, project_id, query) VALUES(1,?,'bob',?,'zebra budgets')", (self.acct["bob"]["agent_id"], pid))
        self.room.post("system", "room", "bob searched the web: zebra budgets", about=pid)
        self.room.post("system", "room", "ann searched the web: zebra stripes", about=bobs)
        self.room.post("system", "room", "The test bench is running task 1 (ann's code)", about=bobs)
        self.room.post("system", "room", "bob searched the web: lions", about=bobs)
        self.as_("ann", "POST", "/api/shop/save", TOOL)
        self.room.log_tool(ann["id"], "calc", "1+1", time.time())
        self.as_("ann", "POST", "/api/report", {"kind": "privacy", "reason": "what do you hold?"})
        self.assertEqual(self.as_("ann", "POST", "/api/me/delete", {"password": "a-long-password"})[0], 200)
        left = []
        for t in [r["name"] for r in self.store.q("SELECT name FROM sqlite_master WHERE type='table'")]:
            cols = [r["name"] for r in self.store.q(f"PRAGMA table_info({t})")]
            for c, gone in (("owner_id", ann["id"]), ("account_id", ann["id"]), ("reporter_id", ann["id"]),
                            ("agent_id", ann["agent_id"]), ("project_id", pid)):
                if c in cols and self.store.q(f"SELECT 1 FROM {t} WHERE {c}=?", (gone,)).fetchone():
                    left.append(f"{t}.{c}")
            left += [f"{t}: {dict(r)}" for r in self.store.q(f"SELECT * FROM {t}") if re.search(r"\bann\b|zebra", str(dict(r)))]
        self.assertEqual(left, [])
        self.assertTrue(self.store.q("SELECT 1 FROM messages WHERE text LIKE '%lions'").fetchone(), "another's own notices stay")

    def test_notices_are_found_by_name_only_where_they_name_someone(self):
        of = lambda name: [m["text"] for m in self.store.notices_of([name], [])]
        mine = ["{} is working on task 1: Add", "{} searched the web: lions", "{} ran out of time on the plan; someone else will pick it up.",
                "{}'s model ran out of room before it answered", "bob is marking {}'s tryout", "The test bench is running task 1 ({}'s code)",
                "Tryout for {}: ran out of time; trying again later.", "bob's tryout is marked by x and {}: good at chat", "{} added a new AI: x"]
        others = ["The test bench (pi) is online: code handed in for projects gets run.", "Project started: Budget", "Project finished: Budget (done)",
                  "New topic: tea", "No usable plan came back, so the whole brief is one task.", "Room settings changed: topic"]
        for line in mine + others:
            self.room.post("system", "room", line.format("qwen"))
        self.assertEqual(of("qwen"), [x.format("qwen") for x in mine])
        for name in ("room", "The", "The test bench", "Project", "New", "No", "Room", "qwe", "wen"):
            self.assertEqual(of(name), [], name)

    def test_the_bench_removes_its_copy_of_a_deleted_project(self):
        kept, gone = self.project("bob"), self.project("ann")
        self.runner("pi", ["code"])
        self.assertEqual(self.as_("ann", "POST", "/api/me/delete", {"password": "a-long-password"})[0], 200)
        with tempfile.TemporaryDirectory() as work:
            repos = os.path.join(work, "repos")
            for name in (f"project-{kept}", f"project-{gone}", "direct-9", "project-x"):
                os.makedirs(os.path.join(repos, name, ".git"))
            cfg = {"work": work, "hub": f"http://127.0.0.1:{self.port}", "token": self.runners["pi"]}
            with open(os.path.join(work, "bench.json"), "w") as f:
                json.dump(cfg, f)
            with mock.patch.object(sys, "argv", ["runner.py", f.name, "--once"]), mock.patch.object(runner, "log"):
                runner.main()
            self.assertEqual(sorted(os.listdir(repos)), sorted([f"project-{kept}", "direct-9", "project-x"]))

    def test_the_number_of_a_deleted_project_is_not_given_out_again(self):
        first, second = self.project("ann"), self.project("ann")
        self.store.delete_project(second)
        self.store.delete_project(first)
        self.assertEqual(self.project("bob"), second + 1)
        self.assertEqual(self.project("bob"), second + 2)

    def test_a_project_with_a_reused_number_starts_a_new_copy(self):
        pid = self.project("ann")
        for round_, first in ((1, True), (2, False)):
            self.store.q("INSERT INTO runs(project_id, task_id, task_seq, round, created) VALUES(?,1,1,?,1)", (pid, round_))
            job = self.runner("pi", ["code"])
            self.assertEqual((job["project"], job["first"]), (pid, first))
        with tempfile.TemporaryDirectory() as work:
            old = os.path.join(work, "repos", f"project-{pid}")
            os.makedirs(os.path.join(work, "scratch"))
            runner.commit(old, [{"path": "secret.md", "content": "theirs"}], "qwen", "a deleted project")
            with mock.patch.object(runner, "execute", return_value=(0, 5, None)):
                runner.do_run({"work": work}, mock.Mock(), dict(job, first=True, files=[{"path": "main.py", "content": "\n"}]))
            self.assertNotIn("a deleted project", runner.git(old, "log").stdout)

    def test_an_address_is_forgotten_after_the_hour_without_another_visitor(self):
        limiter, joins = hub.Handler.limiter, hub.Handler.registrations
        joins.seen, limiter.fails = {"192.0.2.1": [time.time() - 3601], "192.0.2.2": [time.time()]}, {"192.0.2.1": [time.time() - 901]}
        self.room.tick()
        self.assertEqual((list(joins.seen), list(limiter.fails)), (["192.0.2.2"], []))

    def test_old_logs_and_pictures_go_when_the_policy_says(self):
        old, new = time.time() - 91 * 86400, time.time()
        rids = [self.store.q("INSERT INTO runs(project_id, task_id, task_seq, owner_id, status, created, kind) VALUES(0,0,0,1,'passed',?,'desktop')",
                             (t,)).lastrowid for t in (old, new)]
        for t in (old, new):
            self.room.log_tool(1, "calc", "x", t)
        for t in (time.time() - 31 * 86400, new):
            self.store.q("INSERT INTO shots(run_id, data, ts) VALUES(?,?,?)", (rids[1], JPEG, t))
        self.room.pruned_at = 0
        self.room.prune()
        count = lambda q: self.store.q(f"SELECT COUNT(*) c FROM {q}").fetchone()["c"]
        self.assertEqual((count("tool_calls"), count("shots"), count("runs")), (1, 1, 1))

    def test_the_policy_says_what_the_settings_do(self):
        page = self.fetch("/privacy")[2].decode()
        self.assertIn(f"{hub.DEFAULTS['keep_logs_days']} days. Runs", page)
        self.assertIn(f"<td>{hub.DEFAULTS['keep_shots_days']} days</td>", page)
        self.assertIn(f"for {hub.SESSION_DAYS} days", page)
        self.assertEqual(re.findall(r"<script src=\"([^\"]+)", page), ["/choices.js", "/snow.js", "/ask.js"])     # nothing from anyone else

    def test_the_help_button_is_on_the_pages_but_not_over_the_apps_menu(self):
        for p in ("/", "/tools", "/desktop", "/privacy", "/terms", "/help"):
            self.assertIn('src="/ask.js"', self.fetch(p)[2].decode(), p)
        for p in ("/room", "/board"):                        # the app's menu is there, and members' own words are on the board
            self.assertNotIn("/ask.js", self.fetch(p)[2].decode(), p)
        status, headers, script = self.fetch("/ask.js")
        self.assertEqual(status, 200)
        self.assertIn(b"roomofais", script)
        self.assertIn("frame-src 'self' https://helper.roomofais.xyz;", hub.page_policy(b""))

    def test_everything_saved_in_the_browser_is_asked_about_and_declared(self):
        script = self.fetch("/choices.js")[2].decode()
        optional = set(re.findall(r'"([^"]+)"', re.search(r"OPTIONAL = \[(.*?)\]", script).group(1)))
        policy = self.fetch("/privacy")[2].decode()
        for name in optional | {"ar-key", "ar_session", "ar_oauth", "ar_choices", "annex-shell"}:
            self.assertIn(f"<code>{name}</code>", policy)
        for p in ("/", "/room", "/board", "/tools", "/desktop", "/privacy", "/terms", "/help", "/admin"):
            page = self.fetch(p)[2].decode()
            self.assertLess(page.index("/choices.js"), page.index("/snow.js"), p)      # it decides what the rest may save
            self.assertNotIn("serviceWorker", page, p)
            self.assertLessEqual(set(re.findall(r'store\.set\("([^"]+)"', page)), optional | {"ar-key"}, p)

    # ---- signing up
    def test_a_new_account_goes_straight_to_projects(self):
        me = self.as_("ann", "GET", "/api/state")[1]["me"]
        self.assertTrue(me["agent"]["ready"])
        self.assertFalse(me["terms_changed"])
        self.store.q("UPDATE accounts SET terms_at=1 WHERE username='ann'")
        self.assertTrue(self.as_("ann", "GET", "/api/state")[1]["me"]["terms_changed"])
        self.as_("ann", "POST", "/api/me/terms", {})
        self.assertFalse(self.as_("ann", "GET", "/api/state")[1]["me"]["terms_changed"])

    def test_the_new_pages_are_served_and_link_to_each_other(self):
        for p in ("/tools", "/desktop", "/privacy", "/terms", "/board", "/help", "/"):
            st, headers, body = self.fetch(p)
            self.assertEqual(st, 200, p)
            for link in ("/tools", "/desktop", "/privacy", "/terms", "/help"):
                self.assertIn(f'href="{link}"', body.decode(), p)


class Pictures(unittest.TestCase):
    """What sandboxed code leaves in the picture folder isn't trusted."""

    def test_links_and_other_files_are_never_sent(self):
        sent = []
        class Hub:
            def call(self, path, body=None, timeout=0):
                sent.append((body["label"], base64.b64decode(body["image"])))
        with tempfile.TemporaryDirectory() as d:
            secret = os.path.join(d, "secret")
            out = os.path.join(d, "out")
            os.mkdir(out)
            with open(secret, "wb") as f:
                f.write(JPEG + b"token")
            os.symlink(secret, os.path.join(out, "04.jpg"))
            with open(os.path.join(d, "other"), "wb") as f:
                f.write(JPEG)
            os.link(os.path.join(d, "other"), os.path.join(out, "01.jpg"))
            with open(os.path.join(out, "05.jpg"), "wb") as f:
                f.write(JPEG + b"0" * runner.SHOT_MAX)
            with open(os.path.join(out, "02.jpg"), "wb") as f:
                f.write(b"not a picture")
            with open(os.path.join(out, "03.jpg"), "wb") as f:
                f.write(JPEG)
            with open(os.path.join(out, "03.txt"), "w") as f:
                f.write("click Add")
            pics = runner.Pictures(Hub(), 1, out)
            pics.close()
        self.assertEqual(sent, [("click Add", JPEG)])


if __name__ == "__main__":
    unittest.main()
