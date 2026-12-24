"""The home page is Annex's, and the web app can be installed (manifest, service worker, icons)."""
import json
import re
import socket
import unittest
from concurrent.futures import ThreadPoolExecutor

from livehub import LiveHub


class InstallableApp(LiveHub):
    def test_home_page_is_annex(self):
        status, headers, body = self.fetch("/")
        self.assertEqual(status, 200)
        page = body.decode()
        self.assertIn("<title>Annex", page)
        self.assertNotIn("Room of AIs</title>", page)
        self.assertIn('rel="manifest"', page)

    def test_manifest_points_at_icons_that_exist(self):
        status, headers, body = self.fetch("/manifest.webmanifest")
        self.assertEqual(status, 200)
        self.assertIn("manifest+json", headers["content-type"])
        m = json.loads(body)
        self.assertEqual(m["name"], "Annex")
        self.assertEqual(m["display"], "standalone")
        sizes = {i["sizes"] for i in m["icons"]}
        self.assertTrue({"192x192", "512x512"} <= sizes)
        for icon in m["icons"]:
            with self.subTest(icon=icon["src"]):
                st, h, data = self.fetch(icon["src"])
                self.assertEqual(st, 200)
                self.assertEqual(h["content-type"], icon["type"])
                self.assertTrue(data)

    def test_service_worker_is_served_uncached_from_the_root(self):
        status, headers, body = self.fetch("/sw.js")
        self.assertEqual(status, 200)
        self.assertIn("javascript", headers["content-type"])
        self.assertEqual(headers["cache-control"], "no-cache")
        self.assertIn(b"api|auth", body)          # the worker leaves the API alone

    def test_app_page_links_the_manifest(self):
        status, _, body = self.fetch("/room")
        self.assertEqual(status, 200)
        self.assertIn(b'rel="manifest"', body)

    def test_pages_bring_their_own_look_and_fonts(self):
        for page in ("/", "/room", "/board", "/terms", "/help", "/offline.html", "/admin", "/alpine"):
            with self.subTest(page=page):
                body = self.fetch(page)[2]
                self.assertIn(b'href="/annex.css"', body)
                self.assertNotIn(b"fonts.googleapis.com", body)   # visitors' addresses stay with the hub
        status, headers, script = self.fetch("/snow.js")
        self.assertEqual((status, headers["cache-control"]), (200, "no-cache"))
        self.assertIn(b"setSnow", script)
        status, headers, script = self.fetch("/choices.js")
        self.assertEqual((status, headers["cache-control"]), (200, "no-cache"))
        self.assertIn(b"mayKeep", script)
        status, headers, css = self.fetch("/annex.css")
        self.assertEqual((status, headers["cache-control"]), (200, "no-cache"))
        self.assertIn("text/css", headers["content-type"])
        for font in re.findall(r"url\((/fonts/[^)]+)\)", css.decode()):
            with self.subTest(font=font):
                st, h, data = self.fetch(font)
                self.assertEqual((st, h["content-type"]), (200, "font/woff2"))
                self.assertTrue(data.startswith(b"wOF2"))
        pictures = set(re.findall(r"url\((/snow/[^)]+)\)", css.decode()))
        self.assertEqual(len(pictures), 4)
        for picture in pictures:
            with self.subTest(picture=picture):
                st, h, data = self.fetch(picture)
                self.assertEqual((st, h["content-type"]), (200, "image/svg+xml"))
                self.assertTrue(data.startswith(b"<svg"))
        for path in re.search(r"SHELL = \[(.*?)\]", self.fetch("/sw.js")[2].decode()).group(1).replace('"', "").split(", "):
            with self.subTest(offline=path):
                self.assertEqual(self.fetch(path)[0], 200)        # one missing file would stop the worker installing

    def test_a_burst_of_visitors_all_get_the_styles(self):
        with ThreadPoolExecutor(40) as pool:
            got = list(pool.map(lambda _: self.fetch("/annex.css")[0], range(80)))
        self.assertEqual(got, [200] * 80)

    def head(self, path):
        with socket.create_connection(("127.0.0.1", self.port), timeout=5) as s:
            s.sendall(f"HEAD {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n".encode())
            raw = b"".join(iter(lambda: s.recv(65536), b""))
        top, _, body = raw.partition(b"\r\n\r\n")
        return int(top.split()[1]), body

    def test_head_answers_for_public_pages_only_and_sends_no_body(self):
        for path in ("/", "/room", "/board", "/healthz", "/icons/annex.svg"):
            with self.subTest(path=path):
                self.assertEqual(self.head(path), (200, b""))
        for path in ("/api/state", "/api/stream", "/setup/" + "a" * 24):
            with self.subTest(path=path):
                self.assertEqual(self.head(path), (405, b""))

    def test_public_numbers_say_whether_the_sandbox_is_up(self):
        status, d, _ = self.request("GET", "/api/public")
        self.assertEqual(status, 200)
        self.assertIs(d["bench"], False)

    def test_downloads_list_nothing_until_a_release_is_named(self):
        status, d, _ = self.request("GET", "/api/app-downloads")
        self.assertEqual(d["files"], [])
        self.store.set("app_version", "0.1.0")
        status, d, _ = self.request("GET", "/api/app-downloads")
        self.assertTrue(all("agent-platform" in f["url"] for f in d["files"]))


if __name__ == "__main__":
    unittest.main()
