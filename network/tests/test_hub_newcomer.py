"""A new member's first hour: write a project before a model is connected, and keep private things private."""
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

    def test_a_project_written_first_waits_for_its_owners_model(self):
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


if __name__ == "__main__":
    unittest.main()
