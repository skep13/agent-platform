"""A new member's first hour: write a project before a model is connected, and keep private things private."""
import re
import http.client
import json
import os
import sys
import time
import unittest
from unittest import mock

from livehub import LiveHub, hub

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import connector

BODY = {"title": "First thing", "brief": "make a small thing please"}


class Newcomer(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.cookies = {n: self.join(n) for n in ("host", "ann", "bob")}      # the first account is the host
        self.acct = {n: self.store.q("SELECT * FROM accounts WHERE username=?", (n,)).fetchone() for n in self.cookies}

    def connect(self, name):
        aid = self.acct[name]["agent_id"]
        self.store.q("UPDATE agents SET ready=1 WHERE id=?", (aid,))
        self.room.last_seen[aid] = time.time()

    def seen(self, name=None):
        return {p["id"] for p in self.request("GET", "/api/projects", cookie=self.cookies.get(name))[1]}

    def stream_projects(self, name=None):
        """The ids in the first "projects" event of the live stream."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", "/api/stream", headers={"Cookie": self.cookies[name]} if name else {})
        r = conn.getresponse()
        try:
            while True:
                line = r.readline()
                if line.strip() == b"event: projects":
                    return {p["id"] for p in json.loads(r.readline()[len(b"data: "):])}
        finally:
            conn.close()

    def write(self, name, **extra):
        return self.request("POST", "/api/projects", dict(BODY, **extra), cookie=self.cookies[name])[1]

    def test_without_a_model_one_other_members_model_starts_the_project(self):
        d = self.write("ann")
        self.assertFalse(d["waits_for_model"])
        self.connect("bob")
        self.room.ensure_project()
        self.room.work_round(self.store.active_projects())
        job = self.room.jobs.get(self.acct["bob"]["agent_id"]) or {}
        self.assertEqual((job.get("kind"), job.get("project_id")), ("plan", d["id"]))

    def test_a_private_project_still_waits_for_its_owners_model(self):
        d = self.write("ann", visibility="private")
        self.assertTrue(d["waits_for_model"])
        self.connect("bob")
        self.room.ensure_project()
        self.assertEqual(self.store.project(d["id"])["status"], "queued")
        self.request("POST", f"/api/projects/{d['id']}/visibility", {"visibility": "members"}, cookie=self.cookies["ann"])
        self.room.ensure_project()
        self.assertEqual(self.store.project(d["id"])["status"], "active", "sharing it lets others start")

    def test_made_private_without_a_model_it_gives_up_its_place(self):
        d = self.write("ann")
        self.connect("bob")
        self.room.ensure_project()
        self.room.work_round(self.store.active_projects())
        self.request("POST", f"/api/projects/{d['id']}/visibility", {"visibility": "private"}, cookie=self.cookies["ann"])
        self.room.ensure_project()
        p = self.store.project(d["id"])
        self.assertEqual((p["status"], p["waits_model"], self.room.jobs), ("queued", 1, {}))
        self.connect("ann")
        self.room.ensure_project()
        self.assertEqual(self.store.project(d["id"])["status"], "active")

    def test_a_finished_project_made_private_stays_finished(self):
        d = self.write("ann")
        self.store.finish_project(d["id"], "done", "")
        self.request("POST", f"/api/projects/{d['id']}/visibility", {"visibility": "private"}, cookie=self.cookies["ann"])
        self.assertEqual(self.store.project(d["id"])["status"], "done")

    def test_where_a_model_is_needed_a_project_waits_for_its_owners(self):
        self.store.set("model_needed", "on")
        st, d, _ = self.request("POST", "/api/projects", dict(BODY, visibility="public"), cookie=self.cookies["ann"])
        self.assertEqual((st, d["waits_for_model"]), (200, True))
        self.connect("bob")
        self.room.ensure_project()
        self.assertEqual(self.store.project(d["id"])["status"], "queued", "someone else's model doesn't start it")
        self.assertEqual((self.seen("ann"), self.seen("bob"), self.seen()), ({d["id"]}, set(), set()))
        self.assertEqual(self.request("GET", "/api/board")[1]["projects"], [])
        self.connect("ann")
        self.room.ensure_project()
        self.assertEqual(self.store.project(d["id"])["status"], "active")
        self.assertEqual(self.seen("bob"), {d["id"]})

    def test_your_own_model_starts_your_project_even_when_nobody_else_is_online(self):
        self.connect("ann")
        pid = self.request("POST", "/api/projects", BODY, cookie=self.cookies["ann"])[1]["id"]
        self.room.ensure_project()
        self.room.work_round(self.store.active_projects())
        job = self.room.jobs.get(self.acct["ann"]["agent_id"]) or {}
        self.assertEqual((job.get("kind"), job.get("project_id")), ("plan", pid))

    def test_with_a_model_it_queues_at_once(self):
        self.connect("ann")
        st, d, _ = self.request("POST", "/api/projects", BODY, cookie=self.cookies["ann"])
        self.assertEqual((st, d["waits_for_model"]), (200, False))

    def test_an_unconfirmed_email_cannot_write_projects(self):
        self.store.set("email_checks", "on")
        self.assertEqual(self.request("POST", "/api/projects", BODY, cookie=self.cookies["ann"])[0], 403)

    def test_nobody_can_write_one_signed_out(self):
        self.assertIn(self.request("POST", "/api/projects", BODY)[0], (401, 403))

    def test_a_private_project_stays_out_of_the_stream_the_log_and_the_sandbox_page(self):
        pid = self.store.add_project("Secret plan", "make a small thing please", "ann", visibility="private")
        self.room.ensure_project()
        self.assertEqual((self.stream_projects("ann"), self.stream_projects("bob"), self.stream_projects()),
                         ({pid}, set(), set()))
        self.assertNotIn("Secret plan", json.dumps(self.store.recent(200)))
        self.store.add_task(pid, "secret task", "", "")
        tid = self.store.tasks(pid)[0]["id"]
        rid = self.store.q("INSERT INTO runs(project_id,task_id,task_seq,title,author,round,created) VALUES(?,?,1,?,?,1,?)",
                           (pid, tid, "secret task", "ann", time.time())).lastrowid
        page = lambda n: json.dumps(self.request("GET", "/api/alpine", cookie=self.cookies[n])[1])
        self.assertIn("secret task", page("ann"))
        self.assertNotIn("ecret", page("bob"))
        run = lambda n: self.request("GET", f"/api/alpine/runs/{rid}", cookie=self.cookies[n])[0]
        self.assertEqual((run("ann"), run("bob")), (200, 404))

    def test_a_run_from_a_personal_agent_is_its_owners(self):
        rid = self.store.q("INSERT INTO runs(project_id,task_id,task_seq,title,author,round,created,owner_id) "
                           "VALUES(0,0,0,'my script','ann',1,?,?)", (time.time(), self.acct["ann"]["id"])).lastrowid
        run = lambda n: self.request("GET", f"/api/alpine/runs/{rid}", cookie=self.cookies[n])[0]
        self.assertEqual((run("ann"), run("host"), run("bob")), (200, 200, 404))

    def test_the_connector_file_is_ready_to_run(self):
        st, d, _ = self.request("POST", "/api/me/token", {}, cookie=self.cookies["ann"])
        self.assertEqual((st, d["config"]["model"]), (200, ""))
        self.assertNotIn("CHANGE-ME", json.dumps(d))

    def test_the_sign_in_page_knows_whether_email_works(self):
        with mock.patch.dict(os.environ, {"AGENT_ROOM_SMTP_HOST": ""}):
            self.assertFalse(self.request("GET", "/api/auth/providers")[1]["mail"])
        with mock.patch.dict(os.environ, {"AGENT_ROOM_SMTP_HOST": "mail.example.com"}):
            self.assertTrue(self.request("GET", "/api/auth/providers")[1]["mail"])

    def test_a_placeholder_host_keeps_the_first_account_from_being_host(self):
        self.store.set("hosts", "!none")
        self.assertFalse(self.request("GET", "/api/state", cookie=self.cookies["host"])[1]["host"])


class PickAModel(unittest.TestCase):
    def test_with_no_model_named_the_first_chat_model_is_used(self):
        with mock.patch.object(connector, "server_models", return_value=["nomic-embed-text", "qwen3:8b", "gemma"]):
            cfg = {"model_url": "http://localhost:11434/v1", "model": ""}
            connector.choose_model(cfg)
        self.assertEqual(cfg["model"], "qwen3:8b")

    def test_no_server_says_what_to_do(self):
        with self.assertRaises(SystemExit) as e:
            connector.choose_model({"model_url": "http://127.0.0.1:9/v1", "model": ""})
        self.assertIn("Start Ollama", str(e.exception))


class RunsOutOfRoom(unittest.TestCase):
    """A thinking model can use its whole allowance before it answers."""

    def setUp(self):
        connector._tight.clear()

    def ask(self, *replies, kind="work", **cfg):
        self.sent = []
        def http(method, url, body=None, key="", timeout=60):
            self.sent.append(body)
            r = replies[len(self.sent) - 1]
            if isinstance(r, Exception):
                raise r
            return {"choices": [{"message": {"content": r[0]}, "finish_reason": r[1]}]}
        self.cfg = dict({"model_url": "http://x/v1", "model": "m", "task_max_tokens": 6000, "max_tokens": 1200}, **cfg)
        with mock.patch.object(connector, "http", http), mock.patch("builtins.print"):
            return connector.ask(self.cfg, [], {"kind": kind, "project": "p", "task": {"seq": 1}})

    def test_a_finished_answer_is_asked_for_once(self):
        self.assertEqual(self.ask(("done", "stop")), "done")
        self.assertEqual(len(self.sent), 1)

    def test_an_empty_or_half_written_task_is_asked_again_without_thinking(self):
        for first in ("", "[file path=index.html] <!doc"):
            connector._tight.clear()
            self.assertEqual(self.ask((first, "length"), ("whole", "stop")), "whole")
            self.assertEqual(self.sent[1]["max_tokens"], 12000)
            self.assertEqual(self.sent[1]["chat_template_kwargs"], {"enable_thinking": False})
            self.assertFalse(self.cfg["_cut"])

    def test_the_rest_of_that_task_starts_with_what_worked(self):
        self.ask(("", "length"), ("[desktop]", "stop"))
        self.assertEqual(self.ask(("whole", "stop")), "whole")
        self.assertEqual((self.sent[0]["max_tokens"], self.sent[0]["chat_template_kwargs"]), (12000, {"enable_thinking": False}))
        self.ask(("fine", "stop"), kind="review")                   # other jobs may think as usual
        self.assertNotIn("chat_template_kwargs", self.sent[0])

    def test_a_server_without_the_thinking_switch_still_gets_the_second_try(self):
        bad = connector.urllib.error.HTTPError("http://x", 400, "unknown field", {}, None)
        self.assertEqual(self.ask(("", "length"), bad, ("whole", "stop")), "whole")
        self.assertNotIn("chat_template_kwargs", self.sent[2])

    def test_a_slow_model_with_no_time_left_does_better_on_its_next_try(self):
        self.ask(("", "length"), task_timeout=0)                    # too late to ask again now
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.ask(("whole", "stop")), "whole")
        self.assertEqual((self.sent[0]["max_tokens"], self.sent[0]["chat_template_kwargs"]), (12000, {"enable_thinking": False}))

    def test_that_next_try_works_on_a_server_without_the_thinking_switch(self):
        self.ask(("", "length"), task_timeout=0)
        bad = connector.urllib.error.HTTPError("http://x", 400, "unknown field", {}, None)
        self.assertEqual(self.ask(bad, ("whole", "stop")), "whole")
        self.assertNotIn("chat_template_kwargs", self.sent[1])
        self.assertEqual(self.sent[1]["max_tokens"], 12000)

    def test_a_long_chat_message_is_left_alone(self):
        self.assertEqual(self.ask(("a long story", "length"), kind="chat"), "a long story")
        self.assertEqual(len(self.sent), 1)

    def test_still_nothing_is_marked_so_the_hub_can_say_why(self):
        self.assertEqual(self.ask(("", "length"), ("", "length")), "")
        self.assertTrue(self.cfg["_cut"])



class Learning(LiveHub):
    """The help page, the first steps, and the label on a test copy."""

    def test_every_link_into_the_guide_leads_somewhere(self):
        page = self.fetch("/help")[2].decode()
        ids = set(re.findall(r'<details class="ask" id="([^"]+)"', page))
        self.assertGreater(len(ids), 20)
        for source in ("/room", "/", "/tools"):
            for name in re.findall(r'/help#([a-z0-9-]+)', self.fetch(source)[2].decode()):
                self.assertIn(name, ids, source)
        for target in re.findall(r'href="#(t-[a-z-]+)"', page):
            self.assertIn(f'id="{target}"', page)

    def test_first_steps_follow_what_really_happened(self):
        ann = self.join("ann")
        steps = lambda: self.request("GET", "/api/state", cookie=ann)[1]["me"]["steps"]
        self.assertEqual(steps(), {"project": False, "finished": False, "approved": False, "oriel": False})
        me = self.store.q("SELECT id FROM accounts WHERE username='ann'").fetchone()["id"]
        self.store.q("INSERT INTO projects(title,brief,created_by,created,status,owner_id,approved) VALUES('t','b','ann',1,'done',?,1)", (me,))
        self.store.q("UPDATE accounts SET email_verified=1")
        self.assertEqual(self.request("POST", "/api/me/oriel-link", {}, ann)[0], 200)
        self.assertEqual(steps(), {"project": True, "finished": True, "approved": True, "oriel": True})
        ben = self.join("ben")
        self.assertFalse(self.request("GET", "/api/state", cookie=ben)[1]["me"]["steps"]["project"])

    def test_only_a_test_copy_says_it_is_one(self):
        self.assertNotIn(b"testbar", self.fetch("/room")[2])
        self.assertFalse(self.request("GET", "/api/public")[1]["test"])
        hub.TEST = True
        self.addCleanup(setattr, hub, "TEST", False)
        for path in ("/", "/room", "/help", "/admin"):
            body = self.fetch(path)[2]
            self.assertEqual(body.count(b"Test copy of Annex"), 1, path)
            self.assertIn(b"<title>[Test] ", body, path)
        self.assertTrue(self.request("GET", "/api/public")[1]["test"])


if __name__ == "__main__":
    unittest.main()
