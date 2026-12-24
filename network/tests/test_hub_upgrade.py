import gc
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from livehub import hub
import pdftext
import whose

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


class NumbersAfterAnUpgrade(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = os.path.join(folder.name, "room.db")

    def old_hub(self, name, *changes):
        if os.path.exists(self.path):
            os.remove(self.path)
        old = sqlite3.connect(self.path)
        with open(os.path.join(HERE, "fixtures", name)) as f:
            old.executescript(f.read())
        for sql, *given in changes:
            old.execute(sql, given)
        old.commit()
        old.close()

    def upgraded(self):
        store = hub.Store(self.path)
        self.addCleanup(store.db.close)
        return store

    def next_numbers(self, store):
        ai = store.q("INSERT INTO agents(name, token_hash, created) VALUES('eve','x',?)", (time.time(),)).lastrowid
        acct = store.q("INSERT INTO accounts(username, pw_hash, agent_id, created) VALUES('eve','x',?,?)", (ai, time.time())).lastrowid
        return acct, ai

    def test_the_number_of_the_last_one_deleted_before_it_is_not_given_out(self):
        for name in ("hub-on-main.sql", "hub-before-lending.sql"):
            with self.subTest(name):
                self.old_hub(name, ("INSERT INTO identities VALUES('github','gh-7',7,'',5000)",),
                             ("INSERT INTO invites VALUES('x',9,?)", time.time() + 9999),
                             ("INSERT INTO reports(ts,kind,target_id,reason) VALUES(5000,'account',8,'x')",) if "before" in name else ("SELECT 1",))
                store = self.upgraded()
                self.assertEqual(self.next_numbers(store), (9 if "before" in name else 8, 10))
                self.assertEqual(store.q("SELECT * FROM identities").fetchall() + store.q("SELECT * FROM invites").fetchall(), [])

    def test_the_numbers_go_on_from_the_highest_that_is_there(self):
        self.old_hub("hub-on-main.sql")
        store = self.upgraded()
        self.assertEqual(self.next_numbers(store), (3, 3))
        store.remove_account(3)
        store.remove_agent(3)
        store.db.close()
        store = self.upgraded()
        self.assertEqual(self.next_numbers(store), (4, 4))

    def test_numbers_kept_in_lists_and_old_settings_count_too(self):
        self.old_hub("hub-before-lending.sql", ("UPDATE tasks SET declined='[1, 12, null]' WHERE id=1",),
                     ("INSERT INTO settings VALUES('last_deleted_project','30')",))
        store = self.upgraded()
        self.assertEqual(self.next_numbers(store), (3, 13))
        self.assertEqual(store.add_project("New", "a brief that is long enough", "ann"), 31)

    def test_what_is_older_than_the_account_it_names_was_someone_elses(self):
        week = 7 * 86400
        self.old_hub("hub-before-lending.sql", ("UPDATE accounts SET created=? WHERE id=2", time.time() - 600),
                     ("INSERT INTO identities VALUES('github','older',2,'',1000)",),
                     ("INSERT INTO identities VALUES('github','own',2,'',?)", time.time()),
                     ("INSERT INTO sessions VALUES('older',2,?)", time.time() + 30 * 86400 - week),
                     ("INSERT INTO sessions VALUES('own',2,?)", time.time() + 30 * 86400),
                     ("INSERT INTO email_tokens VALUES('older',2,'reset','',?)", time.time() + 1800),
                     ("INSERT INTO email_tokens VALUES('own',2,'verify','',?)", time.time() + 2 * 86400),
                     ("UPDATE projects SET created=1000 WHERE id=2",))
        store = self.upgraded()
        self.assertEqual([r[0] for r in store.q("SELECT subject FROM identities")], ["own"])
        self.assertEqual([r[0] for r in store.q("SELECT token_hash FROM sessions")], ["own"])
        self.assertEqual([r[0] for r in store.q("SELECT token_hash FROM email_tokens")], ["own"])
        self.assertEqual([r[0] for r in store.q("SELECT owner_id FROM projects ORDER BY id")], [1, None])

    def test_a_project_from_before_the_member_of_that_name_is_not_theirs(self):
        self.old_hub("hub-on-main.sql", *(("INSERT INTO projects(title,brief,created_by,created) VALUES(?,'x','bob',?)", title, made)
                                          for title, made in (("before", 1500.0), ("after", 2500.0))))
        self.assertEqual([r[0] for r in self.upgraded().q("SELECT owner_id FROM projects ORDER BY id")], [None, 2])

    def test_one_that_breaks_off_leaves_all_as_it_was_and_is_done_next_time(self):
        self.old_hub("hub-before-lending.sql")
        rebuild, done = whose.number_for_good, []

        def breaks_off(db, table, sql):
            done.append(table)
            if len(done) == 5:
                raise MemoryError
            rebuild(db, table, sql)
        with mock.patch.object(whose, "number_for_good", breaks_off), self.assertRaises(MemoryError):
            hub.Store(self.path)
        gc.collect()
        left = sqlite3.connect(self.path)
        self.assertEqual(left.execute("SELECT COUNT(*) FROM sqlite_master WHERE sql LIKE '%AUTOINCREMENT%' AND name IN ('accounts','agents','uploads')").fetchone()[0], 0)
        self.assertEqual(left.execute("SELECT COUNT(*) FROM uploads").fetchone()[0], 2)
        left.close()
        store = self.upgraded()
        self.assertEqual(self.next_numbers(store), (3, 3))
        self.assertEqual(store.q("SELECT COUNT(*) c FROM uploads").fetchone()["c"], 2)

    def test_the_indexes_are_there_afterwards(self):
        self.old_hub("hub-before-lending.sql")
        names = "SELECT name FROM sqlite_master WHERE type='index' ORDER BY name"
        fresh = hub.Store(":memory:")
        self.assertEqual([r[0] for r in self.upgraded().q(names)], [r[0] for r in fresh.q(names)])

    def free(self, space):
        return mock.patch.object(whose.shutil, "disk_usage", lambda _: mock.Mock(free=space))

    def held(self):
        db = sqlite3.connect(self.path)
        dump = list(db.iterdump())
        needed = whose.room_to_upgrade(db)[1]
        db.close()
        return dump, needed

    def test_without_the_space_it_needs_it_says_so_and_changes_nothing(self):
        self.old_hub("hub-before-lending.sql")
        before, needed = self.held()
        with self.free(needed - 1), mock.patch.object(hub, "STATE", os.path.dirname(self.path)), self.assertRaises(SystemExit) as stopped:
            hub.open_store()
        gc.collect()
        self.assertIn("Not enough free space to upgrade the database", str(stopped.exception))
        self.assertIn(self.path, str(stopped.exception))
        self.assertEqual(self.held()[0], before)
        with self.free(needed):
            self.assertEqual(self.next_numbers(self.upgraded()), (3, 3))

    def test_a_disk_that_tells_nothing_about_its_space_does_not_stop_the_upgrade(self):
        silent = lambda _: mock.Mock(total=0, free=0)
        for told in (silent, mock.Mock(side_effect=PermissionError("not allowed")), mock.Mock(side_effect=OSError("not supported"))):
            with self.subTest(told=told):
                self.old_hub("hub-before-lending.sql")
                with mock.patch.object(whose.shutil, "disk_usage", told):
                    self.assertEqual(self.next_numbers(self.upgraded()), (3, 3))
                gc.collect()

    def test_the_space_is_looked_for_where_a_linked_database_really_is(self):
        self.old_hub("hub-before-lending.sql")
        elsewhere = tempfile.TemporaryDirectory()
        self.addCleanup(elsewhere.cleanup)
        real = os.path.join(os.path.realpath(elsewhere.name), "room.db")
        shutil.move(self.path, real)
        os.symlink(real, self.path)
        with mock.patch.object(whose.shutil, "disk_usage", return_value=mock.Mock(free=0)) as asked, self.assertRaises(whose.NoRoomToUpgrade):
            hub.Store(self.path)
        gc.collect()
        asked.assert_called_once_with(os.path.dirname(real))

    def test_a_database_that_needs_no_copy_opens_on_a_full_disk(self):
        with self.free(0):
            hub.Store(self.path).db.close()
            hub.Store(self.path).db.close()

    def test_the_space_it_asks_for_is_enough_when_what_is_freed_is_overwritten(self):
        self.old_hub("hub-before-lending.sql", ("INSERT INTO shots(run_id, data, ts) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n "
                                                "WHERE i<400) SELECT 1, randomblob(60000), 1 FROM n",))
        size, needed = os.path.getsize(self.path), self.held()[1]
        migrate = whose.migrate

        def overwriting(db):
            db.execute("PRAGMA secure_delete=ON")
            migrate(db)
        with mock.patch.object(whose, "migrate", overwriting):
            self.upgraded()
        folder = os.path.dirname(self.path)
        used = sum(os.path.getsize(os.path.join(folder, f)) for f in os.listdir(folder))
        self.assertGreater(used - size, 2 * size)
        self.assertLessEqual(used - size, needed)


STAND_IN = """#!/bin/sh
echo "${0##*/} $*" >> "$ASKED"
if [ "${0##*/}" = runuser ]; then echo "$HUB_SAYS" >&"$HUB_SAYS_ON"; exit "$HUB_EXIT"; fi
"""


@unittest.skipUnless(shutil.which("bash"), "the installer is for bash")
class Installer(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.asked, self.only = os.path.join(folder.name, "asked"), os.path.join(folder.name, "bin")
        os.mkdir(self.only)
        for name in ("apt-get", "curl", "id", "install", "python3", "runuser", "sh", "sleep", "systemctl", "useradd"):
            with open(os.path.join(self.only, name), "w") as f:
                f.write(STAND_IN)
            os.chmod(os.path.join(self.only, name), 0o755)
        for name in ("cat", "dirname"):
            os.symlink(shutil.which(name), os.path.join(self.only, name))

    def install(self, says, code, on=2):
        env = {"PATH": self.only, "ASKED": self.asked, "HUB_SAYS": says, "HUB_SAYS_ON": str(on), "HUB_EXIT": str(code)}
        done = subprocess.run([shutil.which("bash"), os.path.join(os.path.dirname(HERE), "deploy", "install.sh")],
                              env=env, capture_output=True, text=True, timeout=60)
        with open(self.asked) as f:
            steps = [line.strip() for line in f if line.startswith(("runuser", "systemctl"))]
        return done, ["upgrade" if s.startswith("runuser") else s[len("systemctl "):] for s in steps]

    def test_the_hub_is_stopped_while_its_database_is_upgraded(self):
        done, steps = self.install("already initialised (use rotate-keys to get new keys)", 1)
        self.assertEqual(steps, ["daemon-reload", "stop agent-room", "upgrade", "enable --now agent-room agent-room-backup.timer"])
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("room keys unchanged", done.stdout)

    def test_the_hub_is_started_and_the_reason_shown_when_the_upgrade_fails(self):
        done, steps = self.install("Not enough free space to upgrade the database.", 1)
        self.assertEqual(steps, ["daemon-reload", "stop agent-room", "upgrade", "start agent-room"])
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("Not enough free space", done.stderr)
        self.assertNotIn("already initialised", done.stdout)

    def test_a_new_hub_shows_its_keys(self):
        done, _ = self.install("admin key: abc", 0, on=1)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("admin key: abc", done.stdout)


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
