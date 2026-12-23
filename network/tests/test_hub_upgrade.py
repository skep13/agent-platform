import gc
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from livehub import hub
import pdftext

HERE = os.path.dirname(os.path.abspath(__file__))
BEFORE = os.path.join(HERE, "fixtures", "hub-before-lending.sql")
NEW_COLUMNS = {"agents": {"lend_hours", "own_role"}, "tasks": {"helpers"}, "uploads": {"text", "unread"},
               "projects": {"lead_state", "lead_by", "lead_note", "site_key"}}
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

    def test_every_project_gets_a_value_of_its_own_for_its_links_and_keeps_it(self):
        links = []
        for _ in range(2):
            store = hub.Store(self.path)
            keys = [r["site_key"] for r in store.q("SELECT site_key FROM projects")]
            self.assertEqual(len(set(keys)), len(self.before["projects"]))
            for key in keys:
                self.assertRegex(key, r"\A[0-9a-f]{32}\Z")
            room = hub.Room(store)
            links.append([room.site_token(p["id"]) for p in self.before["projects"]])
            store.db.close()
        self.assertEqual(links[0], links[1])


    def test_an_upgrade_cut_short_is_finished_at_the_next_start(self):
        class CutShort(Exception):
            pass

        def cut(_):
            raise CutShort
        with mock.patch.object(hub.reading, "migrate", cut), self.assertRaises(CutShort):
            hub.Store(self.path)
        gc.collect()
        left = sqlite3.connect(self.path)
        self.assertEqual({r[0] for r in left.execute("SELECT site_key FROM projects")}, {""})
        left.close()
        store = hub.Store(self.path)
        self.addCleanup(store.db.close)
        keys = [r["site_key"] for r in store.q("SELECT site_key FROM projects")]
        self.assertEqual(len(set(keys)), len(self.before["projects"]))
        for key in keys:
            self.assertRegex(key, r"\A[0-9a-f]{32}\Z")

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


PIP = """#!/bin/sh
case "$1 $2" in
  "-m pip")
    echo "$@" >> "$ASKED"
    [ -z "$PIP_FAILS" ] || exit 1
    while [ "$1" != --target ]; do shift; done
    mkdir "$2/pypdf"
    echo "$WHAT_IT_BRINGS" > "$2/pypdf/__init__.py" ;;
  *) exec "$PYTHON" "$@" ;;
esac
"""


class Packages(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.network, self.to, self.asked = os.path.dirname(HERE), os.path.join(folder.name, "hub"), os.path.join(folder.name, "asked")
        self.first = os.path.join(folder.name, "bin")
        os.mkdir(self.to)
        os.mkdir(self.first)
        with open(os.path.join(self.first, "python3"), "w") as f:
            f.write(PIP)
        os.chmod(os.path.join(self.first, "python3"), 0o755)

    def install(self, brings="", fails=""):
        env = dict(os.environ, PATH=self.first + os.pathsep + os.environ["PATH"], PYTHON=sys.executable, ASKED=self.asked, WHAT_IT_BRINGS=brings, PIP_FAILS=fails)
        return subprocess.run(["sh", "deploy/packages.sh", self.to], cwd=self.network, env=env, capture_output=True, timeout=60).returncode

    def times_asked(self):
        with open(self.asked) as f:
            return len(f.readlines())

    def test_only_the_pinned_file_is_installed_and_only_once(self):
        self.assertEqual((self.install(), self.install()), (0, 0))
        with open(self.asked) as f:
            asked = f.read()
        self.assertEqual(asked.count("\n"), 1)
        for option in ("--require-hashes", "--only-binary :all:", "--no-deps", "-r requirements.txt"):
            self.assertIn(option, asked)
        self.assertEqual(os.listdir(self.to), ["packages"])
        self.assertEqual(os.stat(os.path.join(self.to, "packages")).st_mode & 0o777, 0o755)
        with open(os.path.join(self.network, "requirements.txt")) as f:
            self.assertRegex(f.read(), r"\Apypdf==7\.4\.2 --hash=sha256:[0-9a-f]{64}\n\Z")

    def test_what_was_there_stays_when_it_fails_and_it_is_tried_again(self):
        self.assertEqual(self.install("old = True"), 0)
        kept = os.path.join(self.to, "packages")
        with open(os.path.join(kept, "requirements.txt"), "w") as f:
            f.write("pypdf==1\n")
        self.assertNotEqual(self.install(fails="yes"), 0)
        self.assertNotEqual(self.install("import something_that_is_not_there"), 0)
        self.assertEqual(os.listdir(self.to), ["packages"])
        with open(os.path.join(kept, "pypdf", "__init__.py")) as f:
            self.assertEqual(f.read(), "old = True\n")
        self.assertEqual(self.install("new = True"), 0)
        with open(os.path.join(kept, "pypdf", "__init__.py")) as f:
            self.assertEqual(f.read(), "new = True\n")
        self.assertEqual(self.times_asked(), 4)

    def test_every_installer_brings_them_where_the_reader_looks_and_goes_on_without(self):
        self.assertEqual(pdftext.EXTRA_PACKAGES, os.path.join(self.network, "packages"))
        for installer in ("install.sh", "test/alpine-hub.sh"):
            with self.subTest(installer), open(os.path.join(self.network, "deploy", installer)) as f:
                lines = f.read()
                self.assertRegex(lines, r"(?m)^sh deploy/files\.sh (\S+)\n(?:.*\n)*sh deploy/packages\.sh \1 \|\| echo .*PDFs are saved without their text")


if __name__ == "__main__":
    unittest.main()
