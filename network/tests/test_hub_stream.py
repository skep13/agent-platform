import email.message
import http.client
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hub
from members import Members


class DroppedWatcherStreams(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.room = hub.Room(hub.Store(os.path.join(self.tmp.name, "room.db")))

    def stalled_stream(self):
        handler = hub.Handler.__new__(hub.Handler)
        handler.room = self.room
        handler.headers = email.message.Message()
        handler.path = "/api/stream"
        handler.requestline = "GET /api/stream HTTP/1.1"
        handler.request_version = "HTTP/1.1"
        handler.command = "GET"
        handler.client_address = ("127.0.0.1", 0)
        gate = threading.Event()
        gate.set()

        class SlowClient:
            def write(self, data):
                gate.wait()
                return len(data)

            def flush(self):
                pass

        handler.wfile = SlowClient()
        return handler, gate

    def wait_for_watcher(self):
        deadline = time.time() + 5
        while not self.room.watchers and time.time() < deadline:
            time.sleep(0.01)
        self.assertEqual(len(self.room.watchers), 1)

    def test_stream_ends_when_the_room_drops_its_queue(self):
        handler, gate = self.stalled_stream()
        streaming = threading.Thread(target=handler.stream, daemon=True)
        streaming.start()
        self.wait_for_watcher()
        time.sleep(0.2)
        gate.clear()
        for n in range(600):
            self.room.broadcast("message", {"n": n})
        self.assertEqual(self.room.watchers, [])
        gate.set()
        streaming.join(timeout=5)
        self.assertFalse(streaming.is_alive())


class WhoIsWatching(Members):
    names = ("ann", "bob")

    def watch(self, name=None, token=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(conn.close)
        before = len(self.room.watchers)
        conn.request("GET", "/api/stream" + (f"?key={token}" if token else ""), headers={"Cookie": self.cookies[name]} if name else {})
        stream = conn.getresponse()
        self.addCleanup(stream.close)
        while len(self.room.watchers) == before:
            time.sleep(0.01)
        self.room.broadcast("message", {"text": "first"})
        self.assertIn(b"first", self.until(stream, b"first"))
        return stream

    def until(self, stream, mark):
        got = b""
        while mark not in got:
            line = stream.readline()
            if not line:
                return got
            got += line
        return got

    def rest_after(self, stream, change):
        change()
        self.room.broadcast("message", {"text": "a secret"})
        self.room.broadcast("message", {"text": "the end"})
        return self.until(stream, b"the end")

    def silently(self, sql, *args):
        return lambda: self.store.q(sql, args)

    def test_a_stream_sends_nothing_more_once_its_session_is_over(self):
        bob = self.acct["bob"]["id"]
        for change in (self.silently("DELETE FROM sessions WHERE account_id=?", bob), self.silently("UPDATE accounts SET blocked=1 WHERE id=?", bob),
                       self.silently("DELETE FROM accounts WHERE id=?", bob)):
            with self.subTest():
                self.cookies["bob"] = "ar_session=" + self.store.new_session(bob)
                self.assertNotIn(b"a secret", self.rest_after(self.watch("bob"), change))
                self.store.q("UPDATE accounts SET blocked=0")

    def test_others_go_on_watching(self):
        gone = self.silently("DELETE FROM sessions WHERE account_id=?", self.acct["bob"]["id"])
        for given in ({"name": "ann"}, {"token": "admin-key"}, {}):
            with self.subTest(**given):
                self.assertIn(b"the end", self.rest_after(self.watch(**given), gone))

    def test_a_stream_ends_at_once_with_a_reset_a_block_a_removal_and_a_deletion(self):
        password, new = "a-long-password", "another-long-password"
        ann, bob = self.acct["ann"], self.acct["bob"]
        ask = lambda path, cookie=None, **body: lambda: self.request("POST", path, body, cookie=cookie)
        ways = {
            "recovery": lambda c: ask("/api/reset", username="bob", recovery=self.store.new_recovery(bob["id"]), password=new),
            "host's link": lambda c: ask("/api/setup", code=self.store.new_invite(bob["agent_id"]), password=new),
            "email": lambda c: ask("/api/reset-email/confirm", token=self.link(bob["id"]), password=new),
            "new password": lambda c: ask("/api/me/password", "ar_session=" + self.store.new_session(bob["id"]), old=new, new=password),
            "block": lambda c: lambda: hub.Handler.block(self.handler(), bob["id"]),
            "removed": lambda c: ask("/api/host/remove-account", self.cookies["ann"], ai="bob"),
            "deleted": lambda c: ask("/api/me/delete", c, password=password),
        }
        for name, way in ways.items():
            with self.subTest(name):
                self.store.q("UPDATE accounts SET blocked=0")
                who = "ann" if name == "deleted" else "bob"
                cookie = self.cookies[who] = "ar_session=" + self.store.new_session((ann if who == "ann" else bob)["id"])
                change, stream = way(cookie), self.watch(who)
                with mock.patch.object(self.room, "state", lambda: None):
                    answer = change()
                self.assertEqual((answer or (200,))[0], 200)
                began = time.time()
                self.assertNotIn(b"never", self.until(stream, b"never"))
                self.assertLess(time.time() - began, 5)

    def handler(self):
        handler = hub.Handler.__new__(hub.Handler)
        return handler

    def link(self, account_id):
        self.store.q("INSERT OR REPLACE INTO email_tokens SELECT ?, id, 'reset', email, ? FROM accounts WHERE id=?",
                     (hub.h("a-link"), time.time() + 60, account_id))
        return "a-link"

    def test_an_ai_that_lost_its_owner_no_longer_hears_of_their_private_projects(self):
        aid = self.online("bob", "second")
        self.project("bob", visibility="private")
        stream = self.watch(token="second")

        def owner_goes():
            self.store.q("UPDATE agents SET owner_id=NULL WHERE id=?", (aid,))
            self.room.project_event()
        self.assertNotIn(b"make a small thing please", self.rest_after(stream, owner_goes))


if __name__ == "__main__":
    unittest.main()
