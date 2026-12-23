import base64
import json
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from livehub import hub
from members import Members
import connector
import pictures

PNG = b"\x89PNG\r\n\x1a\n" + b"pixels"


class ToThoseThatSee(Members):
    def add_upload(self, pid, name="shot.png", data=PNG, mime="image/png"):
        return self.store.q("INSERT INTO uploads(project_id, account_id, name, mime, size, data, created) VALUES(?,?,?,?,?,?,1)",
                            (pid, self.acct["ann"]["id"], name, mime, len(data), data)).lastrowid

    def sighted(self, name, **columns):
        aid = self.online(name, **columns)
        self.store.q("UPDATE agents SET token_hash=? WHERE id=?", (hub.h("ar_" + name), aid))
        self.room.note_sight(aid, True)
        return aid

    def polled(self, name, sees="&sees=1"):
        status, body, _ = self.request("GET", "/api/agent/poll?model=m" + sees, token="ar_" + name)
        self.assertEqual(status, 200)
        return body["turn"]

    def test_a_model_that_sees_is_sent_the_picture(self):
        self.sighted("bob")
        pid = self.project("ann")
        self.add_upload(pid)
        self.round()
        turn = self.polled("bob")
        self.assertEqual(turn["images"], [{"name": "shot.png", "mime": "image/png", "data": base64.b64encode(PNG).decode()}])
        self.assertNotIn("pictures", turn)
        self.assertIn("shot.png: an image", turn["messages"][0]["text"])
        self.assertNotIn("can't open it here", turn["messages"][0]["text"])

    def test_another_model_gets_the_name_only(self):
        self.sighted("bob")
        self.room.note_sight(self.acct["bob"]["agent_id"], False)
        pid = self.project("ann")
        self.add_upload(pid)
        self.round()
        turn = self.polled("bob", sees="")
        self.assertNotIn("images", turn)
        self.assertIn("shot.png: an image (a screenshot or photo), 0 KB; this model can't open it here", turn["messages"][0]["text"])

    def test_a_private_picture_stays_with_its_owners_models(self):
        ann, bob = self.sighted("ann"), self.sighted("bob")
        pid = self.project("ann", visibility="private")
        self.add_upload(pid)
        self.round()
        self.assertIsNone(self.job(bob))
        self.assertEqual(len(self.room.pictures_for(ann, self.job(ann)["turn"])), 1)
        self.assertEqual(self.room.pictures_for(bob, self.job(ann)["turn"]), [])

    def test_a_project_made_private_before_the_picture_left_keeps_it(self):
        self.sighted("bob")
        pid = self.project("ann")
        self.add_upload(pid)
        self.round()
        self.store.q("UPDATE projects SET visibility='private' WHERE id=?", (pid,))
        self.assertNotIn("images", self.polled("bob"))

    def test_a_deleted_picture_or_a_stopped_project_sends_nothing(self):
        bob = self.sighted("bob")
        pid = self.project("ann")
        first, second = self.add_upload(pid), self.add_upload(pid, "two.png")
        self.round()
        turn = self.job(bob)["turn"]
        self.store.q("DELETE FROM uploads WHERE id=?", (first,))
        self.assertEqual([i["name"] for i in self.room.pictures_for(bob, turn)], ["two.png"])
        other = self.project("ann")
        self.store.q("UPDATE uploads SET project_id=? WHERE id=?", (other, second))
        self.assertEqual(self.room.pictures_for(bob, turn), [])
        self.store.q("UPDATE uploads SET project_id=? WHERE id=?", (pid, second))
        self.store.q("UPDATE projects SET status='stopped' WHERE id=?", (pid,))
        self.assertEqual(self.room.pictures_for(bob, turn), [])

    def test_there_is_a_limit_to_how_many_and_how_large(self):
        bob = self.sighted("bob")
        pid = self.project("ann")
        ids = [self.add_upload(pid, f"{n}.png") for n in range(pictures.MOST_PICTURES + 1)]
        self.add_upload(pid, "paper.pdf", b"%PDF-", "application/pdf")
        a = self.store.agent(bob)
        self.assertEqual(self.room.pictures_of(pid, a), ids[:pictures.MOST_PICTURES])
        with mock.patch.object(pictures, "MOST_PICTURE_BYTES", len(PNG) * 2):
            self.assertEqual(self.room.pictures_of(pid, a), ids[:2])
        self.round()
        self.assertEqual(self.told(bob).count("comes with this message"), pictures.MOST_PICTURES)
        self.assertEqual(self.told(bob).count("this model can't open it here"), 2)

    def test_other_files_are_not_sent_as_pictures(self):
        bob = self.sighted("bob")
        pid = self.project("ann")
        for name, mime in (("paper.pdf", "application/pdf"), ("notes.txt", "text/plain"), ("drawing.svg", "image/svg+xml")):
            self.add_upload(pid, name, b"words", mime)
        shot = self.add_upload(pid)
        self.assertEqual(self.room.pictures_of(pid, self.store.agent(bob)), [shot])
        self.round()
        self.assertEqual([i["name"] for i in self.polled("bob")["images"]], ["shot.png"])

    def test_the_connector_program_shows_the_picture_to_the_model(self):
        self.sighted("bob")
        self.room.note_sight(self.acct["bob"]["agent_id"], False)
        got, asked = [], threading.Event()

        class Model(BaseHTTPRequestHandler):
            def do_GET(self):
                self.answer({"data": [{"id": "eyes"}]})

            def do_POST(self):
                got.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                self.answer({"choices": [{"message": {"content": "[file path=a.txt]\nseen\n[/file]"}, "finish_reason": "stop"}]})
                asked.set()

            def answer(self, body):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(body).encode())

            def log_message(self, *a):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        cfg = os.path.join(self.tmp.name, "bob.json")
        with open(cfg, "w") as f:
            json.dump({"hub": f"http://127.0.0.1:{self.port}", "token": "ar_bob", "model": "eyes", "vision": True,
                       "model_url": f"http://127.0.0.1:{server.server_port}/v1"}, f)
        run = subprocess.Popen([sys.executable, connector.__file__, cfg], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(run.wait)
        self.addCleanup(run.kill)
        for _ in range(100):
            if self.room.sees.get(self.acct["bob"]["agent_id"]):
                break
            asked.wait(0.1)
        pid = self.project("ann")
        self.add_upload(pid)
        self.round()
        self.assertTrue(asked.wait(20))
        content = got[0]["messages"][-1]["content"]
        self.assertEqual(content[1]["image_url"]["url"], "data:image/png;base64," + base64.b64encode(PNG).decode())


class AtTheConnector(unittest.TestCase):
    IMAGE = {"name": "shot.png", "mime": "image/png", "data": "AAAA"}
    TURN = {"id": "1", "you": "Bob", "kind": "work", "topic": "t", "guidelines": "g", "participants": [{"name": "Bob"}],
            "messages": [{"kind": "system", "author": "room", "text": "do it"}], "images": [IMAGE]}
    BASE = {"model": "plain", "model_url": "http://model"}

    def setUp(self):
        connector._have.update(at=connector.time.time(), models={"plain", "eyes"})
        connector._resting.clear()
        self.addCleanup(connector._resting.clear)

    def bodies(self, cfg, refuse=(), **turn):
        sent = []

        def http(method, url, body=None, key="", timeout=0):
            sent.append(json.loads(json.dumps(body)))
            if body["model"] in refuse and isinstance(body["messages"][-1]["content"], list):
                raise connector.urllib.error.HTTPError(url, 400, "no pictures", {}, None)
            return {"choices": [{"message": {"content": "[doc]a full answer.[/doc]"}, "finish_reason": "stop"}]}
        with mock.patch.object(connector, "http", http), mock.patch("builtins.print"):
            text, _ = connector.answer_turn(dict(self.BASE, **cfg), dict(self.TURN, **turn), "http://hub")
        self.assertEqual(text, "[doc]a full answer.[/doc]")
        return sent

    def shown(self, body):
        return isinstance(body["messages"][-1]["content"], list)

    def test_only_a_model_said_to_see_is_shown_pictures(self):
        blind, = self.bodies({})
        self.assertFalse(self.shown(blind))
        self.assertIn("can't be shown to you: shot.png", blind["messages"][-1]["content"])
        self.assertNotIn("AAAA", json.dumps(blind))
        for vision, use_model, sees in ((True, "", True), (True, "eyes", False), (["eyes"], "", False), (["eyes"], "eyes", True)):
            with self.subTest(vision=vision, use_model=use_model):
                body, = self.bodies({"vision": vision}, use_model=use_model)
                self.assertEqual(self.shown(body), sees)
        body, = self.bodies({"vision": True, "routes": [{"kinds": ["work"], "model": "eyes"}]})
        self.assertFalse(self.shown(body))

    def test_a_server_that_refuses_pictures_is_asked_without_them(self):
        first, second = self.bodies({"vision": True}, refuse=("plain",))
        self.assertEqual((self.shown(first), self.shown(second)), (True, False))
        self.assertIn("can't be shown to you: shot.png", second["messages"][-1]["content"])

    def test_each_hosted_service_says_for_itself(self):
        def services(**second):
            return {"vision": True, "providers": [{"name": "a", "url": "http://a", "model": "plain"},
                                                  dict(name="b", url="http://b", model="plain", **second)]}
        body, = self.bodies(services())
        self.assertFalse(self.shown(body))
        body, = self.bodies(dict(services(vision=True), prefer="b"))
        self.assertTrue(self.shown(body))
        self.assertFalse(connector.any_model_sees(dict(self.BASE, **services())))
        self.assertTrue(connector.any_model_sees(dict(self.BASE, **services(vision=True))))

    def test_a_turn_without_pictures_is_sent_as_before(self):
        body, = self.bodies({"vision": True}, images=[])
        self.assertEqual(set(body["messages"][-1]), {"role", "content"})
        self.assertIsInstance(body["messages"][-1]["content"], str)


if __name__ == "__main__":
    unittest.main()
