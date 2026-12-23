"""Every request gets an answer, whatever is in it: a dropped connection looks like the network is down."""
import contextlib
import io
import unittest

from livehub import LiveHub

HUGE = "9" * 23        # more digits than the database's numbers hold


class Answers(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.cookie = self.join("ann")
        self.log = io.StringIO()
        quiet = contextlib.redirect_stderr(self.log)
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def test_numbers_too_big_for_the_database(self):
        for path in (f"/api/projects/{HUGE}", f"/api/projects/{HUGE}/zip", f"/api/sandbox/runs/{HUGE}", f"/api/desktop/shot/{HUGE}"):
            self.assertIn(self.request("GET", path, cookie=self.cookie)[0], (400, 404), path)
        self.assertIn(self.request("POST", f"/api/projects/{HUGE}/cancel", {}, cookie=self.cookie)[0], (400, 403, 404))

    def test_a_tool_id_that_is_not_a_number(self):
        for bad in ("\x00", "nope", [], [1], {"a": 1}, "9" * 30, -1, 1.5, True):
            for what in ("review", "report", "delete"):
                self.assertEqual(self.request("POST", f"/api/shop/{what}", {"id": bad}, cookie=self.cookie)[0], 404, (what, bad))

    def test_a_tool_id_too_big_to_read_is_refused_with_the_whole_request(self):
        for what in ("review", "report", "delete"):
            self.assertEqual(self.request("POST", f"/api/shop/{what}", {"id": 10 ** 30}, cookie=self.cookie)[0], 400, what)

    def test_half_a_character(self):
        for path in ("/api/login", "/api/reset", "/api/invite-info", "/api/projects"):
            body = {"username": "\ud83d", "password": "\ud83d", "code": "\ud83d", "title": "\ud83d", "brief": "\ud83d" * 40}
            self.assertGreaterEqual(self.request("POST", path, body, cookie=self.cookie)[0], 400, path)

    def test_too_big_says_so(self):
        st, d, _ = self.request("POST", "/api/projects", {"title": "x", "brief": "x" * 3_000_000}, cookie=self.cookie)
        self.assertEqual(st, 413)
        self.assertIn("too big", d["error"])

    def test_a_refused_upload_says_why(self):
        other = self.join("bob")
        pid = self.request("POST", "/api/projects", {"title": "Mine", "brief": "make a small thing please"}, cookie=self.cookie)[1]["id"]
        st, d = self.upload(pid, "notes.txt", b"x" * 3_000_000, other)
        self.assertEqual((st, d["error"]), (403, "only the project's owner can add files to it"))
        self.assertEqual(self.upload(pid, "notes.txt", b"x" * 12_000_000, self.cookie)[0], 413)
        self.assertEqual(self.upload(pid, "notes.txt", b"hello", self.cookie)[0], 200)

    def test_a_fault_of_ours_is_a_500_and_is_logged_without_secrets(self):
        self.room.state = lambda *a, **k: 1 / 0
        st, d, _ = self.request("GET", "/api/state", cookie=self.cookie)
        self.assertEqual((st, "error" in d), (500, True))
        self.assertIn("ZeroDivisionError", self.log.getvalue())
        self.assertNotIn("ar_session", self.log.getvalue())


if __name__ == "__main__":
    unittest.main()
