import base64
import contextlib
import importlib.util
import io
import os
import platform
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
from unittest import mock

from livehub import hub
from members import Members
import pdftext
import reading

READER = textwrap.dedent('''
    import os, socket, time

    class Page:
        def __init__(self, line):
            self.line = line

        def extract_text(self):
            word, _, rest = self.line.partition(" ")
            if word == "SPIN":
                while True:
                    pass
            if word == "EAT":
                return len(b"x" * (2 * 1024 ** 3))
            if word == "SLOW":
                until = time.monotonic() + float(rest)
                while time.monotonic() < until:
                    pass
            if word == "LONG":
                return "y" * int(rest)
            if word == "ODD":
                return "a\\ud800b\\0c"
            if word == "CODEC":
                return b"\\x82\\xa0".decode("shift_jis")
            if word == "REACH":
                got = []
                for name, reach in (("file", lambda: open("/etc/passwd").read()), ("write", lambda: open(ESCAPED, "w")),
                                    ("list", lambda: os.listdir("/")), ("net", lambda: socket.create_connection(("127.0.0.1", int(rest)), 2)),
                                    ("run", lambda: os.system("true") and 1 / 0), ("fork", os.fork),
                                    ("kill", lambda: os.kill(PARENT, 0)), ("env", lambda: os.environ["SECRET"])):
                    try:
                        reach()
                        got.append(name)
                    except Exception:
                        pass
                return "reached: " + ",".join(got)
            return self.line

    PARENT = os.getppid()
    ESCAPED = os.path.join(os.path.dirname(__file__), "escaped")

    class PdfReader:
        def __init__(self, stream, strict=True):
            lines = stream.read().decode().splitlines()[1:]
            if lines and lines[0] == "DAMAGED":
                raise ValueError("no objects")
            self.is_encrypted = bool(lines) and lines[0].startswith("LOCKED")
            self.opens = lines and lines[0] == "LOCKED empty"
            self.pages = [Page(x) for x in lines]

        def decrypt(self, password):
            return int(bool(self.opens))
''')


def pdf(*pages):
    return "\n".join(("%PDF-1.4", *pages)).encode()


NO_FILTER = textwrap.dedent('''
    import ctypes, os, sys, types

    folder, packages, refused, reached = sys.argv[1:]
    sys.path.insert(0, folder)
    import pdftext

    def stopped(*a):
        raise OSError

    os.fork = os.kill = stopped
    if reached:
        setattr(os, reached, lambda *a: 0)
    ctypes.CDLL = lambda *a, **kw: types.SimpleNamespace(prctl=lambda *a: int(refused))
    sys.argv = ["pdftext.py", packages]
    pdftext.main()
''')


class WithReader:
    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        os.mkdir(os.path.join(folder.name, "pypdf"))
        with open(os.path.join(folder.name, "pypdf", "__init__.py"), "w") as f:
            f.write(READER)
        patch = mock.patch.object(pdftext, "EXTRA_PACKAGES", folder.name)
        patch.start()
        self.addCleanup(patch.stop)


@unittest.skipUnless(sys.platform == "linux" and platform.machine() in pdftext.SYSTEMS, "PDFs are only read on Linux")
class Reading(WithReader, unittest.TestCase):
    def refused(self, *pages):
        with self.assertRaises(pdftext.PdfError) as e:
            pdftext.read_pdf(pdf(*pages))
        return e.exception.reason

    def test_the_text_of_each_page(self):
        self.assertEqual(pdftext.read_pdf(pdf("Hello", "World")), ("[page 1]\nHello\n\n[page 2]\nWorld", False))
        self.assertEqual(pdftext.read_pdf(pdf("ODD"))[0], "[page 1]\na?bc")
        self.assertIn("\u3042", pdftext.read_pdf(pdf("CODEC"))[0])

    def test_what_cannot_be_read_says_why(self):
        self.assertEqual(self.refused("DAMAGED"), "broken")
        self.assertEqual(self.refused("LOCKED"), "password")
        self.assertEqual(pdftext.read_pdf(pdf("LOCKED empty"))[1], False)
        self.assertEqual(self.refused("", ""), "empty")
        self.assertEqual(self.refused(*["x"] * (pdftext.MOST_PAGES + 1)), "pages")
        self.assertEqual(self.refused("EAT"), "memory")

    def test_long_text_is_cut(self):
        text, cut = pdftext.read_pdf(pdf(f"LONG {pdftext.MOST_CHARS}", "never reached"))
        self.assertEqual((len(text), cut), (pdftext.MOST_CHARS, True))

    def test_a_page_has_a_time_limit(self):
        self.assertLessEqual(pdftext.PAGE_SECONDS, 5)
        with mock.patch.object(pdftext, "PAGE_SECONDS", 0.5), mock.patch.object(pdftext, "WHOLE_SECONDS", 60):
            began = time.monotonic()
            self.assertEqual(self.refused("Hello", "SPIN"), "page")
            self.assertLess(time.monotonic() - began, 10)

    def test_the_whole_file_has_a_time_limit(self):
        self.assertLessEqual(pdftext.WHOLE_SECONDS, 10)
        with mock.patch.object(pdftext, "PAGE_SECONDS", 60), mock.patch.object(pdftext, "WHOLE_SECONDS", 1):
            began = time.monotonic()
            self.assertEqual(self.refused(*["SLOW 0.2"] * 100), "slow")
            self.assertLess(time.monotonic() - began, 10)

    def test_a_reader_that_never_starts_is_given_up(self):
        with mock.patch.object(pdftext, "START_SECONDS", 0):
            self.assertEqual(self.refused("Hello"), "slow")

    def test_a_reader_that_was_stopped_is_gone(self):
        started, begin = [], subprocess.Popen

        def remember(*args, **kw):
            started.append(begin(*args, **kw))
            return started[-1]
        with mock.patch.object(pdftext, "PAGE_SECONDS", 0.3), mock.patch.object(pdftext.subprocess, "Popen", remember):
            self.refused("SPIN")
        self.assertIsNotNone(started[0].returncode)

    def test_the_reader_can_reach_nothing(self):
        import socket
        with socket.create_server(("127.0.0.1", 0)) as door, mock.patch.dict(os.environ, SECRET="s"):
            text, _ = pdftext.read_pdf(pdf(f"REACH {door.getsockname()[1]}"))
        self.assertEqual(text, "[page 1]\nreached:")
        self.assertFalse(os.path.exists(os.path.join(pdftext.EXTRA_PACKAGES, "pypdf", "escaped")))

    def test_nothing_is_read_where_the_reader_cannot_be_shut_in(self):
        with mock.patch.object(pdftext.platform, "machine", return_value="mips"), mock.patch.object(pdftext.subprocess, "Popen") as run:
            self.assertEqual(self.refused("Hello"), "unsafe")
        run.assert_not_called()

    def test_a_filter_that_does_not_hold_or_is_refused_reads_nothing(self):
        for refused, reached in ((0, "fork"), (0, "kill"), (-1, "")):
            with self.subTest(refused=refused, reached=reached):
                told = subprocess.run([sys.executable, "-I", "-B", "-c", NO_FILTER, os.path.dirname(pdftext.__file__), pdftext.EXTRA_PACKAGES, str(refused), reached],
                                      input=pdf("Hello"), capture_output=True, timeout=60)
                self.assertEqual((told.stdout, told.stderr), (b'{"why": "unsafe"}', b""))


class NoReader(unittest.TestCase):
    def test_a_missing_package_is_named(self):
        with tempfile.TemporaryDirectory() as folder:
            os.mkdir(os.path.join(folder, "pypdf"))
            with open(os.path.join(folder, "pypdf", "__init__.py"), "w") as f:
                f.write("raise ImportError('not here')")
            with mock.patch.object(pdftext, "EXTRA_PACKAGES", folder), self.assertRaisesRegex(pdftext.PdfError, "pypdf|safely"):
                pdftext.read_pdf(pdf("Hello"))
            with mock.patch.object(pdftext, "EXTRA_PACKAGES", folder), contextlib.redirect_stdout(io.StringIO()) as said:
                reading.RoomReading().say_if_pdfs_stay_unread()
            self.assertRegex(said.getvalue(), "PDFs are saved without their text: .*(pypdf|safely)")


REAL = importlib.util.find_spec("pypdf")


@unittest.skipUnless(REAL and sys.platform == "linux" and platform.machine() in pdftext.SYSTEMS, "needs the real pypdf, on Linux")
class RealReader(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.object(pdftext, "EXTRA_PACKAGES", os.path.dirname(os.path.dirname(REAL.origin)))
        patch.start()
        self.addCleanup(patch.stop)

    def written(self, *pages, password=None):
        from pypdf import PdfWriter
        from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
        def names(**entries):
            return DictionaryObject({NameObject("/" + k): v if isinstance(v, DictionaryObject) else NameObject("/" + v) for k, v in entries.items()})
        writer = PdfWriter()
        for drawn in pages:
            page, stream = writer.add_blank_page(595, 842), DecodedStreamObject()
            stream.set_data(drawn)
            page[NameObject("/Contents")] = writer._add_object(stream.flate_encode())
            page[NameObject("/Resources")] = names(Font=names(F1=names(Type="Font", Subtype="Type1", BaseFont="Helvetica")))
        if password:
            writer.encrypt(password, algorithm="RC4-128")
        out = io.BytesIO()
        writer.write(out)
        return out.getvalue()

    def test_a_real_pdf(self):
        words = b"BT /F1 12 Tf 72 700 Td (%s) Tj ET"
        self.assertEqual(pdftext.read_pdf(self.written(words % b"Hello there", words % b"Second page")),
                         ("[page 1]\nHello there\n\n[page 2]\nSecond page", False))
        for data, reason in ((self.written(b""), "empty"), (self.written(words % b"x", password="secret"), "password"), (b"%PDF-1.4\nnothing", "broken")):
            with self.subTest(reason=reason), self.assertRaises(pdftext.PdfError) as e:
                pdftext.read_pdf(data)
            self.assertEqual(e.exception.reason, reason)

    def test_a_small_pdf_made_to_take_long_is_given_up(self):
        slow = self.written(b"BT /F1 12 Tf 72 700 Td " + b"(word) Tj 0 -14 Td " * 300_000 + b"ET")
        self.assertLess(len(slow), 100_000)
        began = time.monotonic()
        with self.assertRaises(pdftext.PdfError) as e:
            pdftext.read_pdf(slow)
        self.assertEqual(e.exception.reason, "page")
        self.assertLess(time.monotonic() - began, 10)

    def test_the_host_is_told_nothing_when_pdfs_can_be_read(self):
        self.assertEqual(pdftext.why_not(), "")


class FairTurns(unittest.TestCase):
    def setUp(self):
        self.turns, self.order, self.threads, self.most = reading.Turns(), [], [], 0
        self.go_on = {}
        self.addCleanup(lambda: [t.join(5) for t in self.threads])

    def asks(self, member, name, readers=2):
        self.go_on[name] = threading.Event()
        self.addCleanup(self.go_on[name].set)

        def read():
            with self.turns.turn(member, lambda: readers):
                self.order.append(name)
                self.go_on[name].wait(5)
        before = self.settled()
        self.threads.append(threading.Thread(target=read, daemon=True))
        self.threads[-1].start()
        self.until(lambda: self.settled() != before)

    def settled(self):
        return len(self.order) + len(self.turns.waiting)

    def until(self, true):
        for _ in range(500):
            if true():
                return
            time.sleep(0.01)
        self.fail("it never happened")

    def ends(self, name, then):
        self.go_on[name].set()
        self.until(lambda: self.order == then)

    def test_one_member_never_holds_two_readers(self):
        for name in ("a1", "a2", "a3"):
            self.asks("ann", name)
        self.assertEqual(self.order, ["a1"])
        self.asks("bob", "b1")
        self.assertEqual(self.order, ["a1", "b1"], "a reader is free for somebody else")
        self.ends("a1", ["a1", "b1", "a2"])
        self.ends("a2", ["a1", "b1", "a2", "a3"])

    def test_who_had_a_turn_goes_behind_the_others(self):
        for member, name in (("ann", "a1"), ("ann", "a2"), ("ann", "a3"), ("bob", "b1"), ("bob", "b2"), ("cat", "c1")):
            self.asks(member, name, readers=1)
        order = ["a1", "b1", "c1", "a2", "b2", "a3"]
        for n in range(1, len(order)):
            self.ends(order[n - 1], order[:n + 1])

    def test_no_more_are_read_at_once_than_there_are_readers(self):
        for member in "abcd":
            self.asks(member, member)
        self.assertEqual(self.order, ["a", "b"])
        self.ends("b", ["a", "b", "c"])

    def test_only_so_many_wait_and_only_so_long(self):
        for n in range(reading.MOST_WAITING + 1):
            self.asks("ann", f"a{n}")
        with self.assertRaises(pdftext.PdfError) as e, self.turns.turn("ann", lambda: 2):
            pass
        self.assertEqual(e.exception.reason, "busy")
        self.asks("bob", "b")
        with mock.patch.object(reading, "WAIT_SECONDS", 0.05), self.assertRaises(pdftext.PdfError) as e, self.turns.turn("cat", lambda: 2):
            pass
        self.assertEqual(e.exception.reason, "busy")
        self.assertNotIn("cat", [w[0] for w in self.turns.waiting])

    def test_a_reading_that_fails_gives_its_turn_back(self):
        with self.assertRaises(ValueError), self.turns.turn("ann", lambda: 1):
            raise ValueError
        with self.turns.turn("ann", lambda: 1):
            self.assertEqual(self.turns.reading, {"ann"})
        self.assertEqual((self.turns.reading, self.turns.last_turn), (set(), {}))


@unittest.skipUnless(sys.platform == "linux" and platform.machine() in pdftext.SYSTEMS, "PDFs are only read on Linux")
class OnTheHub(WithReader, Members):
    def calls(self, name):
        return self.store.q("SELECT * FROM tool_calls WHERE owner_id=? ORDER BY id", (self.acct[name]["id"],)).fetchall()

    def uploaded(self, pid):
        return self.request("GET", f"/api/projects/{pid}", cookie=self.cookies["ann"])[1]["uploads"]

    def read_again(self, pid, uid, name="ann"):
        return self.request("POST", f"/api/projects/{pid}/uploads/{uid}/read", {}, cookie=self.cookies[name])[:2]

    def test_reading_an_upload_counts_also_when_it_is_deleted_or_fails(self):
        self.store.set("tools_per_day", "2")
        pid, ann = self.project("ann"), self.cookies["ann"]
        for page, has_text in (("Hello", True), ("DAMAGED", False)):
            said = self.upload(pid, "a.pdf", pdf(page), ann)[1]
            self.assertEqual(said["has_text"], has_text)
            self.request("POST", f"/api/projects/{pid}/uploads/{said['id']}/delete", {}, cookie=ann)
        with mock.patch.object(pdftext, "read_pdf") as read:
            status, said = self.upload(pid, "a.pdf", pdf("Hello"), ann)
            self.assertEqual((status, said["has_text"], said["unread"]), (200, False, pdftext.WHY["limit"]))
            body = {"name": "a.pdf", "data": base64.b64encode(pdf("Hello")).decode()}
            self.assertEqual(self.request("POST", "/api/tools/read-document", body, cookie=ann)[0], 429)
        read.assert_not_called()
        self.assertEqual(len(self.calls("ann")), 2)
        self.assertTrue(self.upload(self.project("bob"), "b.pdf", pdf("Hello"), self.cookies["bob"])[1]["has_text"])

    def test_a_reading_counts_from_the_moment_it_starts(self):
        self.store.set("tools_per_day", "1")
        pid, seen = self.project("ann"), []

        def look(data):
            seen.extend(self.calls("ann"))
            return "text", False
        with mock.patch.object(pdftext, "read_pdf", look):
            self.upload(pid, "a.pdf", pdf("Hello"), self.cookies["ann"])
        self.assertEqual([(c["ok"], c["error"]) for c in seen], [(0, "it wasn't finished")])

    def test_uploads_sent_together_do_not_pass_the_limit(self):
        self.store.set("tools_per_day", "1")
        pid, reads = self.project("ann"), []

        def slow(data):
            reads.append(1)
            time.sleep(0.3)
            return "text", False
        with mock.patch.object(pdftext, "read_pdf", slow):
            sent = [threading.Thread(target=self.upload, args=(pid, f"{n}.pdf", pdf("Hello"), self.cookies["ann"])) for n in range(4)]
            for t in sent:
                t.start()
            for t in sent:
                t.join()
        self.assertEqual((len(reads), len(self.calls("ann"))), (1, 1))
        self.assertEqual(sum(u["has_text"] for u in self.uploaded(pid)), 1)

    def test_the_number_of_readers_is_a_setting(self):
        self.assertEqual(self.room.readers(), 2)
        for value, readers in (("3", 3), ("0", 1), ("lots", reading.READERS)):
            self.store.set("pdf_readers", value)
            self.assertEqual(self.room.readers(), readers)

    def test_somebody_elses_slow_pdf_holds_nobody_up(self):
        going, finished = threading.Event(), threading.Event()
        read = pdftext.read_pdf

        def one_is_slow(data):
            if b"slow" in data:
                going.set()
                finished.wait(8)
            return read(data)
        mine, theirs = self.project("ann"), self.project("bob")
        with mock.patch.object(pdftext, "read_pdf", one_is_slow):
            slow = threading.Thread(target=self.upload, args=(mine, "s.pdf", pdf("slow"), self.cookies["ann"]))
            slow.start()
            going.wait(5)
            self.assertTrue(self.upload(theirs, "b.pdf", pdf("Hello"), self.cookies["bob"])[1]["has_text"])
            self.assertFalse(finished.is_set())
            finished.set()
            slow.join()

    def test_why_there_is_no_text_is_on_the_files_page_and_it_can_be_read_again(self):
        pid = self.project("ann")
        with mock.patch.object(pdftext, "read_pdf", side_effect=pdftext.PdfError("busy")):
            said = self.upload(pid, "a.pdf", pdf("Hello"), self.cookies["ann"])[1]
        self.assertEqual((said["has_text"], said["unread"]), (False, pdftext.WHY["busy"]))
        shown, = self.uploaded(pid)
        self.assertEqual((shown["has_text"], shown["unread"]), (0, pdftext.WHY["busy"]))
        self.online("bob")
        self.assertEqual(self.read_again(pid, said["id"], "bob")[0], 403)
        self.assertEqual(self.read_again(pid, said["id"]), (200, {"ok": True, "id": said["id"], "has_text": True, "unread": ""}))
        shown, = self.uploaded(pid)
        self.assertEqual((shown["has_text"], shown["unread"]), (1, ""))
        self.assertEqual(self.read_again(pid, said["id"])[0], 409)
        self.assertEqual(self.read_again(pid, 999)[0], 404)
        self.assertEqual(self.read_again(self.project("ann"), said["id"])[0], 404)
        note = self.upload(pid, "a.txt", b"hello", self.cookies["ann"])[1]
        self.assertEqual((note["unread"], self.read_again(pid, note["id"])[0]), ("", 409))

    def test_reading_a_pdf_again_that_has_its_text_costs_nothing(self):
        pid = self.project("ann")
        said = self.upload(pid, "a.pdf", pdf("Hello"), self.cookies["ann"])[1]
        self.assertEqual(self.read_again(pid, said["id"])[0], 409)
        self.assertEqual(len(self.calls("ann")), 1)

    def test_text_that_was_read_meanwhile_is_kept(self):
        pid = self.project("ann")
        with mock.patch.object(pdftext, "read_pdf", side_effect=pdftext.PdfError("busy")):
            uid = self.upload(pid, "a.pdf", pdf("Hello"), self.cookies["ann"])[1]["id"]

        def another_was_first(data):
            self.store.q("UPDATE uploads SET text='the first', unread='' WHERE id=?", (uid,))
            raise pdftext.PdfError("slow")
        with mock.patch.object(pdftext, "read_pdf", another_was_first):
            self.assertEqual(self.read_again(pid, uid), (409, {"error": "that file was removed or read meanwhile"}))
        kept = self.store.q("SELECT text, unread FROM uploads WHERE id=?", (uid,)).fetchone()
        self.assertEqual((kept["text"], kept["unread"]), ("the first", ""))

    def test_only_what_may_work_later_is_answered_with_try_later(self):
        body = {"name": "a.pdf", "data": base64.b64encode(pdf("Hello")).decode()}
        for reason, status in (("busy", 429), ("limit", 429), ("slow", 400), ("broken", 400)):
            with self.subTest(reason=reason), mock.patch.object(pdftext, "read_pdf", side_effect=pdftext.PdfError(reason)):
                self.assertEqual(self.request("POST", "/api/tools/read-document", body, cookie=self.cookies["ann"])[:2], (status, {"error": pdftext.WHY[reason]}))

    def test_a_pdf_that_is_too_big_is_not_read(self):
        body = {"name": "a.pdf", "data": base64.b64encode(pdf("x" * hub.tools.DOC_MAX_BYTES)).decode()}
        with mock.patch.object(pdftext, "read_pdf") as read:
            self.assertEqual(self.request("POST", "/api/tools/read-document", body, cookie=self.cookies["ann"])[0], 400)
        read.assert_not_called()

    def test_what_was_read_more_than_a_day_ago_no_longer_counts(self):
        self.store.set("tools_per_day", "1")
        pid, counted = self.project("ann"), []
        for hours in (25, 23):
            self.store.q("DELETE FROM tool_calls")
            self.store.q("INSERT INTO tool_calls(ts, owner_id, tool, target, ok, ms) VALUES(?,?,?,'old.pdf',1,1)",
                         (time.time() - hours * 3600, self.acct["ann"]["id"], reading.TOOL))
            counted.append(self.upload(pid, "a.pdf", pdf("Hello"), self.cookies["ann"])[1]["has_text"])
        self.assertEqual(counted, [True, False])

    def test_two_files_sent_together_do_not_share_the_last_place(self):
        pid, both, room_left = self.project("ann"), threading.Barrier(2), hub.Handler.no_place_for
        for n in range(hub.UPLOAD_MAX_PER_PROJECT - 1):
            self.store.q("INSERT INTO uploads(project_id, name, mime, size, data, created) VALUES(?, 'x', 'text/plain', 1, x'78', 1)", (pid,))
        asked = threading.local()

        def look(handler, *args):
            refused = room_left(handler, *args)
            if not hasattr(asked, "before"):
                asked.before = True
                both.wait(5)
            else:
                time.sleep(0.3)
            return refused
        said = []
        with mock.patch.object(hub.Handler, "no_place_for", look):
            sent = [threading.Thread(target=lambda n=n: said.append(self.upload(pid, f"{n}.txt", b"x", self.cookies["ann"])[0])) for n in range(2)]
            for t in sent:
                t.start()
            for t in sent:
                t.join()
        self.assertEqual((sorted(said), len(self.uploaded(pid))), ([200, 400], hub.UPLOAD_MAX_PER_PROJECT))

    def test_blocked_words_are_found_when_it_is_read_again(self):
        self.store.set("blocked_words", "forbidden")
        pid = self.project("ann")
        with mock.patch.object(pdftext, "read_pdf", side_effect=pdftext.PdfError("slow")):
            said = self.upload(pid, "a.pdf", pdf("a Forbidden thing"), self.cookies["ann"])[1]
        self.assertEqual(self.read_again(pid, said["id"]), (400, {"error": "that file breaks the terms of use, so it was removed"}))
        self.assertEqual(self.uploaded(pid), [])

    def test_a_project_that_filled_up_or_went_away_while_a_pdf_was_read_gets_no_more(self):
        pid, ann = self.project("ann"), self.cookies["ann"]

        def filled(data):
            for n in range(hub.UPLOAD_MAX_PER_PROJECT):
                self.upload(pid, f"{n}.txt", b"x", ann)
            return "text", False

        def gone(data):
            self.store.delete_project(pid)
            return "text", False
        with mock.patch.object(pdftext, "read_pdf", filled):
            self.assertEqual(self.upload(pid, "a.pdf", pdf("Hello"), ann)[0], 400)
        self.assertEqual(len(self.uploaded(pid)), hub.UPLOAD_MAX_PER_PROJECT)
        self.store.q("DELETE FROM uploads")
        with mock.patch.object(pdftext, "read_pdf", gone):
            self.assertEqual(self.upload(pid, "a.pdf", pdf("Hello"), ann)[0], 404)
        self.assertEqual(self.store.q("SELECT COUNT(*) c FROM uploads").fetchone()["c"], 0)

    def test_an_agent_reads_a_pdf_over_http(self):
        token = self.request("POST", "/api/me/oriel-link", {}, cookie=self.cookies["ann"])[1]["token"]
        body = {"name": "a.pdf", "data": base64.b64encode(pdf("Hello")).decode()}
        status, said, _ = self.request("POST", "/api/tools/read-document", body, token=token)
        self.assertEqual((status, said), (200, {"name": "a.pdf", "text": "[page 1]\nHello", "cut": False}))
        body["data"] = base64.b64encode(pdf("LOCKED")).decode()
        status, said, _ = self.request("POST", "/api/tools/read-document", body, token=token)
        self.assertEqual((status, said["error"]), (400, pdftext.WHY["password"]))
        self.assertEqual([(c["tool"], c["ok"], c["error"]) for c in self.calls("ann")],
                         [("read-document", 1, ""), ("read-document", 0, pdftext.WHY["password"])])

    def test_the_text_of_an_uploaded_pdf_reaches_the_models_that_may_work_on_the_project(self):
        pid = self.project("ann", visibility="private")
        self.assertTrue(self.upload(pid, "plan.pdf", pdf("the secret plan"), self.cookies["ann"])[1]["has_text"])
        self.assertFalse(self.upload(pid, "scan.pdf", pdf(""), self.cookies["ann"])[1]["has_text"])
        bob = self.online("bob")
        self.round()
        self.assertIsNone(self.job(bob))
        ann = self.online("ann")
        self.round()
        self.assertIn("plan.pdf: the text of a PDF ---\n[page 1]\nthe secret plan", self.told(ann))
        self.assertIn("scan.pdf: a PDF, 0 KB; this model can't open it here", self.told(ann))

    def test_a_pdf_with_blocked_words_is_refused(self):
        self.store.set("blocked_words", "forbidden")
        pid = self.project("ann")
        self.assertEqual(self.upload(pid, "a.pdf", pdf("a Forbidden thing"), self.cookies["ann"])[0], 400)


if __name__ == "__main__":
    unittest.main()
