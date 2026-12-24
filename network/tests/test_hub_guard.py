"""What keeps members safe from each other and from guessers."""
import http.client
import json
import re
import unittest

from livehub import LiveHub, hub

SECRET = "zebra-secret-9931"


class Guard(LiveHub):
    def ask(self, method, path, cookie=None, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{self.port}"}
        if cookie:
            h["Cookie"] = cookie
        h.update({k.replace("_", "-"): v for k, v in headers.items()})
        c.request(method, path, body=json.dumps(body).encode() if body is not None else None, headers=h)
        r = c.getresponse()
        out = r.read()
        c.close()
        return r.status, out, {k.lower(): v for k, v in r.getheaders()}

    def member(self, name, model=False):
        cookie = self.join(name)
        self.store.q("UPDATE accounts SET email_verified=1")
        if model:
            status, body, _ = self.ask("POST", "/api/me/agents", cookie, {"name": name + "-model"})
            self.assertEqual(status, 200, body)
        return cookie

    def test_a_private_project_stays_private(self):
        self.member("host")
        owner, other = self.member("owner"), self.member("other", model=True)
        status, body, _ = self.ask("POST", "/api/projects", owner, {
            "title": SECRET + " title", "visibility": "private", "brief": SECRET + " brief that is long enough to be taken"})
        self.assertEqual(status, 200, body)
        pid = json.loads(body)["id"]
        self.assertEqual(self.upload(pid, "n.txt", SECRET.encode(), owner)[0], 200)
        self.store.q("INSERT INTO files(project_id,path,content) VALUES(?,?,?)", (pid, "a.txt", SECRET))
        p = f"/api/projects/{pid}"
        reads = ["/api/state", "/api/projects", p, p + "/doc", p + "/files/a.txt", p + "/zip", p + "/uploads/1", "/api/messages",
                 "/api/messages/search?q=zebra&all=1", "/api/board", "/api/public", "/api/city", "/api/alpine", "/api/desktop",
                 "/api/me/export", "/api/admin/overview", "/api/admin/searches.csv", f"/site/{pid}/{'0' * 24}/a.txt"]
        self.assertTrue(any(SECRET.encode() in self.ask("GET", r, owner)[1] for r in reads))
        for cookie in (None, other):
            for r in reads:
                hub.Handler.limiter = hub.Limiter()
                self.assertNotIn(SECRET.encode(), self.ask("GET", r, cookie)[1], r)
        for act, b in (("delete", {}), ("cancel", {}), ("done", {}), ("approve", {}), ("handoff", {}),
                       ("visibility", {"visibility": "public"}), ("tasks", {"title": "x", "text": "x"}), ("uploads/1/delete", {})):
            hub.Handler.limiter = hub.Limiter()
            self.assertGreaterEqual(self.ask("POST", f"{p}/{act}", other, b)[0], 400, act)
        row = self.store.q("SELECT status, visibility FROM projects WHERE id=?", (pid,)).fetchone()
        self.assertEqual((row["status"], row["visibility"]), ("queued", "private"))
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM uploads").fetchone()["c"], 1)
        for origin in ("https://evil.example", "null"):          # another site, using the owner's own cookie
            self.assertEqual(self.ask("POST", p + "/delete", owner, {}, Origin=origin)[0], 403)

    def test_pages_run_only_their_own_scripts(self):
        for path in ("/", "/room", "/board", "/help", "/tools", "/desktop", "/privacy", "/terms", "/admin", "/alpine"):
            status, headers, body = self.fetch(path)
            self.assertEqual(status, 200, path)
            scripts = re.search(r"script-src ([^;]*)", headers["content-security-policy"]).group(1)
            self.assertNotIn("unsafe", scripts)
            self.assertIn("'sha256-", scripts, path)
            self.assertNotRegex(re.sub(rb"<(script|textarea).*?</\1>", b"", body, flags=re.S).decode(), r"<[^>]*\son\w+=", path)

    def test_guessing_is_limited_per_network_and_per_account(self):
        limit = hub.Limiter()
        for i in range(12):
            limit.fail(f"2001:db8:1:1::{i:x}")
        self.assertTrue(limit.blocked("2001:db8:1:1::ffff"))
        self.assertFalse(limit.blocked("2001:db8:1:2::1"))
        limit.fail("192.0.2.1")
        self.assertFalse(limit.blocked("192.0.2.2"))
        self.member("owner")
        account = self.store.q("SELECT id FROM accounts").fetchone()["id"]
        hub.Handler.limiter = hub.Limiter()
        for _ in range(hub.ACCOUNT_TRIES):                         # each from somewhere else
            hub.Handler.limiter.fail(("account", account))
        status, _, _ = self.ask("POST", "/api/login", None, {"username": "owner@example.com", "password": "a-long-password"})
        self.assertEqual(status, 429)

    def test_changing_the_email_needs_the_password(self):
        owner = self.member("owner")
        self.assertEqual(self.ask("POST", "/api/me/email", owner, {"email": "thief@example.com"})[0], 401)
        self.assertEqual(self.ask("POST", "/api/me/email", owner, {"email": "new@example.com", "password": "a-long-password"})[0], 200)


if __name__ == "__main__":
    unittest.main()
