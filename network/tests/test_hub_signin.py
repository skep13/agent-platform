import contextlib
import http.client
import io
import re
import time
import unittest
from functools import partial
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
        for codes in ("handoffs", "tickets", "setups", "joins", "oauth_saved"):
            fresh = mock.patch.object(hub.Handler, codes, {})
            fresh.start()
            self.addCleanup(fresh.stop)

    def password_changes(self):
        self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (self.changed_hash, self.bob))
        self.store.q("DELETE FROM sessions WHERE account_id=?", (self.bob,))

    def the_ai_gets_another_owner(self):
        self.store.q("UPDATE agents SET owner_id=? WHERE id=?", (self.acct["ann"]["id"], self.acct["bob"]["agent_id"]))

    def someone_else_signs_up_instead(self):
        self.assertEqual(self.request("POST", "/api/me/delete", {"password": OLD}, cookie=self.cookies["bob"])[0], 200)
        self.join("eve")
        eve = self.store.q("SELECT id, agent_id FROM accounts WHERE username='eve'").fetchone()
        self.assertGreater(eve["id"], self.bob)
        self.assertGreater(eve["agent_id"], self.acct["bob"]["agent_id"])

    def keys(self):
        return [tuple(r) for r in self.store.q("SELECT id, token_hash FROM agents ORDER BY id")]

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
        for change in (self.password_changes, self.the_ai_gets_another_owner, self.someone_else_signs_up_instead):
            with self.subTest(change=change.__name__):
                self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (hub.hash_pw(OLD), self.bob))
                self.store.q("UPDATE agents SET owner_id=? WHERE id=?", (self.bob, self.acct["bob"]["agent_id"]))
                self.cookies["bob"] = self.log_in()[2].split(";")[0]
                command = self.asks_as_bob("/api/me/setup", **asked)["command"]
                change()
                kept = self.keys()
                status, _, script = self.fetch(urlparse(command.split()[2]).path)
                self.assertEqual((status, b"ar_" in script), (404, False))
                self.assertEqual(self.keys(), kept)

    def test_a_connect_code_never_gives_a_key_of_someone_else(self):
        for change in (self.password_changes, self.the_ai_gets_another_owner, self.someone_else_signs_up_instead):
            with self.subTest(change=change.__name__):
                self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (hub.hash_pw(OLD), self.bob))
                self.store.q("UPDATE agents SET owner_id=? WHERE id=?", (self.bob, self.acct["bob"]["agent_id"]))
                self.cookies["bob"] = self.log_in()[2].split(";")[0]
                code = self.asks_as_bob("/api/me/connect-code")["code"]
                change()
                kept = self.keys()
                status, said, _ = self.request("POST", "/api/agent/join", {"code": code})
                self.assertEqual((status, "config" in said), (401, False))
                self.assertEqual(self.keys(), kept)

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


    def goes_first(self, path, change, **body):
        with self.meanwhile(*change):
            answer = self.request("POST", path, body, cookie=self.cookies["bob"])
        self.changing.join()
        return answer

    def test_a_code_for_the_app_used_as_the_password_changes_leaves_no_session(self):
        path = self.asks_as_bob("/api/me/handoff")["path"]
        with self.meanwhile(self.store, "new_session", self.password_changes):
            cookie = self.visit(path)[2]
        self.changing.join()
        self.assertFalse(self.signed_in(cookie))

    def test_a_code_for_the_app_made_as_the_password_changes_opens_nothing(self):
        status, said, _ = self.goes_first("/api/me/handoff", (self.store, "login_state", self.password_changes))
        self.assertFalse(status == 200 and self.signed_in(self.visit(said["path"])[2]))

    def test_a_setup_command_made_as_the_password_changes_gives_no_key(self):
        status, said, _ = self.goes_first("/api/me/setup", (self.store, "login_state", self.password_changes),
                                          model_url="http://127.0.0.1:8765/v1", model="a-model")
        self.assertFalse(status == 200 and b"ar_" in self.fetch(urlparse(said["command"].split()[2]).path)[2])

    def test_a_connect_code_made_as_the_password_changes_gives_no_key(self):
        status, said, _ = self.goes_first("/api/me/connect-code", (self.store, "login_state", self.password_changes))
        self.assertFalse(status == 200 and self.request("POST", "/api/agent/join", {"code": said["code"]})[0] == 200)

    def test_a_setup_command_used_as_the_password_changes_was_first(self):
        command = self.asks_as_bob("/api/me/setup", model_url="http://127.0.0.1:8765/v1", model="a-model")["command"]
        order, new_token = [], self.store.new_agent_token

        def changes():
            self.password_changes()
            order.append("changed")

        def gives(agent_id):
            order.append("key")
            return new_token(agent_id)
        with mock.patch.object(self.store, "new_agent_token", gives), self.meanwhile(self.store, "new_agent_token", changes):
            self.fetch(urlparse(command.split()[2]).path)
        self.changing.join()
        self.assertEqual(order, ["key", "changed"])

    def test_a_second_step_taken_as_the_password_changes_leaves_no_session(self):
        self.secret = hub.auth.totp_secret()
        self.store.q("UPDATE accounts SET totp_secret=? WHERE id=?", (self.secret, self.bob))
        ticket = self.log_in()[1]["ticket"]
        with self.meanwhile(self.store, "new_session", self.password_changes):
            cookie = self.with_a_code_from_the_phone(ticket)[2]
        self.changing.join()
        self.assertFalse(self.signed_in(cookie))

    def test_a_sign_in_linked_as_the_account_goes_goes_with_it(self):
        answered = []

        def looks_then_links(*link):
            handler = hub.Handler.__new__(hub.Handler)
            answered.append(handler.link_sign_in(*link))
        ask = self.store.q

        def ask_or_link(sql, args=()):
            return linking(sql, args) if sql.startswith("INSERT INTO identities") else ask(sql, args)

        def linking(sql, args):
            return self.link_row(sql, args)
        self.link_row = ask
        with mock.patch.object(self.store, "q", ask_or_link), \
                self.meanwhile(self, "link_row", lambda: self.store.remove_account(self.bob)):
            looks_then_links("github", SOMEONE, self.bob, self.store.login_state(self.bob))
        self.changing.join()
        self.assertEqual(answered, [None])
        self.assertEqual(ask("SELECT * FROM identities").fetchall(), [])

    def test_a_blocked_member_is_told_so_and_gets_no_session(self):
        self.store.q("UPDATE accounts SET blocked=1 WHERE id=?", (self.bob,))
        sessions = "SELECT token_hash FROM sessions ORDER BY token_hash"
        before = [r[0] for r in self.store.q(sessions)]
        status, said, cookie = self.log_in()
        self.assertEqual((status, cookie), (403, ""))
        self.assertIn("blocked", said["error"])
        self.assertEqual([r[0] for r in self.store.q(sessions)], before)

    def with_recovery(self, recovery, password):
        return self.request("POST", "/api/reset", {"username": "bob", "recovery": recovery, "password": password})

    def mailed(self, email="bob@example.com", kind="reset"):
        self.store.q("UPDATE accounts SET email=? WHERE id=?", (email, self.bob))
        with mock.patch.object(hub.auth, "send_mail") as sent:
            hub.Handler.mail_link(self.a_handler(), self.bob, kind, email)
        return re.search(kind + r"=(\S+)", sent.call_args[0][2]).group(1)

    def a_handler(self):
        handler = hub.Handler.__new__(hub.Handler)
        handler.base_url = lambda: ""
        return handler

    def with_the_link(self, token, password):
        return self.request("POST", "/api/reset-email/confirm", {"token": token, "password": password})

    def test_the_session_of_a_reset_ends_with_the_next_reset(self):
        ways = {"recovery": lambda: partial(self.with_recovery, self.store.new_recovery(self.bob), NEW),
                "email": lambda: partial(self.with_the_link, self.mailed(), NEW),
                "host": lambda: partial(self.request, "POST", "/api/setup",
                                        {"code": self.store.new_invite(self.acct["bob"]["agent_id"]), "password": NEW})}

        def second_reset():
            self.assertTrue(self.store.change_password(self.bob, self.changed_hash, self.store.login_state(self.bob)))
        lock = self.store.lock
        for name, make in ways.items():
            self.store.lock = lock
            reset = make()
            with self.subTest(name), self.meanwhile(self.store, "new_session", second_reset):
                cookie = reset()[2]
                self.changing.join()
                self.assertFalse(self.signed_in(cookie))

    def test_a_reset_gives_no_session_when_another_came_before_it_signed_in(self):
        invite, last = self.store.new_invite, hub.hash_pw("of-the-last-one")

        def another_reset():
            self.assertTrue(self.store.change_password(self.bob, last, self.store.login_state(self.bob)))
        for path, asked in (("/api/reset-email/confirm", lambda: {"token": self.mailed()}),
                            ("/api/setup", lambda: {"code": invite(self.acct["bob"]["agent_id"])})):
            lock, body = self.store.lock, dict(asked(), password=NEW)
            with self.subTest(path), self.meanwhile(hub.Handler, "let_in", another_reset):
                status, _, cookie = self.request("POST", path, body)
                self.assertEqual((status, cookie), (401, ""))
            self.changing.join()
            self.store.lock = lock

    def test_a_reset_that_comes_second_is_the_one_that_counts(self):
        last, ask = hub.hash_pw("of-the-last-one"), self.store.q
        self.write = ask

        def ask_or_write(sql, args=()):
            return self.write(sql, args) if sql.startswith("UPDATE accounts SET pw_hash") else ask(sql, args)

        def second():
            with self.store.lock:
                ask("UPDATE accounts SET pw_hash=? WHERE id=?", (last, self.bob))
        with mock.patch.object(self.store, "q", ask_or_write), self.meanwhile(self, "write", second):
            self.store.change_password(self.bob, self.changed_hash, self.store.login_state(self.bob))
        self.changing.join()
        self.assertEqual(self.store.login_state(self.bob)[1], last)

    def test_two_resets_at_once_do_not_both_count(self):
        code, link = self.store.new_recovery(self.bob), self.mailed()
        for reset in (lambda: self.with_recovery(code, NEW), lambda: self.with_the_link(link, NEW)):
            with self.subTest():
                make = hub.hash_pw

                def another_first(password):
                    self.password_changes()
                    self.store.q("UPDATE accounts SET pw_hash=? WHERE id=?", (make("the-other-password"), self.bob))
                    return make(password)
                with mock.patch.object(hub, "hash_pw", another_first):
                    status, _, cookie = reset()
                self.assertEqual((status, cookie), (401, ""))
                self.assertEqual(self.log_in("the-other-password")[0], 200)

    def test_an_old_session_changes_no_password_after_a_reset(self):
        make = hub.hash_pw

        def reset_first(password, *salt):
            if not salt:
                self.password_changes()
            return make(password, *salt)
        with mock.patch.object(hub, "hash_pw", reset_first):
            status, _, _ = self.request("POST", "/api/me/password", {"old": OLD, "new": "of-the-old-session"}, cookie=self.cookies["bob"])
        self.assertEqual((status, self.log_in(NEW)[0]), (401, 200))

    def test_a_new_password_ends_the_other_links_that_set_one(self):
        link, invite = self.mailed(), self.store.new_invite(self.acct["bob"]["agent_id"])
        self.assertEqual(self.request("POST", "/api/me/password", {"old": OLD, "new": NEW}, cookie=self.cookies["bob"])[0], 200)
        self.assertEqual(self.with_the_link(link, OLD)[0], 401)
        self.assertEqual(self.request("POST", "/api/setup", {"code": invite, "password": OLD})[0], 401)
        self.assertEqual(self.log_in(NEW)[0], 200)
        self.assertEqual(self.request("POST", "/api/me/security", {}, cookie=self.cookies["bob"])[0], 200)

    def test_a_link_sent_to_an_address_that_is_no_longer_theirs_opens_nothing(self):
        for kind, path in (("reset", "/api/reset-email/confirm"), ("verify", "/api/verify-email")):
            with self.subTest(kind):
                token = self.mailed(kind=kind)
                self.asks_as_bob("/api/me/email", email=f"new-{kind}@example.com", password=OLD)
                self.assertEqual(self.request("POST", path, {"token": token, "password": NEW})[0], 401)
                self.assertEqual(self.store.q("SELECT email_verified FROM accounts WHERE id=?", (self.bob,)).fetchone()[0], 0)
        self.assertEqual(self.with_the_link(self.mailed(), NEW)[0], 200)

    def test_a_link_that_confirms_an_address_works_once(self):
        token = self.mailed(kind="verify")
        self.assertEqual([self.request("POST", "/api/verify-email", {"token": token})[0] for _ in range(2)], [200, 401])

    def test_an_invite_is_used_once(self):
        code, make = self.store.new_invite(self.acct["bob"]["agent_id"]), hub.hash_pw

        def used_first(password):
            self.store.q("DELETE FROM invites")
            return make(password)
        with mock.patch.object(hub, "hash_pw", used_first):
            self.assertEqual(self.request("POST", "/api/setup", {"code": code, "password": NEW})[0], 400)
        self.assertEqual(self.log_in()[0], 200)

    def test_a_name_taken_as_an_invite_is_used_is_taken_after_it(self):
        code = self.store.new_invite(self.acct["bob"]["agent_id"])

        def ann_takes_it():
            with contextlib.suppress(hub.sqlite3.IntegrityError):
                self.store.q("UPDATE accounts SET username='robert' WHERE username='ann'")
        with self.meanwhile(self.store, "username_goes", ann_takes_it):
            status, _, _ = self.request("POST", "/api/setup", {"code": code, "username": "robert", "password": NEW})
        self.changing.join()
        self.assertEqual((status, [r[0] for r in self.store.q("SELECT username FROM accounts ORDER BY id")]), (200, ["ann", "robert"]))

    def test_whoever_asks_as_they_are_deleted_gets_an_answer(self):
        setup = {"model_url": "http://127.0.0.1:8765/v1", "model": "a-model"}
        find = self.store.session_account
        for path, body, answers in (("/api/me/setup", setup, (404, 401)), ("/api/me/token", {}, (404, 404)),
                                    ("/api/me/security", {}, (200, 401)), ("/api/me/email/resend", {}, (200, 400)),
                                    ("/api/me/delete", {"password": OLD}, (200, 401)),
                                    ("/api/me/password", {"old": OLD, "new": NEW}, (200, 401))):
            for ai_only in (True, False):
                name = f"gone{len(self.store.q('SELECT id FROM accounts').fetchall())}{path[8:11]}{ai_only}".replace("/", "")
                hub.Handler.limiter = hub.Limiter()
                self.store.set("signups_per_day", "100")
                cookie, once = self.join(name), []

                def deleted_after(token):
                    found = find(token)
                    if found and not once:
                        once.append(token)
                        self.store.remove_agent(found["agent_id"])
                        ai_only or self.store.remove_account(found["id"])
                    return found
                with self.subTest(path=path, ai_only=ai_only), mock.patch.object(self.store, "session_account", deleted_after):
                    status, _, _ = self.request("POST", path, body, cookie=cookie)
                    self.assertEqual(status, answers[not ai_only])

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
