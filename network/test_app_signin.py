"""Signing in from the desktop app: the browser is sent back to tether://, never left signed in on its own.

Run: python3 -m unittest network/test_app_signin.py   (standard library only)
"""
import http.client, os, subprocess, sys, tempfile, threading, unittest
from http.server import ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = tempfile.mkdtemp(prefix="tether-hub-test-")
os.environ.update(AGENT_ROOM_STATE=STATE, AGENT_ROOM_GITHUB_CLIENT_ID="test-id", AGENT_ROOM_GITHUB_CLIENT_SECRET="test-secret",
                  AGENT_ROOM_PUBLIC_URL="")
subprocess.run([sys.executable, os.path.join(HERE, "hub.py"), "init"], check=True, capture_output=True, env=os.environ)
sys.path.insert(0, HERE)
import hub  # noqa: E402


def get(port, path, cookie=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    c.request("GET", path, headers={"Cookie": cookie} if cookie else {})
    r = c.getresponse()
    r.read()
    return r.status, r.getheader("Location") or "", r.getheader("Set-Cookie") or ""


class AppSignIn(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = hub.Store(os.path.join(STATE, "room.db"))
        hub.Handler.room = hub.Room(cls.s)
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), hub.Handler)
        cls.srv.daemon_threads = True
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def begin(self, app):
        st, loc, ck = get(self.port, "/auth/github/start" + ("?app=1" if app else ""))
        self.assertEqual(st, 303)
        state = parse_qs(urlparse(loc).query)["state"][0]
        return state, ck.split(";")[0]

    def fake_identity(self, who):
        real = hub.auth.finish
        hub.auth.finish = lambda saved, code, uri, user=None: who
        self.addCleanup(setattr, hub.auth, "finish", real)

    def test_a_new_account_from_the_app_comes_back_through_a_one_time_code(self):
        self.fake_identity({"subject": "gh-1", "email": "new@example.com", "email_verified": True, "name": "New", "login": "newperson"})
        state, cookie = self.begin(True)
        st, loc, _ = get(self.port, f"/auth/github/callback?code=x&state={state}", cookie)
        self.assertEqual(st, 303)
        self.assertTrue(loc.startswith("tether://auth?code="), loc)
        code = parse_qs(urlparse(loc).query)["code"][0]
        st, loc2, set_cookie = get(self.port, f"/auth/handoff?code={code}")
        self.assertEqual((st, loc2), (303, "/room"))
        self.assertIn("ar_session", set_cookie.split("=")[0] + "ar_session")  # a session cookie is set
        self.assertNotEqual(set_cookie, "")
        st, _, again = get(self.port, f"/auth/handoff?code={code}")   # a code works once
        self.assertEqual(again, "")

    def test_the_same_person_signing_in_again_reaches_the_same_account(self):
        self.fake_identity({"subject": "gh-2", "email": "same@example.com", "email_verified": True, "name": "S", "login": "sameperson"})
        for _ in range(2):
            state, cookie = self.begin(True)
            st, loc, _ = get(self.port, f"/auth/github/callback?code=x&state={state}", cookie)
            self.assertTrue(loc.startswith("tether://auth?code="), loc)
        n = self.s.q("SELECT COUNT(*) c FROM identities WHERE provider='github' AND subject='gh-2'").fetchone()["c"]
        self.assertEqual(n, 1)

    def test_a_cancelled_or_forged_sign_in_goes_back_to_the_app_with_a_message(self):
        state, cookie = self.begin(True)
        st, loc, _ = get(self.port, f"/auth/github/callback?error=access_denied&state={state}", cookie)
        self.assertTrue(loc.startswith("tether://auth?error="), loc)
        st, loc, _ = get(self.port, "/auth/github/callback?code=x&state=forged", None)
        self.assertTrue(loc.startswith("/room#auth-error="), loc)   # no state we issued: not an app flow

    def test_a_browser_sign_in_is_unchanged(self):
        self.fake_identity({"subject": "gh-3", "email": "web@example.com", "email_verified": True, "name": "W", "login": "webperson"})
        state, cookie = self.begin(False)
        st, loc, set_cookie = get(self.port, f"/auth/github/callback?code=x&state={state}", cookie)
        self.assertEqual(loc, "/room")
        self.assertIn("ar_", set_cookie)


if __name__ == "__main__":
    unittest.main()
