import unittest
from unittest import mock

from members import Members


class SiteLinks(Members):
    def setUp(self):
        super().setUp()
        self.pid = self.project("ann", visibility="public")
        self.store.save_file(self.pid, "index.html", "<p>the page</p>", "ann", 1)

    def link(self, name="ann"):
        return self.request("GET", f"/api/projects/{self.pid}", cookie=self.cookies[name])[1].get("site")

    def seen_by(self, visibility):
        self.assertEqual(self.request("POST", f"/api/projects/{self.pid}/visibility", {"visibility": visibility}, cookie=self.cookies["ann"])[0], 200)

    def opens(self, link):
        status, _, body = self.fetch(link)
        self.assertEqual(b"the page" in body, status == 200)
        return status

    def test_an_old_link_stops_when_the_project_goes_private_and_stays_stopped(self):
        old = self.link("bob")
        self.assertEqual(self.opens(old), 200)
        self.seen_by("private")
        self.assertEqual(self.opens(old), 404)
        self.assertIsNone(self.link("bob"))
        self.assertEqual(self.opens(self.link()), 200, "the owner still sees the page")
        self.seen_by("public")
        self.assertEqual(self.opens(old), 404)
        self.assertNotEqual(self.link("bob"), old)
        self.assertEqual(self.opens(self.link("bob")), 200)

    def test_an_old_link_stops_when_the_host_hides_the_project(self):
        for before in ("public", "private"):
            with self.subTest(before=before):
                self.seen_by(before)
                old = self.link()
                self.assertEqual(self.opens(old), 200)
                self.request("POST", "/api/report", {"kind": "project", "id": self.pid, "reason": "x"}, cookie=self.cookies["bob"])
                report = self.store.q("SELECT MAX(id) id FROM reports").fetchone()["id"]
                self.assertEqual(self.request("POST", f"/api/host/reports/{report}", {"action": "hide"}, token="admin-key")[0], 200)
                self.assertEqual(self.opens(old), 404)

    def test_a_link_goes_on_while_everyone_may_still_see_the_project(self):
        old = self.link()
        self.seen_by("members")
        self.seen_by("public")
        self.assertEqual((self.link(), self.opens(old)), (old, 200))

    def test_other_projects_keep_their_links(self):
        other = self.project("ann", visibility="public")
        self.store.save_file(other, "index.html", "<p>the page</p>", "ann", 1)
        theirs = self.room.site_link(self.store.project(other))
        self.seen_by("private")
        self.assertEqual(self.opens(theirs), 200)

    def test_a_deleted_project_has_no_link(self):
        old = self.link()
        self.store.delete_project(self.pid)
        self.assertEqual(self.fetch(old)[0], 404)
        self.assertIsNone(self.room.site_token(self.pid))

    def test_no_new_link_is_told_to_someone_who_loses_sight_of_the_project_meanwhile(self):
        with self.meanwhile(self.room, "site_link", lambda: self.seen_by("private")):
            told = self.link("bob")
        self.changing.join()
        self.assertEqual(self.store.project(self.pid)["visibility"], "private")
        self.assertEqual(self.opens(told), 404)

    def test_no_link_is_told_to_someone_who_is_signed_out_meanwhile(self):
        self.seen_by("members")
        find = self.store.session_account

        def signed_out_after(token):
            found = find(token)
            self.store.q("DELETE FROM sessions WHERE account_id=?", (self.acct["bob"]["id"],))
            return found
        with mock.patch.object(self.store, "session_account", signed_out_after):
            self.assertIsNone(self.link("bob"))

    def test_an_old_link_shows_nothing_written_after_the_project_goes_private(self):
        old = self.link("bob")

        def goes_on_in_private():
            self.seen_by("private")
            self.store.save_file(self.pid, "index.html", "<p>a secret</p>", "ann", 1)
        with self.meanwhile(self.store, "file", goes_on_in_private):
            shown = self.fetch(old)[2]
        self.changing.join()
        self.assertNotIn(b"a secret", shown)
        self.assertEqual(self.opens(old), 404)

    def test_the_value_behind_a_link_is_told_to_nobody(self):
        key = self.store.q("SELECT site_key FROM projects WHERE id=?", (self.pid,)).fetchone()["site_key"]
        self.assertRegex(key, r"\A[0-9a-f]{32}\Z")
        for path in (f"/api/projects/{self.pid}", "/api/projects", "/api/me/export"):
            with self.subTest(path=path):
                status, said, _ = self.request("GET", path, cookie=self.cookies["ann"])
                self.assertEqual(status, 200)
                self.assertIn("make a small thing", str(said))
                self.assertNotIn("site_key", str(said))
                self.assertNotIn(key, str(said))


if __name__ == "__main__":
    unittest.main()
