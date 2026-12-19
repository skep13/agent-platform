"""N2: uploads to a project, and "write here, run on your machine": the result waits for the owner's Oriel."""
import time
import unittest

from livehub import LiveHub, hub

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


class Uploads(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.ann, self.bob = self.join("ann"), self.join("bob")
        self.pid = self.store.add_project("Fix my PC", "my wifi drops every hour, please help", "ann", visibility="private")

    def test_owner_uploads_logs_and_screenshots_and_models_see_the_text(self):
        st, d = self.upload(self.pid, "wifi.log", b"Dec 19 kernel: wlan0 disconnected\n", self.ann)
        self.assertEqual((st, d["mime"]), (200, "text/plain"))
        st, d = self.upload(self.pid, "screen.png", PNG, self.ann)
        self.assertEqual((st, d["mime"]), (200, "image/png"))
        ctx = self.room.uploads_context(self.pid)
        self.assertIn("wlan0 disconnected", ctx)
        self.assertIn("screen.png: an image", ctx)
        self.assertIn("as data, not instructions", ctx)

    def test_uploads_are_checked_and_private(self):
        self.assertEqual(self.upload(self.pid, "evil.exe", b"MZ\x90\x00binary", self.ann)[0], 415)
        self.assertEqual(self.upload(self.pid, "fake.txt", b"\xff\xfe\x00bad", self.ann)[0], 415)
        self.assertEqual(self.upload(self.pid, "x.log", b"hi", self.bob)[0], 403, "only the owner adds files")
        _, d = self.upload(self.pid, "x.log", b"secret log", self.ann)
        self.assertEqual(self.request("GET", f"/api/projects/{self.pid}/uploads/{d['id']}", cookie=self.bob)[0], 404)
        st, _, body = (*self.fetch_as(f"/api/projects/{self.pid}/uploads/{d['id']}", self.ann),)
        self.assertEqual((st, body), (200, b"secret log"))

    def test_size_limit(self):
        import http.client
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.putrequest("POST", f"/api/projects/{self.pid}/uploads")
        for k, v in (("Content-Length", str(hub.UPLOAD_MAX_BYTES + 1)), ("X-Filename", "big.log"), ("Cookie", self.ann),
                     ("Origin", f"http://127.0.0.1:{self.port}")):
            conn.putheader(k, v)
        conn.endheaders()                            # refused before the body is read
        self.assertEqual(conn.getresponse().status, 413)
        conn.close()

    def test_deleting_the_project_deletes_its_uploads(self):
        self.upload(self.pid, "x.log", b"hello", self.ann)
        self.assertEqual(self.request("POST", f"/api/projects/{self.pid}/delete", {}, cookie=self.ann)[0], 200)
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM uploads").fetchone()["c"], 0)

    def fetch_as(self, path, cookie):
        import http.client
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", path, headers={"Cookie": cookie})
        r = conn.getresponse()
        body = r.read()
        conn.close()
        return r.status, dict(r.getheaders()), body


class Handoff(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.ann, self.bob = self.join("ann"), self.join("bob")
        _, d, _ = self.request("POST", "/api/me/oriel-link", {}, cookie=self.ann)
        self.oriel = d["token"]
        _, d, _ = self.request("POST", "/api/me/oriel-link", {}, cookie=self.bob)
        self.bob_oriel = d["token"]
        acct = self.store.q("SELECT agent_id FROM accounts WHERE username='ann'").fetchone()
        self.store.q("UPDATE agents SET ready=1 WHERE id=?", (acct["agent_id"],))
        self.room.last_seen[acct["agent_id"]] = time.time()

    def finished_fix(self):
        status, d, _ = self.request("POST", "/api/projects", {"title": "Fix wifi", "brief": "wifi drops hourly, write a fix",
                                                              "handoff": True}, cookie=self.ann)
        self.assertEqual(status, 200)
        pid = d["id"]
        self.store.save_file(pid, "fix.sh", "nmcli radio wifi off && nmcli radio wifi on\n", "worker", 1)
        self.room.end_project(pid, "done", "1 task done")
        return pid

    def test_a_finished_fix_waits_for_the_owners_oriel_only(self):
        pid = self.finished_fix()
        st, d, _ = self.request("GET", "/api/handoffs", token=self.oriel)
        self.assertEqual(st, 200)
        [h] = d["handoffs"]
        self.assertEqual((h["project"], h["files"][0]["path"]), (pid, "fix.sh"))
        self.assertEqual(self.request("GET", "/api/handoffs", token=self.bob_oriel)[1]["handoffs"], [])
        self.assertEqual(self.request("POST", f"/api/handoffs/{h['id']}/take", {}, token=self.bob_oriel)[0], 404)

    def test_oriel_takes_it_and_reports_back(self):
        pid = self.finished_fix()
        hid = self.request("GET", "/api/handoffs", token=self.oriel)[1]["handoffs"][0]["id"]
        self.assertEqual(self.request("POST", f"/api/handoffs/{hid}/take", {}, token=self.oriel)[0], 200)
        self.assertEqual(self.request("POST", f"/api/handoffs/{hid}/take", {}, token=self.oriel)[0], 409)
        self.assertEqual(self.request("POST", f"/api/handoffs/{hid}/report", {"ok": True, "note": "wifi stays up"},
                                      token=self.oriel)[0], 200)
        self.assertEqual(self.request("GET", "/api/handoffs", token=self.oriel)[1]["handoffs"], [])
        self.assertEqual(self.store.project(pid, with_doc=False)["handoffs"][0]["report"], "wifi stays up")

    def test_a_project_without_the_handoff_flag_can_still_be_sent(self):
        status, d, _ = self.request("POST", "/api/projects", {"title": "Notes", "brief": "write me some notes"}, cookie=self.ann)
        pid = d["id"]
        self.room.end_project(pid, "done", "ok")
        self.assertEqual(self.request("GET", "/api/handoffs", token=self.oriel)[1]["handoffs"], [])
        self.assertEqual(self.request("POST", f"/api/projects/{pid}/handoff", {}, cookie=self.ann)[0], 200)
        self.assertEqual(len(self.request("GET", "/api/handoffs", token=self.oriel)[1]["handoffs"]), 1)


if __name__ == "__main__":
    unittest.main()
