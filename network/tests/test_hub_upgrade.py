import os
import re
import sqlite3
import tempfile
import time
import unittest

from livehub import hub

HERE = os.path.dirname(os.path.abspath(__file__))
BEFORE = os.path.join(HERE, "fixtures", "hub-before-lending.sql")
NEW_COLUMNS = {"agents": {"lend_hours", "own_role"}, "tasks": {"helpers"}, "uploads": {"text", "unread"},
               "projects": {"lead_state", "lead_by", "lead_note"}}
NEW_TABLES = {"lent_time", "checkpoints"}


class Upgrade(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = os.path.join(folder.name, "room.db")
        old = sqlite3.connect(self.path)
        with open(BEFORE) as f:
            old.executescript(f.read())
        old.row_factory = sqlite3.Row
        self.tables = {r["name"] for r in old.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.columns = {t: {r["name"] for r in old.execute(f"PRAGMA table_info({t})")} for t in NEW_COLUMNS}
        self.before = {t: [dict(r) for r in old.execute(f"SELECT * FROM {t} ORDER BY rowid")]
                       for t in ("accounts", "agents", "projects", "tasks", "files", "uploads", "ledger")}
        old.close()

    def test_the_database_is_one_from_before(self):
        self.assertFalse(NEW_TABLES & self.tables)
        for table, new in NEW_COLUMNS.items():
            self.assertFalse(new & self.columns[table])

    def test_everything_in_it_is_kept(self):
        for _ in range(2):
            store = hub.Store(self.path)
            for table, rows in self.before.items():
                now = [dict(r) for r in store.q(f"SELECT * FROM {table} ORDER BY rowid")]
                self.assertEqual([{k: r[k] for k in old} for r, old in zip(now, rows)], rows)
                self.assertEqual(len(now), len(rows))
            store.db.close()

    def test_the_work_in_it_goes_on(self):
        store = hub.Store(self.path)
        room = hub.Room(store)
        ann, bob = (store.agent_by_token("ar_old_" + n)["id"] for n in ("ann", "bob"))
        self.assertEqual([t["status"] for t in store.tasks(1)], ["todo", "review", "done", "todo"])
        for aid in (ann, bob):
            room.last_seen[aid] = time.time()
            a = store.agent(aid)
            self.assertEqual((a["lend_hours"], a["own_role"]), ("", "both"))
        self.assertFalse(store.agent(bob)["lend"])
        room.work_round(store.active_projects())
        self.assertIn(room.jobs[ann]["kind"], ("work", "review"))
        self.assertIn("shot.png", room.jobs[ann]["turn"]["messages"][0]["text"])
        self.assertIn("an old log", room.jobs[ann]["turn"]["messages"][0]["text"])
        self.assertNotIn(bob, room.jobs)
        self.assertEqual(store.project(2)["lead_state"], "")


class Installed(unittest.TestCase):
    def test_every_module_the_hub_needs_is_installed_with_it(self):
        network = os.path.dirname(HERE)
        with open(os.path.join(network, "deploy", "files.sh")) as f:
            installed = set(re.findall(r"[\w-]+\.py", f.read()))
        needed, new = set(), {"hub.py"}
        while new:
            needed |= new
            found = set()
            for name in new:
                with open(os.path.join(network, name)) as f:
                    found |= {m + ".py" for m in re.findall(r"^\s*(?:import|from) (\w+)", f.read(), re.M)}
            new = {n for n in found if os.path.exists(os.path.join(network, n))} - needed
        self.assertLessEqual(needed, installed)
        self.assertIn("lead.py", needed)


if __name__ == "__main__":
    unittest.main()
