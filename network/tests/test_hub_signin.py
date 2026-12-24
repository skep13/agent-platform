import contextlib
import http.client
import io
import time
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlparse

from livehub import hub
from members import Members

OLD, NEW = "a-long-password", "another-long-password"
GITHUB = {"AGENT_ROOM_GITHUB_CLIENT_ID": "id", "AGENT_ROOM_GITHUB_CLIENT_SECRET": "secret"}
SOMEONE = {"subject": "gh-1", "email": "someone@example.com", "email_verified": True, "name": "", "login": "someone"}


class CodesAndSessions(Members):
    names = ("ann", "bob")

    def setUp(self):
        super().setUp()
        self.bob = self.acct["bob"]["id"]
        self.changed_hash = hub.hash_pw(NEW)
        for codes in ("handoffs", "tickets", "setups", "oauth_saved"):
            fresh = mock.patch.object(hub.Handler, codes, {})
            fresh.start()
            self.addCleanup(fresh.stop)

    def password_changes(self):
        self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (self.changed_hash, self.bob))
        self.store.q("DELETE FROM sessions WHERE account_id=?", (self.bob,))

    def someone_else_signs_up_instead(self):
        self.assertEqual(self.request("POST", "/api/me/delete", {"password": OLD}, cookie=self.cookies["bob"])[0], 200)
        self.join("eve")
        eve = self.store.q("SELECT id, agent_id FROM accounts WHERE username='eve'").fetchone()
        self.assertGreater(eve["id"], self.bob)
        self.assertGreater(eve["agent_id"], self.acct["bob"]["agent_id"])

    def log_in(self, password=OLD):
        return self.request("POST", "/api/login", {"username": "bob", "password": password})

    def asks_as_bob(self, path, **body):
        status, said, _ = self.request("POST", path, body, cookie=self.cookies["bob"])
        self.assertEqual(status, 200)
        return said

    def signed_in(self, set_cookie):
        token = set_cookie.partition("ar_session=")[2].split(";")[0]
        return bool(token) and self.store.session_account(token) is not None

    def visit(self, path, cookie=""):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        conn.request("GET", path, headers={"Cookie": cookie} if cookie else {})
        resp = conn.getresponse()
        resp.read()
        conn.close()
        return resp.status, resp.getheader("Location") or "", resp.getheader("Set-Cookie") or ""

    def test_the_old_password_opens_nothing_once_it_has_changed(self):
        check = hub.check_pw

        def changes_after(password, stored):
            right = check(password, stored)
            self.password_changes()
            return right
        with mock.patch.object(hub, "check_pw", changes_after):
            status, _, cookie = self.log_in()
        self.assertEqual((status, self.signed_in(cookie)), (401, False))
        self.assertTrue(self.signed_in(self.log_in(NEW)[2]))

    def test_a_session_made_just_before_the_change_ends_with_it(self):
        with self.meanwhile(self.store, "new_session", self.password_changes):
            cookie = self.log_in()[2]
        self.changing.join()
        self.assertFalse(self.signed_in(cookie))

    def with_a_code_from_the_phone(self, ticket):
        code = hub.auth._totp_at(self.secret, int(time.time() // 30))
        return self.request("POST", "/api/login/2fa", {"ticket": ticket, "code": code})

    def test_the_second_step_is_only_open_while_the_first_one_holds(self):
        self.secret = hub.auth.totp_secret()
        self.store.q("UPDATE accounts SET totp_secret=? WHERE id=?", (self.secret, self.bob))
        ticket = self.log_in()[1]["ticket"]
        self.password_changes()
        status, _, cookie = self.with_a_code_from_the_phone(ticket)
        self.assertEqual((status, self.signed_in(cookie)), (401, False))
        status, _, cookie = self.with_a_code_from_the_phone(self.log_in(NEW)[1]["ticket"])
        self.assertEqual((status, self.signed_in(cookie)), (200, True))

    def test_a_code_for_the_app_signs_in_only_the_account_it_was_made_for(self):
        self.assertTrue(self.signed_in(self.visit(self.asks_as_bob("/api/me/handoff")["path"])[2]))
        for change in (self.password_changes, self.someone_else_signs_up_instead):
            with self.subTest(change=change.__name__):
                self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (hub.hash_pw(OLD), self.bob))
                self.cookies["bob"] = self.log_in()[2].split(";")[0]
                path = self.asks_as_bob("/api/me/handoff")["path"]
                change()
                self.assertEqual(self.visit(path), (303, "/room", ""))

    def test_no_code_for_the_app_is_made_for_someone_signed_out_meanwhile(self):
        find, looked = self.store.session_account, []

        def signed_out_after(token):
            found = find(token)
            if not looked:
                looked.append(token)
                self.password_changes()
            return found
        with mock.patch.object(self.store, "session_account", signed_out_after):
            status, said, _ = self.request("POST", "/api/me/handoff", {}, cookie=self.cookies["bob"])
        self.assertEqual((status, "code" in said), (401, False))

    def test_a_setup_command_never_gives_a_token_of_someone_else(self):
        asked = {"model_url": "http://127.0.0.1:8765/v1", "model": "a-model"}
        command = self.asks_as_bob("/api/me/setup", **asked)["command"]
        self.assertIn(b"ar_", self.fetch(urlparse(command.split()[2]).path)[2])
        command = self.asks_as_bob("/api/me/setup", **asked)["command"]
        self.someone_else_signs_up_instead()
        kept = self.store.q("SELECT token_hash FROM agents WHERE id=?", (self.acct["bob"]["agent_id"],)).fetchall()
        status, _, script = self.fetch(urlparse(command.split()[2]).path)
        self.assertEqual((status, b"ar_" in script), (404, False))
        self.assertEqual(self.store.q("SELECT token_hash FROM agents WHERE id=?", (self.acct["bob"]["agent_id"],)).fetchall(), kept)

    def test_a_sign_in_is_linked_only_to_the_account_that_asked(self):
        for change, linked in ((lambda: None, 1), (self.password_changes, 0), (self.someone_else_signs_up_instead, 0)):
            with self.subTest(linked=linked), mock.patch.dict("os.environ", GITHUB), \
                    mock.patch.object(hub.auth, "finish", lambda *_: SOMEONE):
                self.store.q("DELETE FROM identities")
                self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (hub.hash_pw(OLD), self.bob))
                self.cookies["bob"] = self.log_in()[2].split(";")[0]
                _, where, cookie = self.visit("/auth/github/start?link=1", self.cookies["bob"])
                change()
                state = parse_qs(urlparse(where).query)["state"][0]
                _, where, _ = self.visit(f"/auth/github/callback?code=x&state={state}", cookie.split(";")[0])
                self.assertEqual(self.store.q("SELECT COUNT(*) c FROM identities").fetchone()["c"], linked)
                self.assertEqual(where.startswith("/room#linked="), bool(linked))


    def test_a_provider_that_sends_text_that_cannot_be_stored_gets_a_refusal(self):
        accounts = self.store.q("SELECT COUNT(*) c FROM accounts").fetchone()["c"]
        for part, sent, new in (("subject", "gh-\ud800", 0), ("email", "a\ud800@example.com", 0), ("name", "\ud800", 1)):
            for link in ("", "?link=1"):
                with self.subTest(part=part, link=link), mock.patch.dict("os.environ", GITHUB), \
                        mock.patch.object(hub.auth, "finish", lambda *_: dict(SOMEONE, **{part: sent})), \
                        contextlib.redirect_stderr(io.StringIO()):
                    _, where, cookie = self.visit("/auth/github/start" + link, self.cookies["bob"])
                    state = parse_qs(urlparse(where).query)["state"][0]
                    status, where, _ = self.visit(f"/auth/github/callback?code=x&state={state}", cookie.split(";")[0])
                    self.assertEqual((status, "auth-error" in where), (303, not new))
                    self.assertEqual(self.store.q("SELECT COUNT(*) c FROM identities").fetchone()["c"], new)
                    self.store.q("DELETE FROM identities")
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM accounts").fetchone()["c"], accounts + 1)

if __name__ == "__main__":
    unittest.main()
