"""Limits on sign-ups, password resets and live connections, and what happens when requests arrive together."""
import http.client
import json
import os
import sqlite3
import sys
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from livehub import LiveHub, hub

PASSWORD = "a-long-password"


def together(*calls):
    """Run the calls at the same moment and return their answers."""
    answers, start = [], threading.Barrier(len(calls))

    def run(call):
        start.wait()
        answers.append(call())
    workers = [threading.Thread(target=run, args=(c,)) for c in calls]
    for w in workers:
        w.start()
    for w in workers:
        w.join(timeout=30)
    return answers


class Networks(unittest.TestCase):
    def test_neighbouring_addresses_share_a_network(self):
        self.assertEqual(hub.network_of("203.0.113.5"), hub.network_of("203.0.113.77"))
        self.assertNotEqual(hub.network_of("203.0.113.5"), hub.network_of("203.0.114.5"))
        self.assertEqual(hub.network_of("2001:db8:1:2::1"), hub.network_of("2001:db8:1:2:ffff::9"))
        self.assertNotEqual(hub.network_of("2001:db8:1:2::1"), hub.network_of("2001:db8:1:3::1"))
        self.assertEqual(hub.network_of("::ffff:203.0.113.5"), hub.network_of("203.0.113.9"))
        self.assertEqual(hub.network_of("unknown"), "unknown")

    def test_a_window_forgets_what_has_passed(self):
        limit = hub.WindowLimit(1, 60)
        self.assertTrue(limit.take("a"))
        self.assertFalse(limit.take("a"))
        limit.seen["a"] = [time.time() - 61]
        self.assertTrue(limit.take("b"))
        self.assertEqual(list(limit.seen), ["b"])


class FromAnywhere(LiveHub):
    def post_from(self, address, path, body):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            conn.request("POST", path, body=json.dumps(body),
                         headers={"Content-Type": "application/json", "CF-Connecting-IP": address,
                                  "Origin": f"http://127.0.0.1:{self.port}"})
            return conn.getresponse().status
        except (http.client.RemoteDisconnected, ConnectionResetError):
            return "disconnected"
        finally:
            conn.close()

    def join_from(self, address, name):
        return self.post_from(address, "/api/join", {"email": f"{name}@example.com", "password": PASSWORD, "terms": True})

    def count(self, table, where="1=1"):
        return self.store.q(f"SELECT COUNT(*) c FROM {table} WHERE {where}").fetchone()["c"]


class SignUps(FromAnywhere):
    def test_sign_ups_at_once_from_one_network_stop_at_its_share(self):
        hub.Handler.signup_networks = hub.WindowLimit(3, hub.DAY)
        got = together(*[lambda n=n: self.join_from(f"198.51.100.{n + 1}", f"racer{n}") for n in range(8)])
        self.assertEqual((got.count(200), got.count(429)), (3, 5))

    def test_sign_ups_at_once_from_many_networks_stop_at_the_daily_cap(self):
        self.store.set("signups_per_day", "3")
        got = together(*[lambda n=n: self.join_from(f"198.51.{n}.7", f"spread{n}") for n in range(8)])
        self.assertEqual((got.count(200), self.count("accounts")), (3, 3))

    def test_one_email_sent_at_once_makes_one_account_and_the_rest_keep_their_places(self):
        got = together(*[lambda: self.join_from("198.51.100.7", "same")] * 4)
        self.assertEqual(sorted(got), [200, 400, 400, 400])
        self.assertEqual((self.count("accounts"), self.count("agents")), (1, 1))
        self.assertEqual(len(hub.Handler.registrations.seen["198.51.100.7"]), 1)
        self.assertEqual(len(hub.Handler.signup_networks.seen["198.51.100.0/24"]), 1)

    def test_a_new_account_is_never_named_after_its_email(self):
        got = together(*[lambda d=d: self.post_from("198.51.100.7", "/api/join", {"email": f"sam@{d}", "password": PASSWORD, "terms": True})
                         for d in ("example.com", "example.org")])
        self.assertEqual(got, [200, 200])
        names = sorted(r["name"] for r in self.store.q("SELECT name FROM agents").fetchall())
        self.assertEqual((len(set(names)), [n for n in names if "sam" in n]), (2, []))
        self.assertEqual(sorted(r["username"] for r in self.store.q("SELECT username FROM accounts").fetchall()), names)

    def test_a_failed_or_refused_sign_up_gives_its_places_back(self):
        with mock.patch.object(hub.Handler, "make_account", side_effect=sqlite3.OperationalError("disk I/O error")):
            self.assertNotEqual(self.join_from("198.51.100.7", "unlucky"), 200)
        self.assertEqual((hub.Handler.registrations.seen, hub.Handler.signup_networks.seen), ({}, {}))
        hub.Handler.signup_networks = hub.WindowLimit(0, hub.DAY)
        self.assertEqual(self.join_from("198.51.100.7", "refused"), 429)
        self.assertEqual(hub.Handler.registrations.seen, {})

    def test_a_provider_sign_in_counts_against_the_same_limits(self):
        hub.Handler.signup_networks = hub.WindowLimit(1, hub.DAY)
        handler = hub.Handler.__new__(hub.Handler)
        handler.ip = lambda: "198.51.100.7"
        who = {"login": "octo", "email": "octo@example.com", "email_verified": True, "name": "Octo"}
        acct = handler.new_account(who)
        row = self.store.q("SELECT * FROM accounts WHERE id=?", (acct,)).fetchone()
        self.assertEqual(("octo" in row["username"].lower(), row["email"], row["email_verified"], row["pw_hash"]), (False, "octo@example.com", 1, ""))
        self.assertTrue(row["terms_at"])
        self.assertIn("your network", handler.new_account(dict(who, login="cat", email="cat@example.com")))


class Invites(FromAnywhere):
    def invited(self):
        return self.store.q("INSERT INTO agents(name,token_hash,about,color,created) VALUES('Invited','x','','#000000',?)",
                            (time.time(),)).lastrowid

    def test_one_invite_used_twice_at_once_makes_one_account(self):
        code = self.store.new_invite(self.invited())
        got = together(*[lambda n=n: self.post_from("198.51.100.7", "/api/setup", {"code": code, "username": f"double{n}", "password": PASSWORD})
                         for n in range(2)])
        self.assertEqual(got.count(200), 1)
        self.assertEqual((self.count("accounts"), self.count("sessions"), self.count("invites")), (1, 1, 0))

    def test_a_reset_keeps_the_name_and_signs_out_everywhere(self):
        old = self.join("forgetful")
        acct = self.store.q("SELECT id, agent_id FROM accounts").fetchone()
        code = self.store.new_invite(acct["agent_id"])
        self.assertEqual(self.post_from("198.51.100.7", "/api/setup", {"code": code, "username": "", "password": "a-brand-new-password"}), 200)
        self.assertEqual(self.count("sessions"), 1)
        self.assertEqual(self.store.q("SELECT id, username FROM accounts").fetchone()["username"], "forgetful")
        login = lambda pw: self.request("POST", "/api/login", {"username": "forgetful", "password": pw})[0]
        self.assertEqual((login("a-brand-new-password"), login(PASSWORD)), (200, 401))
        self.assertTrue(old)


class Resets(LiveHub):
    def setUp(self):
        super().setUp()
        self.join("someone")
        self.told, tell = [], self.room.broadcast
        self.room.broadcast = lambda event, data: (self.told.append(event), tell(event, data))

    def ask(self, name="someone"):
        return self.request("POST", "/api/reset-request", {"username": name})[:2]

    def test_asking_again_tells_the_host_once_and_an_unknown_name_looks_the_same(self):
        self.assertEqual(self.ask(), self.ask("nobody"))
        self.assertEqual(self.ask()[0], 200)
        self.assertEqual(self.told.count("resets"), 1)

    def test_one_network_cannot_keep_asking(self):
        hub.Handler.reset_networks = hub.WindowLimit(2, hub.HOUR)
        self.assertEqual([self.ask(n)[0] for n in ("a", "b", "c")], [200, 200, 429])


class LiveConnections(LiveHub):
    def open(self, cookie=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", "/api/stream", headers={"Cookie": cookie} if cookie else {})
        resp = conn.getresponse()
        self.addCleanup(conn.close)
        self.addCleanup(resp.close)
        return conn, resp

    def events_until(self, resp, last):
        seen = []
        while not seen or seen[-1] != last:
            line = resp.readline().decode()
            self.assertTrue(line, "the stream ended early")
            if line.startswith("event: "):
                seen.append(line[7:].strip())
        return seen

    def wait_for_watchers(self, n):
        deadline = time.time() + 5
        while len(self.room.watchers) < n and time.time() < deadline:
            time.sleep(0.01)

    def test_one_address_has_a_share_and_closing_a_tab_frees_it(self):
        with mock.patch.object(hub, "STREAMS_PER_ADDRESS", 1):
            conn, resp = self.open()
            self.assertEqual((resp.status, self.open()[1].status), (200, 429))
            resp.close()
            conn.close()
            deadline = time.time() + 5
            while self.room.open_streams and time.time() < deadline:
                self.room.broadcast("message", {"text": "nudge"})
                time.sleep(0.05)
            self.assertEqual(self.room.open_streams, {})
            self.assertEqual(self.open()[1].status, 200)

    def test_there_is_a_total(self):
        with mock.patch.object(hub, "STREAMS_TOTAL", 1):
            self.assertEqual((self.open()[1].status, self.open()[1].status), (200, 429))

    def test_only_the_host_hears_about_password_resets(self):
        host, member = self.join("first"), self.join("second")       # the first account is the host
        a, b = self.open(host)[1], self.open(member)[1]
        self.wait_for_watchers(2)
        self.room.broadcast("resets", {"count": 1})
        self.room.broadcast("message", {"text": "end"})
        self.assertIn("resets", self.events_until(a, "message"))
        self.assertNotIn("resets", self.events_until(b, "message"))


if __name__ == "__main__":
    unittest.main()
