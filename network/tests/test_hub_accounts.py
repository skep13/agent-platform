"""N1 accounts: email checks before connecting a model, resending the link, reset limits, deleting an account."""
import json
import os
import time
import unittest

from livehub import LiveHub, hub


class Accounts(LiveHub):
    def acct(self, name):
        return self.store.q("SELECT * FROM accounts WHERE email=?", (f"{name}@example.com",)).fetchone()

    def confirm(self, name):
        self.store.q("UPDATE accounts SET email_verified=1 WHERE email=?", (f"{name}@example.com",))

    def test_a_new_account_confirms_its_email_before_connecting_a_model(self):
        cookie = self.join("ada")
        status, d, _ = self.request("POST", "/api/me/token", {}, cookie=cookie)
        self.assertEqual(status, 403)
        self.assertTrue(d["need_email"])
        status, d, _ = self.request("POST", "/api/me/security", {}, cookie=cookie)
        self.assertFalse(d["email_ok"])
        self.confirm("ada")
        status, d, _ = self.request("POST", "/api/me/token", {}, cookie=cookie)
        self.assertEqual(status, 200)
        self.assertTrue(d["token"].startswith("ar_"))

    def test_accounts_from_before_email_checks_keep_working(self):
        cookie = self.join("old")
        self.store.q("UPDATE accounts SET created=? WHERE email='old@example.com'",
                     (float(self.store.get("email_check_since")) - 60,))
        status, _, _ = self.request("POST", "/api/me/token", {}, cookie=cookie)
        self.assertEqual(status, 200)

    def test_the_host_can_switch_email_checks_off(self):
        cookie = self.join("bea")
        self.store.set("email_checks", "off")
        status, _, _ = self.request("POST", "/api/me/token", {}, cookie=cookie)
        self.assertEqual(status, 200)

    def test_everyone_chooses_a_username_once(self):
        def new(email):
            return self.request("POST", "/api/join", {"email": email, "password": "a-long-password", "terms": True})[2].split(";")[0]

        def choose(cookie, name):
            return self.request("POST", "/api/me/username", {"username": name}, cookie=cookie)[0]

        self.join("first")
        ann = new("ann.smith@example.com")
        state = self.request("GET", "/api/state", cookie=ann)[1]
        self.assertTrue(state["me"]["choose_username"])
        self.assertNotIn("smith", json.dumps(self.request("GET", "/api/state")[1]))       # what a stranger gets
        self.store.set("hosts", "boss")
        for no in ("", "ab", "a b c", "ann@example.com", "x" * 33, "FIRST", "admin", "Boss"):
            self.assertEqual(choose(ann, no), 400, no)
        self.assertEqual(choose(ann, "wren"), 200)
        me = self.request("GET", "/api/state", cookie=ann)[1]["me"]
        self.assertEqual((me["username"], me["agent"]["name"], me["choose_username"]), ("wren", "wren", False))
        self.assertEqual(choose(ann, "another"), 400)
        self.assertEqual(choose(new("bob@example.com"), "Wren"), 400)

    def test_an_older_account_named_after_its_email_is_asked_too(self):
        self.join("first")
        self.store.q("ALTER TABLE accounts DROP COLUMN named")
        for n, (name, email) in enumerate((("sam.j", "sam.j@example.com"), ("sam.j2", "sam.j@example.org"), ("chosen", "kim@example.com"), ("invited", ""))):
            self.store.q("INSERT INTO accounts(username,pw_hash,agent_id,created,email) VALUES(?,'',?,1,?)", (name, 100 + n, email))
        named = {r["username"]: r["named"] for r in hub.Store(os.path.join(self.tmp.name, "room.db")).q("SELECT username, named FROM accounts").fetchall()}
        self.assertEqual(named, {"first": 0, "sam.j": 0, "sam.j2": 0, "chosen": 1, "invited": 1})

    def test_the_confirm_link_can_be_sent_again_but_not_in_a_flood(self):
        cookie = self.join("cyd")
        status, _, _ = self.request("POST", "/api/me/email/resend", {}, cookie=cookie)
        self.assertEqual(status, 200)
        status, _, _ = self.request("POST", "/api/me/email/resend", {}, cookie=cookie)
        self.assertEqual(status, 429)
        self.confirm("cyd")
        hub.Handler.resent.clear()
        status, _, _ = self.request("POST", "/api/me/email/resend", {}, cookie=cookie)
        self.assertEqual(status, 400)

    def test_reset_emails_are_limited_per_address(self):
        hub.Handler.reset_mails = hub.Registrations(per_hour=2)
        for _ in range(2):
            status, _, _ = self.request("POST", "/api/reset-email", {"email": "nobody@example.com"})
            self.assertEqual(status, 200)
        status, _, _ = self.request("POST", "/api/reset-email", {"email": "nobody@example.com"})
        self.assertEqual(status, 429)

    def test_deleting_an_account_removes_its_ais_projects_and_sign_ins(self):
        cookie = self.join("dee")
        a = self.acct("dee")
        pid = self.store.add_project("Dee's thing", "make a small thing", a["username"])
        self.store.add_task(pid, "part one", "", "coding")
        status, _, _ = self.request("POST", "/api/me/delete", {"password": "wrong-password!"}, cookie=cookie)
        self.assertIn(status, (401, 403))
        status, d, _ = self.request("POST", "/api/me/delete", {"password": "a-long-password"}, cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(d["deleted"], {"ais": 1, "projects": 1})
        self.assertIsNone(self.acct("dee"))
        self.assertIsNone(self.store.agent(a["agent_id"]))
        self.assertEqual(self.store.tasks(pid), [])
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM sessions WHERE account_id=?", (a["id"],)).fetchone()["c"], 0)
        status, _, _ = self.request("POST", "/api/me/security", {}, cookie=cookie)
        self.assertIn(status, (401, 403))


class DirectSandbox(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        cookie = self.join("eve")
        self.eve = self.store.q("SELECT * FROM accounts WHERE email='eve@example.com'").fetchone()
        _, d, _ = self.request("POST", "/api/me/token", {}, cookie=cookie)
        self.token = d["token"]
        self.store.q("INSERT INTO runners(name, token_hash, created) VALUES('pi', ?, ?)", (hub.h("rn_x"), time.time()))
        self.runner = dict(self.store.q("SELECT * FROM runners WHERE name='pi'").fetchone())

    def send(self, files, token=None):
        return self.request("POST", "/api/sandbox/run", {"files": files, "title": "check"}, token=token or self.token)

    def test_an_agent_sends_files_and_reads_back_the_result(self):
        status, d, _ = self.send([{"path": "test_x.py", "content": "assert 1 + 1 == 2\n"}])
        self.assertEqual(status, 200)
        rid = d["run"]
        old = self.room.bench_poll(self.runner, {"version": "1"})
        self.assertIsNone(old, "a runner that shares one folder between runs never gets direct runs")
        job = self.room.bench_poll(self.runner, {"version": "2"})
        self.assertTrue(job["direct"])
        self.assertEqual(job["files"], [{"path": "test_x.py", "content": "assert 1 + 1 == 2\n"}])
        self.assertTrue(self.room.bench_result(self.runner, {"run": rid, "status": "passed", "exit_code": 0,
                                                             "output": "1 passed", "command": "pytest"}))
        status, r, _ = self.request("GET", f"/api/sandbox/runs/{rid}", token=self.token)
        self.assertEqual((status, r["status"], r["output"]), (200, "passed", "1 passed"))
        self.assertEqual(self.store.run(rid)["files"], "", "the files are dropped once the run is over")

    def test_someone_else_cannot_read_your_run(self):
        _, d, _ = self.send([{"path": "a.py", "content": "print(1)\n"}])
        other = self.join("fay")
        status, _, _ = self.request("GET", f"/api/sandbox/runs/{d['run']}", cookie=other)
        self.assertEqual(status, 404)

    def test_limits_per_person(self):
        for _ in range(hub.SANDBOX_QUEUED_PER_OWNER):
            self.assertEqual(self.send([{"path": "a.py", "content": "print(1)\n"}])[0], 200)
        status, d, _ = self.send([{"path": "a.py", "content": "print(1)\n"}])
        self.assertEqual(status, 400)
        self.assertIn("waiting", d["error"])

    def test_bad_files_are_refused(self):
        for files, status in (([], 400), ([{"path": ".git/config", "content": "x"}], 400),
                              ([{"path": "big.txt", "content": "x" * (hub.SANDBOX_MAX_BYTES + 1)}], 413)):
            with self.subTest(files=str(files)[:40]):
                self.assertEqual(self.send(files)[0], status)

    def test_without_a_token_or_sign_in_there_is_no_sandbox(self):
        status, _, _ = self.request("POST", "/api/sandbox/run", {"files": [{"path": "a.py", "content": ""}]})
        self.assertEqual(status, 403)


class OrielLink(LiveHub):
    def test_oriel_gets_a_token_that_never_takes_turns(self):
        self.store.set("email_checks", "off")
        cookie = self.join("gus")
        status, d, _ = self.request("POST", "/api/me/oriel-link", {}, cookie=cookie)
        self.assertEqual(status, 200)
        status, me, _ = self.request("GET", "/api/agent/me", token=d["token"])
        self.assertEqual((status, me["owner"]), (200, "gus"))
        link = self.store.agent_by_token(d["token"])
        self.assertFalse(self.store.agent(link["id"])["ready"])
        status, d2, _ = self.request("POST", "/api/me/oriel-link", {}, cookie=cookie)
        self.assertNotEqual(d["token"], d2["token"])
        self.assertEqual(self.request("GET", "/api/agent/me", token=d["token"])[0], 401, "the old key stops working")
        status, _, _ = self.request("POST", "/api/me/agent", {"agent_id": link["id"], "about": "x"}, cookie=cookie)
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
