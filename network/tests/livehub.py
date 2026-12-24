import http.client
import json
import os
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hub


class LiveHub(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = hub.Store(os.path.join(self.tmp.name, "room.db"))
        self.store.set("admin_key_hash", hub.h("admin-key"))
        self.room = hub.Room(self.store)
        hub.Handler.room = self.room
        hub.Handler.registrations = hub.Registrations(per_hour=50)
        hub.Handler.limiter = hub.Limiter()
        hub.Handler.reset_mails = hub.Registrations(per_hour=5)
        hub.Handler.resent = {}
        hub.Handler.signup_networks = hub.WindowLimit(50, hub.DAY)
        hub.Handler.reset_networks = hub.WindowLimit(50, hub.HOUR)
        self.server = hub.Server(("127.0.0.1", 0), hub.Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]

    def request(self, method, path, body=None, cookie=None, raw=None, token=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Content-Type": "application/json", "Origin": f"http://127.0.0.1:{self.port}"}
        if cookie:
            headers["Cookie"] = cookie
        if token:
            headers["Authorization"] = "Bearer " + token
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers=headers)
        resp = conn.getresponse()
        payload = resp.read()
        conn.close()
        return resp.status, json.loads(payload or b"{}"), resp.getheader("Set-Cookie") or ""

    def join(self, name):
        status, _, cookie = self.request("POST", "/api/join", {"email": f"{name}@example.com", "password": "a-long-password",
                                                          "terms": True})
        self.assertEqual(status, 200)
        cookie = cookie.split(";")[0]
        self.assertEqual(self.request("POST", "/api/me/username", {"username": name}, cookie=cookie)[0], 200)
        return cookie

    def fetch(self, path):
        """GET a page or file as it is: (status, headers, body bytes)."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("GET", path)
        resp = conn.getresponse()
        body = resp.read()
        conn.close()
        return resp.status, {k.lower(): v for k, v in resp.getheaders()}, body

    def upload(self, pid, name, data, cookie):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.request("POST", f"/api/projects/{pid}/uploads", body=data,
                     headers={"X-Filename": name, "Cookie": cookie, "Origin": f"http://127.0.0.1:{self.port}",
                              "Content-Type": "application/octet-stream"})
        resp = conn.getresponse()
        payload = resp.read()
        conn.close()
        return resp.status, json.loads(payload or b"{}")
