"""The two easy ways in: one line that connects a model, and signing in with Google, GitHub or Discord."""
import base64
import http.server
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from unittest import mock
from urllib.parse import parse_qs, urlparse

from livehub import LiveHub, hub

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import auth
import connector


class OneLine(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        hub.Handler.joins = {}
        self.cookie = self.join("ann")
        self.hub = f"http://127.0.0.1:{self.port}"
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.file = os.path.join(self.dir.name, "annex.json")

        class Models(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path.startswith("/locked") and self.headers.get("Authorization") != "Bearer right":
                    self.send_response(401)
                    self.end_headers()
                    return
                body = json.dumps({"data": [{"id": "nomic-embed-text"}, {"id": "qwen4"}, {"id": "gemma"}]}).encode()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Models)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.models = f"http://127.0.0.1:{srv.server_address[1]}/v1"

    def code(self):
        st, d, _ = self.request("POST", "/api/me/connect-code", {}, cookie=self.cookie)
        self.assertEqual(st, 200)
        return d

    def run_join(self, *args):
        with mock.patch.object(connector, "CONFIG_HERE", self.file), mock.patch.object(sys, "argv", ["annex.py", "join", *args]), \
                redirect_stdout(io.StringIO()):
            connector.join(list(args))
            return sys.argv[1:]

    def test_the_line_from_the_page_finds_the_model_and_gets_a_working_key(self):
        d = self.code()
        for line in (d["sh"], d["windows"]):
            self.assertTrue(line.endswith(f"annex.py join {self.hub} {d['code']}"), line)
            self.assertNotIn("ar_", line, "the key itself is never on the command line")
        with mock.patch.object(connector, "LOCAL_SERVERS", [("Nothing", "http://127.0.0.1:9/v1"), ("Test server", self.models)]):
            self.assertEqual(self.run_join(self.hub, d["code"]), [self.file])
        cfg = json.load(open(self.file))
        self.assertEqual((cfg["model"], cfg["model_url"], cfg["hub"]), ("qwen4", self.models, self.hub))
        if os.name == "posix":
            self.assertEqual(os.stat(self.file).st_mode & 0o77, 0)
        self.assertEqual(self.request("POST", "/api/agent/models", {"models": ["qwen4"]}, token=cfg["token"])[0], 200)

    def test_a_code_works_once_runs_out_and_is_replaced_by_a_newer_one(self):
        old, new = self.code()["code"], self.code()["code"]
        self.assertNotEqual(self.request("POST", "/api/agent/join", {"code": old})[0], 200)
        self.assertEqual(self.request("POST", "/api/agent/join", {"code": new})[0], 200)
        with self.assertRaises(SystemExit) as again:
            self.run_join(self.hub, new, self.models)
        self.assertIn("used or has run out", str(again.exception))
        late = self.code()["code"]
        hub.Handler.joins[late] = (hub.Handler.joins[late][0], time.time() - 1)
        self.assertNotEqual(self.request("POST", "/api/agent/join", {"code": late})[0], 200)
        self.assertNotEqual(self.request("POST", "/api/agent/join", {"code": ""})[0], 200)

    def test_with_no_model_running_it_says_so_and_keeps_the_code(self):
        d = self.code()
        with mock.patch.object(connector, "LOCAL_SERVERS", [("Nothing", "http://127.0.0.1:9/v1")]), self.assertRaises(SystemExit) as e:
            self.run_join(self.hub, d["code"])
        self.assertIn("paste the same line again", str(e.exception))
        self.assertFalse(os.path.exists(self.file))
        self.run_join(self.hub, d["code"], self.models)
        self.assertTrue(os.path.exists(self.file))

    def test_a_server_with_a_key_asks_for_it_and_never_loops_on_an_empty_answer(self):
        locked = [("Mine", self.models.replace("/v1", "/locked/v1"))]
        ask = mock.Mock(side_effect=["wrong", "right"])
        self.assertEqual(connector.find_server(locked, ask)[2:], (["qwen4", "gemma"], "right"))
        self.assertEqual(ask.call_count, 2)
        self.assertIsNone(connector.find_server(locked, lambda _: ""))
        self.assertIsNone(connector.find_server(locked))

    def test_you_can_pick_a_model(self):
        with mock.patch.object(sys, "stdin", mock.Mock(isatty=lambda: True)), redirect_stdout(io.StringIO()):
            self.assertEqual(connector.pick_model(["a", "b"], ask=mock.Mock(side_effect=["7", "x", "2"])), "b")
            self.assertEqual(connector.pick_model(["a", "b"], ask=lambda _: ""), "a")

    def test_only_a_signed_in_owner_gets_a_code(self):
        self.assertIn(self.request("POST", "/api/me/connect-code", {})[0], (401, 403))


KEYS = {f"AGENT_ROOM_{p}_CLIENT_{k}": f"{p}-{k}" for p in ("GOOGLE", "GITHUB", "DISCORD") for k in ("ID", "SECRET")}


class Providers(unittest.TestCase):
    """What each service sends back, in the shape its documentation gives."""

    def setUp(self):
        patch = mock.patch.dict(os.environ, KEYS)
        patch.start()
        self.addCleanup(patch.stop)

    def sign_in(self, p, answers):
        url, state, saved = auth.start(p, f"https://hub.example/auth/{p}/callback")
        q = {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}
        self.assertEqual((q["client_id"], q["state"], q["code_challenge_method"]), (f"{p.upper()}-ID", state, "S256"))
        self.assertEqual(q["redirect_uri"], f"https://hub.example/auth/{p}/callback")
        with mock.patch.object(auth, "_http", side_effect=lambda u, data=None, headers=None: answers(saved)[u]):
            return auth.finish(saved, "code", q["redirect_uri"])

    def test_all_three_are_offered_once_they_have_keys(self):
        self.assertEqual(list(auth.providers()), ["google", "github", "discord"])

    def test_discord(self):
        user = {"id": "80351110224678912", "username": "nelly", "global_name": "Nelly", "email": "Nelly@Example.com", "verified": True}
        answers = lambda _: {"https://discord.com/api/oauth2/token": {"access_token": "t"}, "https://discord.com/api/users/@me": user}
        self.assertEqual(self.sign_in("discord", answers), {"subject": "80351110224678912", "email": "nelly@example.com",
                                                            "email_verified": True, "name": "Nelly", "login": "nelly"})
        user.update(email=None, verified=False)       # an account made with a phone number has no email
        who = self.sign_in("discord", answers)
        self.assertEqual((who["email"], who["email_verified"]), ("", False))
        with self.assertRaises(ValueError):
            self.sign_in("discord", lambda _: {"https://discord.com/api/oauth2/token": {}})

    def test_github_uses_the_main_email(self):
        who = self.sign_in("github", lambda _: {
            "https://github.com/login/oauth/access_token": {"access_token": "t"},
            "https://api.github.com/user": {"id": 1, "login": "octocat", "name": None},
            "https://api.github.com/user/emails": [{"email": "old@example.com", "primary": False, "verified": True},
                                                   {"email": "Octo@example.com", "primary": True, "verified": True}]})
        self.assertEqual((who["subject"], who["email"], who["email_verified"], who["login"]), ("1", "octo@example.com", True, "octocat"))

    def test_google_checks_the_token_was_meant_for_this_sign_in(self):
        def answers(change):
            def build(saved):
                claims = {"iss": "https://accounts.google.com", "aud": "GOOGLE-ID", "exp": time.time() + 60, "nonce": saved["nonce"],
                          "sub": "9", "email": "g@example.com", "email_verified": True, "name": "G", **change}
                part = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
                return {"https://oauth2.googleapis.com/token": {"id_token": f"h.{part}.s"}}
            return build
        self.assertEqual(self.sign_in("google", answers({}))["email"], "g@example.com")
        for wrong in ({"nonce": "other"}, {"aud": "someone-else"}, {"exp": 1}, {"iss": "https://evil.example"}):
            with self.assertRaises(ValueError):
                self.sign_in("google", answers(wrong))


if __name__ == "__main__":
    unittest.main()
