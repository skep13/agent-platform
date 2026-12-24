import http.client
import json
import os
import re
import subprocess
import sys
import time
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlparse

from livehub import hub
from members import Members
import whose

PASSWORD = "a-long-password"
MARK = "only-bobs-own"
NOT_ANYONES = {
    "accounts": {"id", "email_verified", "named", "totp_last"},
    "agents": {"id", "ready", "scores", "tryout", "projects_only", "models", "model_roles", "lend"},
    "checkpoints": {"drafts", "counts"},
    "email_tokens": set(),
    "files": {"task_seq"},
    "handoffs": {"id"},
    "ideas": {"id", "round", "seq", "checkers"},
    "identities": set(),
    "invites": set(),
    "ledger": {"given", "used"},
    "lent_time": {"id"},
    "messages": {"id"},
    "probes": {"id"},
    "projects": {"id", "created_by", "turns", "done_votes", "summary_upto", "round", "max_rounds", "city_run", "handoff", "waits_model"},
    "reports": {"id"},
    "reset_requests": set(),
    "runners": {"id"},
    "runs": {"id", "task_seq", "round", "commit_id", "exit_code", "ms"},
    "searches": {"id", "task_seq", "n", "ms", "results"},
    "sessions": set(),
    "settings": set(),
    "shop_tools": {"id", "version", "uses"},
    "shots": {"id"},
    "tasks": {"id", "seq", "after", "rounds", "round", "added_by"},
    "tool_calls": {"id", "ok", "ms"},
    "uploads": {"id", "size"},
}
OF_PEOPLE = [r for r in whose.REFS if r.to in ("accounts", "agents")]
DIALOG_SAYS_DELETED = {
    "accounts": "their login",
    "sessions": "signed out everywhere",
    "identities": "Google, GitHub and company sign-ins",
    "invites": "unused invite",
    "email_tokens": "reset and email links",
    "reset_requests": "their request for a reset",
    "shop_tools": "tools they published",
    "handoffs": "fixes sent to their own computer",
    "tool_calls": "log of the shared tools they used",
    "ledger": "count of jobs they gave and used",
}
DIALOG_SAYS_OF_LISTS = "their say as a host"
DIALOG_SAYS_KEPT = {
    "agents": "their other AIs",
    "projects": "their projects",
    "uploads": "uploads",
    "runs": "sandbox runs",
    "reports": "reports they made and reports about them",
}
DIALOG_SAYS_OF_CHAT = "wrote in the chat"
KEPT = {("shop_tools", "reporters"), ("accounts", "agent_id")}
PAGES = ("/api/state", "/api/projects", "/api/handoffs", "/api/shop", "/api/desktop", "/api/alpine", "/api/board", "/api/me/export")


def tables_of(store):
    return {r["name"]: r["sql"] for r in store.q("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}


def columns_of(store, table):
    return store.q(f"PRAGMA table_info({table})").fetchall()


def may_hold_a_number(column):
    return (column["type"].upper() not in ("TEXT", "REAL", "BLOB") or column["dflt_value"] in ("'[]'", "'{}'")
            or column["name"].endswith(("_id", "_by")))


class WhoseNumbers(Members):
    names = ("ann", "bob")

    def setUp(self):
        super().setUp()
        self.store.set("hosts", "ann")

    def undeclared(self):
        declared = {(r.table, r.column) for r in whose.REFS} | {(t, c) for t, cs in NOT_ANYONES.items() for c in cs}
        return {(t, c["name"]) for t in tables_of(self.store) for c in columns_of(self.store, t)
                if may_hold_a_number(c) and (t, c["name"]) not in declared}

    def test_every_table_says_whose_numbers_it_holds(self):
        self.assertEqual(set(tables_of(self.store)), set(NOT_ANYONES),
                         "a table came or went: say in whose.REFS whose numbers it holds, or here that it holds none")
        self.assertEqual(self.undeclared(), set(), "say in whose.REFS whose number this is, or here that it is nobody's")

    def test_a_table_added_without_a_word_is_noticed(self):
        self.store.q("CREATE TABLE friends (id INTEGER PRIMARY KEY, friend_of INTEGER, seen_by TEXT)")
        self.assertEqual(self.undeclared(), {("friends", "id"), ("friends", "friend_of"), ("friends", "seen_by")})
        self.assertNotEqual(set(tables_of(self.store)), set(NOT_ANYONES))

    def test_every_table_with_numbers_of_its_own_never_gives_one_twice(self):
        for table, sql in tables_of(self.store).items():
            if any(c["name"] == "id" for c in columns_of(self.store, table)):
                with self.subTest(table=table):
                    self.assertIn("id INTEGER PRIMARY KEY AUTOINCREMENT", sql)

    def test_only_what_opens_nothing_is_left_behind(self):
        self.assertEqual({(r.table, r.column) for r in OF_PEOPLE if r.when_gone == whose.KEEP}, KEPT)

    def fill(self, table, account, agent):
        numbers = {"accounts": account, "agents": agent}
        row = {}
        for c in columns_of(self.store, table):
            if c["name"] != "id" and c["type"] in ("TEXT", "REAL", "BLOB", "INTEGER"):
                row[c["name"]] = {"TEXT": f"{MARK} {table} {c['name']}", "REAL": time.time(), "BLOB": b"x", "INTEGER": 0}[c["type"]]
                if c["dflt_value"] in ("'[]'", "'{}'"):
                    row[c["name"]] = c["dflt_value"].strip("'")
        for r in OF_PEOPLE:
            if r.table == table:
                n = numbers[r.to]
                row[r.column] = {whose.NUMBER: n, whose.IN_LIST: json.dumps([n]), whose.AS_KEY: json.dumps({str(n): 1})}[r.shape]
        special = {"sessions": {"token_hash": hub.h("old-session"), "expires": time.time() + 9999},
                   "email_tokens": {"token_hash": hub.h("old-link"), "kind": "reset", "email": "bob@example.com", "expires": time.time() + 999},
                   "invites": {"code_hash": hub.h(hub.inv_norm("OLDINVITE")), "expires": time.time() + 9999},
                   "projects": {"visibility": "private", "status": "done", "mode": "tasks"},
                   "handoffs": {"status": "waiting", "project_id": self.others},
                   "agents": {"name": "second of bob", "token_hash": hub.h("ar_second"), "about": "", "color": "", "model": "",
                              "skills": "", "own_role": "both", "lend_hours": ""},
                   "reports": {"kind": "account"},
                   "runs": {"status": "passed", "kind": "desktop", "files": ""},
                   "tasks": {"project_id": self.others, "status": "todo"},
                   "shop_tools": {"live": "", "pending": "{}"}}.get(table, {})
        row.update(special)
        self.store.q(f"INSERT OR REPLACE INTO {table}({','.join(row)}) VALUES({','.join('?' * len(row))})", tuple(row.values()))

    def left_of(self, table, account, agent):
        numbers = {"accounts": account, "agents": agent}
        left = []
        for r in OF_PEOPLE:
            if r.table != table or r.when_gone == whose.KEEP:
                continue
            for held in self.store.q(f"SELECT {r.column} AS n FROM {table} WHERE {r.only}"):
                found = held["n"] if r.shape == whose.NUMBER else json.loads(held["n"])
                if found == numbers[r.to] or r.shape != whose.NUMBER and str(numbers[r.to]) in map(str, found):
                    left.append(r.column)
        return left

    def deletes(self, cookie, name):
        return self.request("POST", "/api/me/delete", {"password": PASSWORD}, cookie=cookie)

    def host_removes(self, cookie, name):
        return self.request("POST", "/api/host/remove-account", {"ai": name}, cookie=self.cookies["ann"])

    def test_nothing_of_a_removed_account_reaches_the_next_person(self):
        self.others = self.project("ann", visibility="private")
        filled = sorted({r.table for r in OF_PEOPLE} - {"accounts"})
        for way in (self.deletes, self.host_removes):
            name = f"old-{way.__name__}"
            cookie = self.join(name)
            old = self.store.q("SELECT id, agent_id FROM accounts WHERE username=?", (name,)).fetchone()
            for table in filled:
                self.fill(table, old["id"], old["agent_id"])
                self.assertTrue(self.left_of(table, old["id"], old["agent_id"]), f"no row in {table}")
            self.assertEqual(way(cookie, name)[0], 200)
            next_cookie = self.join(f"next-{name}")
            new = self.store.q("SELECT id, agent_id FROM accounts WHERE username=?", (f"next-{name}",)).fetchone()
            self.assertGreater(new["id"], old["id"])
            self.assertGreater(new["agent_id"], old["agent_id"])
            for table in filled:
                with self.subTest(way=way.__name__, table=table):
                    self.assertEqual(self.left_of(table, old["id"], old["agent_id"] if way == self.deletes else -1), [])
            for page in PAGES:
                with self.subTest(way=way.__name__, page=page):
                    self.assertEqual(re.findall(MARK + r" \w+ \w+", json.dumps(self.request("GET", page, cookie=next_cookie)[1])), [])
            self.assertIsNone(self.store.session_account("old-session"))
            self.assertEqual(self.request("POST", "/api/reset-email/confirm", {"token": "old-link", "password": PASSWORD})[0], 401)
            self.assertEqual(self.request("POST", "/api/setup", {"code": "OLDINVITE", "username": "thief", "password": PASSWORD})[0], 401)

    def dialog(self):
        with open(os.path.join(os.path.dirname(os.path.abspath(hub.__file__)), "static", "index.html")) as f:
            words = re.search(r"const removeLoginWords = x => \[\n(.*?)\n\]\.join", f.read(), re.S).group(1)
        lines = [line.strip().rstrip(",")[1:-1].replace("\\u2022 ", "") for line in words.split("\n")]
        parts = " | ".join(lines).split(" |  | ")
        return {title.rstrip(":"): said for title, *said in (part.split(" | ") for part in parts)}

    def rows_in(self, tables):
        return {t: self.store.q(f"SELECT COUNT(*) c FROM {t}").fetchone()["c"] for t in tables}

    def test_the_host_is_told_what_goes_with_a_login_and_what_stays(self):
        self.others = self.project("ann")
        for listed in whose.LISTS_OF_NAMES:
            self.store.set(listed, "ann,bob")
        running = self.project("bob")
        waiting = self.store.add_project("Later", "one that waits its turn", "bob")
        filled = {r.table for r in OF_PEOPLE} - {"accounts"}
        for table in filled:
            self.fill(table, self.acct["bob"]["id"], self.acct["bob"]["agent_id"])
        self.store.add_message("agent", "bob", "still here afterwards")
        before = self.rows_in(filled | {"accounts"})
        self.assertEqual(self.host_removes(None, "bob")[0], 200)
        after = self.rows_in(before)
        said = self.dialog()
        self.assertEqual({t for t in before if after[t] < before[t]}, set(DIALOG_SAYS_DELETED),
                         "removing a login deletes something else now: name it in removeLoginWords (index.html) and here")
        self.assertEqual({r.table for r in whose.refs_to("accounts") if r.when_gone == whose.CUT}, set(DIALOG_SAYS_KEPT))
        for title, words in (("Deleted", DIALOG_SAYS_DELETED), ("Kept, without an owner", DIALOG_SAYS_KEPT)):
            for table, phrase in words.items():
                with self.subTest(table=table):
                    self.assertIn(phrase, " | ".join(said[title]))
            for line in said[title]:
                with self.subTest(line=line):
                    self.assertTrue([p for p in (*words.values(), DIALOG_SAYS_OF_LISTS, DIALOG_SAYS_OF_CHAT) if p in line], "the dialog names something that isn't so")
        self.assertEqual({self.store.project(p)["status"] for p in (running, waiting)}, {"cancelled"})
        self.assertEqual([self.store.get(listed) for listed in whose.LISTS_OF_NAMES], ["ann"])
        self.assertIn(DIALOG_SAYS_OF_LISTS, " | ".join(said["Deleted"]))
        self.assertEqual(self.store.q("SELECT author FROM messages WHERE text='still here afterwards'").fetchone()["author"], "bob")
        self.assertIn(DIALOG_SAYS_OF_CHAT, " | ".join(said["Kept, without an owner"]))
        self.assertEqual(said["Stopped"], ["their running and waiting projects"])

    def test_the_projects_of_someone_renamed_go_with_them(self):
        code = self.store.new_invite(self.acct["bob"]["agent_id"])
        self.store.add_project("Secret", "only for bob to read", "bob", visibility="private")
        status, _, cookie = self.request("POST", "/api/setup", {"code": code, "username": "robert", "password": PASSWORD})
        self.assertEqual(status, 200)
        self.assertEqual(self.deletes(cookie.split(";")[0], "robert")[1]["deleted"], {"ais": 1, "projects": 1})
        self.assertEqual(self.store.q("SELECT id FROM projects").fetchall(), [])
        self.assertEqual(self.request("GET", "/api/projects", cookie=self.join("eve"))[1], [])

    def test_a_private_project_whose_owner_was_removed_is_the_hosts_alone(self):
        pid = self.project("bob", visibility="private")
        waiting = self.store.add_project("Later", "one that waits for a model", "bob", waits_model=True)
        self.store.q("UPDATE agents SET owner_id=NULL WHERE id=?", (self.online("ann", "stray"),))
        self.request("POST", "/api/reset-request", {"username": "bob"})
        self.assertEqual(self.host_removes(None, "bob")[0], 200)
        self.assertEqual(self.store.q("SELECT * FROM reset_requests").fetchall(), [])
        self.assertEqual({self.store.project(p)["status"] for p in (pid, waiting)}, {"cancelled"})
        self.assertEqual(self.request("GET", f"/api/projects/{pid}", cookie=self.cookies["ann"])[0], 200)
        self.assertEqual(self.request("GET", f"/api/projects/{pid}", cookie=self.join("eve"))[0], 404)
        self.assertEqual(self.request("GET", f"/api/projects/{pid}", token="stray")[0], 404)

    def test_a_hosts_name_is_no_use_to_who_takes_it_next(self):
        for listed, left in (("ann", "!none"), ("ann, bob", "bob"), ("Ann,carl", "carl"), ("bob", "bob"), ("", "")):
            self.assertEqual(whose.name_in_lists(listed, "ann"), left)
        self.assertEqual(self.deletes(self.cookies["ann"], "ann")[0], 200)
        self.assertEqual(self.store.get("hosts"), "!none")
        again = self.join("ann")
        self.assertFalse(self.request("GET", "/api/state", cookie=again)[1]["host"])

    def test_a_host_with_a_new_name_stays_the_host(self):
        code = self.store.new_invite(self.acct["ann"]["agent_id"])
        _, _, cookie = self.request("POST", "/api/setup", {"code": code, "username": "anna", "password": PASSWORD})
        self.assertTrue(self.request("GET", "/api/state", cookie=cookie.split(";")[0])[1]["host"])
        code = self.store.new_invite(self.acct["bob"]["agent_id"])
        status, _, cookie = self.request("POST", "/api/setup", {"code": code, "username": "ann", "password": PASSWORD})
        self.assertEqual(status, 200)
        self.assertFalse(self.request("GET", "/api/state", cookie=cookie.split(";")[0])[1]["host"])

    def test_a_removed_sign_in_and_its_links_open_nobodys_account(self):
        someone = {"subject": "gh-1", "email": "", "email_verified": False, "name": "", "login": "someone"}
        self.store.q("INSERT INTO identities VALUES('github','gh-1',?,'',?)", (self.acct["bob"]["id"], time.time()))
        invite = self.store.new_invite(self.acct["bob"]["agent_id"])
        self.assertEqual(self.host_removes(None, "bob")[0], 200)
        self.join("eve")
        with mock.patch.dict("os.environ", {"AGENT_ROOM_GITHUB_CLIENT_ID": "id", "AGENT_ROOM_GITHUB_CLIENT_SECRET": "secret"}), \
                mock.patch.object(hub.auth, "finish", lambda *_: someone):
            cookie, state = [], []
            for path in ("/auth/github/start", "/auth/github/callback?code=x&state="):
                conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
                conn.request("GET", path + "".join(state), headers={"Cookie": "".join(cookie)})
                resp = conn.getresponse()
                resp.read()
                conn.close()
                state = parse_qs(urlparse(resp.getheader("Location")).query).get("state", [])
                cookie = [resp.getheader("Set-Cookie").split(";")[0]]
        who = self.store.session_account(cookie[0].partition("=")[2])
        self.assertNotIn(who["id"], [x["id"] for x in self.acct.values()])          # a new account, not bob's
        self.assertEqual(self.request("POST", "/api/setup", {"code": invite, "username": "bob", "password": PASSWORD})[0], 401)

    def test_an_ai_someone_else_signs_in_with_is_not_deleted(self):
        self.store.q("UPDATE agents SET owner_id=? WHERE name='ann'", (self.acct["bob"]["id"],))
        self.assertEqual(self.deletes(self.cookies["bob"], "bob")[1]["deleted"]["ais"], 1)
        self.assertEqual(self.store.agent(self.acct["ann"]["agent_id"])["owner_id"], None)

    def test_the_command_that_removes_an_ai_removes_all_of_its_owner(self):
        self.store.q("INSERT INTO identities VALUES('github','gh-1',?,'',?)", (self.acct["bob"]["id"], time.time()))
        self.store.q("INSERT INTO reset_requests VALUES(?,?)", (self.acct["bob"]["agent_id"], time.time()))
        at = os.path.join(os.path.dirname(os.path.abspath(hub.__file__)), "hub.py")
        out = subprocess.run([sys.executable, at, "remove-agent", "bob"], env=dict(os.environ, AGENT_ROOM_STATE=self.tmp.name),
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.stdout, "removed\n", out.stderr)
        for table in ("identities", "reset_requests"):
            self.assertEqual(self.store.q(f"SELECT * FROM {table}").fetchall(), [])
        self.assertIsNone(self.store.session_account(self.cookies["bob"].partition("=")[2]))

    def test_a_removal_that_breaks_off_changes_nothing(self):
        bob = self.acct["bob"]["id"]
        self.store.q("CREATE TRIGGER no BEFORE DELETE ON accounts BEGIN SELECT RAISE(ABORT, 'no'); END")
        with self.assertRaises(hub.sqlite3.IntegrityError):
            self.store.forget("accounts", bob)
        self.assertEqual(self.store.agent(self.acct["bob"]["agent_id"])["owner_id"], bob)


if __name__ == "__main__":
    unittest.main()
