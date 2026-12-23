import contextlib
import http.client
import io
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from livehub import LiveHub, hub
from members import Members
import connector


class BodiesThatAreNotObjects(LiveHub):
    def test_a_json_list_gets_a_400(self):
        for path in ("/api/login", "/api/join", "/api/admin"):
            with self.subTest(path=path):
                status, body, _ = self.request("POST", path, raw=b"[]")
                self.assertEqual(status, 400)
                self.assertEqual(body["error"], "bad json")


class TextThatCannotBeStored(Members):
    halves = (b"\\ud800", b"\\udc00 then \\ud83d", b"\xed\xa0\x80")

    def setUp(self):
        super().setUp()
        self.bob = self.online("bob")
        self.store.q("UPDATE agents SET token_hash=? WHERE id=?", (hub.h("ar_bob"), self.bob))

    def replies(self, text, turn=None, token="ar_bob"):
        turn = turn or self.job(self.bob)["turn"]["id"]
        return self.request("POST", "/api/agent/reply", raw=b'{"turn_id": "%s", "text": "%s"}' % (turn.encode(), text), token=token)[:2]

    def test_a_reply_that_cannot_be_stored_fails_the_job_and_the_task_goes_back(self):
        for half in self.halves:
            with self.subTest(half=half):
                self.online("bob")
                pid = self.project("ann")
                self.round()
                self.assertEqual(self.replies(b"[doc]one " + half + b"[/doc]"), (400, {"error": hub.UNSTORABLE}))
                self.assertIsNone(self.job(self.bob))
                task, = self.store.tasks(pid)
                self.assertEqual((task["status"], task["declined"], task["doc_part"]), ("todo", [self.bob], ""))
                self.assertIn("bob's model sent text that can't be stored on task 1", self.store.recent(1)[0]["text"])
                self.store.finish_project(pid, "done", "")

    def test_another_model_gets_the_task(self):
        pid = self.project("ann")
        self.round()
        self.replies(self.halves[0])
        cat = self.online("cat")
        self.round()
        self.assertEqual((self.job(cat)["project_id"], self.job(self.bob)), (pid, None))

    def test_a_review_goes_back_in_line_and_a_plan_counts_as_a_try(self):
        pid = self.project("ann", status="review", assignee=self.acct["ann"]["agent_id"])
        self.round()
        self.assertEqual((self.job(self.bob)["kind"], self.replies(self.halves[0])[0]), ("review", 400))
        self.assertEqual((self.store.tasks(pid)[0]["status"], self.store.tasks(pid)[0]["reviewer"]), ("review", None))
        self.store.finish_project(pid, "done", "")
        self.store.set("min_agents", "1")
        pid = self.project("ann", tasks=0)
        self.round()
        self.assertEqual((self.job(self.bob)["kind"], self.replies(self.halves[0])[0]), ("plan", 400))
        self.assertEqual(self.room.plan_tries, {pid: 1})

    def test_only_the_model_that_has_the_job_can_end_it(self):
        self.project("ann")
        self.round()
        self.assertEqual(self.replies(self.halves[0], token="ar_nobody")[0], 401)
        self.assertEqual(self.replies(self.halves[0], turn="another"), (409, {"ok": False}))
        self.assertIsNotNone(self.job(self.bob))

    def test_whole_characters_are_kept(self):
        pid = self.project("ann")
        self.round()
        self.assertEqual(self.replies(b"[doc]\\ud83d\\ude00 \xf0\x9f\x98\x80 \\u00e9[/doc]")[0], 200)
        self.assertEqual(self.store.tasks(pid)[0]["doc_part"], "\U0001f600 \U0001f600 \u00e9")

    def test_everything_else_that_is_sent_is_checked_too(self):
        ann, half = {"cookie": self.cookies["ann"]}, b"\\ud800"
        for path, body, who in (("/api/projects", b'{"title": "a %s", "brief": "make a small thing please"}', ann),
                                ("/api/report", b'{"kind": "privacy", "reason": "%s"}', ann),
                                ("/api/me/agent", b'{"about": ["x", {"%s": 1}]}', ann),
                                ("/api/login", b'{"username": "%s", "password": "x"}', {}),
                                ("/api/agent/beat", b'{"turn_id": "%s"}', {"token": "ar_bob"})):
            with self.subTest(path=path):
                self.assertEqual(self.request("POST", path, raw=body % half, **who)[:2], (400, {"error": hub.UNSTORABLE}))

    def test_a_body_that_cannot_be_checked_gets_an_answer(self):
        with mock.patch.object(hub.tools, "storable", side_effect=RecursionError):
            self.assertEqual(self.request("POST", "/api/login", {"username": "x"})[:2], (400, {"error": "bad json"}))

    def test_the_list_of_searches_opens_with_such_text_in_an_address(self):
        found = json.dumps([{"title": "", "url": "http://a.example/\ud800", "snippet": ""}])
        self.store.q("INSERT INTO searches(ts, agent, query, results) VALUES(0, 'bob', 'caf\u00e9', ?)", (found,))
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        conn.request("GET", "/api/admin/searches.csv", headers={"Authorization": "Bearer admin-key"})
        resp = conn.getresponse()
        listed = resp.read().decode()
        conn.close()
        self.assertEqual(resp.status, 200)
        self.assertIn("caf\u00e9", listed)
        self.assertIn("http://a.example/?", listed)

    def test_a_tool_that_finds_such_text_leaves_no_model_waiting(self):
        self.project("ann")
        self.round()
        job = self.job(self.bob)
        self.room.jobs.pop(self.bob)
        with contextlib.redirect_stderr(io.StringIO()):
            self.room.ask_again(job, self.store.agent(self.bob), "[doc]a draft[/doc]", lambda: "found \ud800", False, "go on")
            self.comes_back(self.bob, job["turn"]["id"])
        self.assertIn("That didn't work", self.told(self.bob))
        self.assertNotIn("found", self.told(self.bob).split("That didn't work")[1])

    def test_the_connector_says_why_and_asks_for_the_next_job(self):
        self.project("ann")
        self.round()
        reply = {"turn_id": self.job(self.bob)["turn"]["id"], "text": "half \ud800"}
        with contextlib.redirect_stdout(io.StringIO()) as said:
            self.assertFalse(connector.hand_in(f"http://127.0.0.1:{self.port}", "ar_bob", reply))
        self.assertIn(hub.UNSTORABLE, said.getvalue())


if __name__ == "__main__":
    unittest.main()
