"""The home page is Annex's, and the web app can be installed (manifest, service worker, icons)."""
import json
import unittest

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
