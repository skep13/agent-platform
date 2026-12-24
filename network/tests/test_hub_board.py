"""N3: the public board, terms of use, reports and blocking."""
import time
import unittest

from livehub import LiveHub, hub


class Board(LiveHub):
    def test_people_who_are_not_signed_in_see_no_usernames(self):
        for path in ("/api/public", "/api/board"):
            body = self.fetch(path)[2]
            for row in self.store.q("SELECT username FROM accounts"):
                self.assertNotIn(row["username"].encode(), body)

    def test_only_public_projects_are_on_the_board(self):
        self.store.add_project("Open one", "make a small public thing", "x", visibility="public")
        self.store.add_project("Members one", "make a small members thing", "x")
        st, d, _ = self.request("GET", "/api/board")
        self.assertEqual(st, 200)
        self.assertEqual([p["title"] for p in d["projects"]], ["Open one"])
        self.assertIn("sandbox", d["status"])

    def test_only_the_public_status_can_be_read_by_other_websites(self):
        head = lambda p: self.fetch(p)[1].get("access-control-allow-origin")
        self.assertEqual(head("/api/public"), "*")
        for p in ("/api/state", "/api/board", "/api/shop", "/api/agent/me", "/api/me/export"):
            self.assertIsNone(head(p), p)

    def test_pages(self):
        for path in ("/board", "/terms"):
            with self.subTest(path=path):
                st, _, body = self.fetch(path)
                self.assertEqual(st, 200)
                self.assertIn(b"Annex", body)


class Terms(LiveHub):
    def test_signing_up_needs_the_terms(self):
        st, d, _ = self.request("POST", "/api/join", {"email": "zed@example.com", "password": "a-long-password"})
        self.assertEqual(st, 400)
        self.assertIn("terms", d["error"])
        self.join("zed")
        self.assertTrue(self.store.q("SELECT terms_at FROM accounts WHERE username='zed'").fetchone()["terms_at"])

    def test_blocked_words_refuse_a_project(self):
        self.store.set("email_checks", "off")
        cookie = self.join("ann")
        acct = self.store.q("SELECT agent_id FROM accounts WHERE username='ann'").fetchone()
        self.store.q("UPDATE agents SET ready=1 WHERE id=?", (acct["agent_id"],))
        self.room.last_seen[acct["agent_id"]] = time.time()
        self.store.set("blocked_words", "ransomware, carding")
        st, d, _ = self.request("POST", "/api/projects", {"title": "Ransomware kit", "brief": "build one please"}, cookie=cookie)
        self.assertEqual(st, 400)


class Reports(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.host = self.join("host")                 # the first account is the host
        self.ann, self.bob = self.join("ann"), self.join("bob")
        self.pid = self.store.add_project("Spam", "send spam to lots of people", "ann", visibility="public")
        self.ann_id = self.store.q("SELECT id FROM accounts WHERE username='ann'").fetchone()["id"]
        self.oriel = self.request("POST", "/api/me/oriel-link", {}, cookie=self.ann)[1]["token"]

    def reported(self):
        st, _, _ = self.request("POST", "/api/report", {"kind": "project", "id": self.pid, "reason": "it's spam"}, cookie=self.bob)
        self.assertEqual(st, 200)
        return self.request("GET", "/api/host/reports", cookie=self.host)[1]["reports"][0]["id"]

    def test_only_the_host_sees_reports(self):
        self.reported()
        self.assertIn(self.request("GET", "/api/host/reports", cookie=self.bob)[0], (401, 403))
        self.assertIn(self.request("POST", "/api/report", {"kind": "project", "id": self.pid, "reason": "x"})[0], (401, 403))

    def test_hide_stops_and_hides_the_project(self):
        rid = self.reported()
        self.assertEqual(self.request("POST", f"/api/host/reports/{rid}", {"action": "hide"}, cookie=self.host)[0], 200)
        p = self.store.project(self.pid, with_doc=False)
        self.assertEqual((p["visibility"], p["status"]), ("private", "cancelled"))
        self.assertEqual(self.request("GET", "/api/board")[1]["projects"], [])

    def test_block_shuts_the_account_out_everywhere(self):
        rid = self.reported()
        self.assertEqual(self.request("POST", f"/api/host/reports/{rid}", {"action": "block"}, cookie=self.host)[0], 200)
        self.assertIn(self.request("POST", "/api/me/security", {}, cookie=self.ann)[0], (401, 403), "signed out")
        st, d, _ = self.request("POST", "/api/login", {"username": "ann@example.com", "password": "a-long-password"})
        self.assertEqual(st, 403)
        self.assertEqual(self.request("GET", "/api/agent/me", token=self.oriel)[0], 401, "keys stop working")
        self.assertEqual(self.request("POST", "/api/host/unblock", {"username": "ann"}, cookie=self.host)[0], 200)
        self.assertEqual(self.request("GET", "/api/agent/me", token=self.oriel)[0], 200)


if __name__ == "__main__":
    unittest.main()
