import os
import socket
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import auth
import hub
import tools
from members import Members

HUGE_NUMBER = "9" * 5000
TOO_LARGE = ("1" + "0" * 400, "9" * 5000, "1e400", "-1e400", "Infinity", "NaN", str(2 ** 63), "1e30")


class HugeNumbersInReplies(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = hub.Store(os.path.join(self.tmp.name, "room.db"))
        self.room = hub.Room(self.store)
        self.pid = self.store.add_project("Test", "a brief that is long enough", "tester")
        self.store.start_next_project()
        self.agent = {"id": 1, "name": "Alpha"}

    def test_plan_with_a_huge_after_number_still_makes_tasks(self):
        job = {"kind": "plan", "project_id": self.pid, "task_id": None}
        self.room.finish_job(job, self.agent, f"[task skill=coding after={HUGE_NUMBER}] Build it :: all of it", False)
        self.assertEqual([t["title"] for t in self.store.tasks(self.pid)], ["Build it"])

    def test_long_after_number_is_not_cut_down_to_its_first_digits(self):
        job = {"kind": "plan", "project_id": self.pid, "task_id": None}
        plan = "[task skill=coding] First :: one\n[task skill=coding after=0000000012345] Second :: two"
        self.room.finish_job(job, self.agent, plan, False)
        self.assertEqual([t["after"] for t in self.store.tasks(self.pid)], [0, 0])

    def test_verdict_with_a_huge_idea_number_is_ignored(self):
        job = {"kind": "novelty", "project_id": self.pid, "task_id": None, "round": 1, "step": "check", "idea_ids": []}
        self.room.finish_job(job, self.agent, f"[new idea={HUGE_NUMBER}] looks new", False)
        self.assertEqual(self.room.research_tries[(self.pid, 1, "check")], 1)


class NumbersOverHttp(Members):
    def setUp(self):
        super().setUp()
        self.runner = "rn_test"
        self.store.q("INSERT INTO runners(name, token_hash, created) VALUES('box', ?, 1)", (hub.h(self.runner),))

    def test_a_number_that_does_not_fit_is_answered_and_never_drops_the_connection(self):
        ann, bob = self.cookies["ann"], self.acct["bob"]["agent_id"]
        theirs = {"token": self.runner}
        for path, body, who in (("/api/me/agent", '{"lend_hours": {"hours": %s}}', {"cookie": ann}),
                                ("/api/me/agent", '{"agent_id": %s}', {"cookie": ann}),
                                ("/api/report", '{"kind": "project", "reason": "x", "id": %s}', {"cookie": ann}),
                                ("/api/shop/report", '{"id": %s}', {"cookie": ann}),
                                ("/api/admin", '{"action": "rounds", "project": %s, "max_rounds": 3}', {"cookie": ann}),
                                ("/api/runner/result", '{"run": %s}', theirs), ("/api/runner/log", '{"run": %s}', theirs)):
            for number in TOO_LARGE:
                for given in (number, f'"{number}"'):
                    with self.subTest(path=path, given=given[:12], length=len(given)):
                        status, said, _ = self.request("POST", path, raw=(body % given).encode(), **who)
                        self.assertIn(status, (400, 403, 404, 409), said)
        self.assertEqual(self.store.agent(bob)["lend_hours"], "")

    def test_the_result_of_a_run_with_impossible_numbers_is_still_a_result(self):
        run = self.store.q("INSERT INTO runs(project_id, task_id, task_seq, status, runner, created) VALUES(0,0,0,'running','box',1)").lastrowid
        body = f'{{"run": {run}, "status": "failed", "exit_code": "{HUGE_NUMBER}", "ms": "{2 ** 63}"}}'
        self.assertEqual(self.request("POST", "/api/runner/result", raw=body.encode(), token=self.runner)[0], 200)
        saved = self.store.run(run)
        self.assertEqual((saved["status"], saved["exit_code"], saved["ms"]), ("failed", None, 0))

    def test_an_id_in_an_address_that_does_not_fit_is_not_there(self):
        far = "9" * 30
        for method, path in (("GET", f"/api/projects/{far}"), ("GET", f"/api/projects/{far}/zip"), ("GET", f"/api/projects/1/uploads/{far}"),
                             ("GET", f"/api/desktop/shot/{far}"), ("GET", f"/api/alpine/runs/{far}"),
                             ("POST", f"/api/projects/{far}/visibility"), ("POST", f"/api/projects/{far}/uploads"),
                             ("POST", f"/api/host/reports/{far}")):
            with self.subTest(path=path):
                body = {} if method == "POST" else None
                self.assertEqual(self.request(method, path, body, token="admin-key")[0], 404)
        for method, path in (("GET", f"/api/sandbox/runs/{far}"), ("POST", f"/api/handoffs/{far}/take")):
            with self.subTest(path=path):
                self.assertEqual(self.request(method, path, {} if method == "POST" else None, cookie=self.cookies["ann"])[0], 404)

    def test_a_length_that_is_no_length_is_refused(self):
        for path in ("/api/login", f"/api/projects/{self.project('ann')}/uploads"):
            for length in ("-5", "x", "9" * 5000):
                with self.subTest(path=path, length=length[:5]), socket.create_connection(("127.0.0.1", self.port), 5) as s:
                    s.sendall(f"POST {path} HTTP/1.0\r\nCookie: {self.cookies['ann']}\r\nContent-Length: {length}\r\n\r\n".encode())
                    self.assertIn(b" 400 ", s.recv(1000).split(b"\r\n")[0])

    def test_an_app_version_with_a_huge_number_is_compared(self):
        self.store.set("app_version", "1.2.3")
        self.assertEqual(hub.vtuple(HUGE_NUMBER), (999999999,))
        self.assertEqual(hub.vtuple("1.2.3"), (1, 2, 3))

    def test_a_port_that_is_no_port_is_said_to_be_wrong(self):
        for url in ("http://example.com:99999/", "http://example.com:x/", "http://[::1/"):
            with self.subTest(url=url):
                status, said, _ = self.request("POST", "/api/tools/read-page", {"url": url}, cookie=self.cookies["ann"])
                self.assertEqual((status, said["error"]), (400, "give a full http:// or https:// address"))

    def test_a_code_in_other_digits_is_wrong_not_an_error(self):
        self.assertEqual(auth.totp_check(auth.totp_secret(), "\u00b2" * 6), 0)

    def test_a_number_that_does_not_fit_is_refused_where_replies_are_read(self):
        for number in TOO_LARGE:
            with self.subTest(number=number[:12]), self.assertRaises(ValueError):
                tools.read_json(f'{{"a": [{number}]}}')

    def test_numbers_that_fit_are_taken_as_they_are(self):
        self.assertEqual(tools.read_json(b'{"a": 9223372036854775807, "b": -1.5}'), {"a": 2 ** 63 - 1, "b": -1.5})
        self.assertEqual([tools.whole(x) for x in ("7", 7.9, True, None, "x", [])], [7, 7, 1, 0, 0, 0])


if __name__ == "__main__":
    unittest.main()
