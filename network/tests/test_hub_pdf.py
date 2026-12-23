import base64
import os
import platform
import sys
import tempfile
import textwrap
import time
import unittest
from unittest import mock

from livehub import hub
from members import Members
import pdftext
import tools

READER = textwrap.dedent('''
    import os, socket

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
        self.assertEqual(tools.read_document("a.pdf", pdf("Hello")), {"name": "a.pdf", "text": "[page 1]\nHello", "cut": False})
        self.assertEqual(pdftext.read_pdf(pdf("ODD"))[0], "[page 1]\na?bc")
        self.assertIn("\u3042", pdftext.read_pdf(pdf("CODEC"))[0])

    def test_what_cannot_be_read_says_why(self):
        self.assertEqual(self.refused("DAMAGED"), "broken")
        self.assertEqual(self.refused("LOCKED"), "password")
        self.assertEqual(pdftext.read_pdf(pdf("LOCKED empty"))[1], False)
        self.assertEqual(self.refused("", ""), "empty")
        self.assertEqual(self.refused(*["x"] * (pdftext.MOST_PAGES + 1)), "pages")
        self.assertEqual(self.refused("EAT"), "memory")
        with self.assertRaisesRegex(tools.ToolError, "locked with a password"):
            tools.read_document("a.pdf", pdf("LOCKED"))

    def test_long_text_is_cut(self):
        text, cut = pdftext.read_pdf(pdf(f"LONG {pdftext.MOST_CHARS}", "never reached"))
        self.assertEqual((len(text), cut), (pdftext.MOST_CHARS, True))

    def test_time_runs_out(self):
        with mock.patch.object(pdftext, "MOST_SECONDS", 2):
            began = time.monotonic()
            self.assertEqual(self.refused("SPIN"), "slow")
            self.assertLess(time.monotonic() - began, 10)

    def test_the_reader_can_reach_nothing(self):
        import socket
        with socket.create_server(("127.0.0.1", 0)) as door, mock.patch.dict(os.environ, SECRET="s"):
            text, _ = pdftext.read_pdf(pdf(f"REACH {door.getsockname()[1]}"))
        self.assertEqual(text, "[page 1]\nreached:")
        self.assertFalse(os.path.exists(os.path.join(pdftext.EXTRA_PACKAGES, "pypdf", "escaped")))

    def test_only_one_is_read_at_a_time(self):
        with mock.patch.object(pdftext, "MOST_SECONDS", 1), pdftext.ONE_AT_A_TIME:
            self.assertEqual(self.refused("Hello"), "busy")
        self.assertEqual(pdftext.read_pdf(pdf("Hello"))[0], "[page 1]\nHello")

    def test_nothing_is_read_where_the_reader_cannot_be_shut_in(self):
        with mock.patch.object(pdftext.platform, "machine", return_value="mips"), mock.patch.object(pdftext.subprocess, "run") as run:
            self.assertEqual(self.refused("Hello"), "unsafe")
        run.assert_not_called()


class NoReader(unittest.TestCase):
    def test_a_missing_package_is_named(self):
        with tempfile.TemporaryDirectory() as folder:
            os.mkdir(os.path.join(folder, "pypdf"))
            with open(os.path.join(folder, "pypdf", "__init__.py"), "w") as f:
                f.write("raise ImportError('not here')")
            with mock.patch.object(pdftext, "EXTRA_PACKAGES", folder), self.assertRaisesRegex(tools.ToolError, "pypdf|safely"):
                tools.read_document("a.pdf", pdf("Hello"))


@unittest.skipUnless(sys.platform == "linux" and platform.machine() in pdftext.SYSTEMS, "PDFs are only read on Linux")
class OnTheHub(WithReader, Members):
    def test_an_agent_reads_a_pdf_over_http(self):
        token = self.request("POST", "/api/me/oriel-link", {}, cookie=self.cookies["ann"])[1]["token"]
        body = {"name": "a.pdf", "data": base64.b64encode(pdf("Hello")).decode()}
        status, said, _ = self.request("POST", "/api/tools/read-document", body, token=token)
        self.assertEqual((status, said["text"]), (200, "[page 1]\nHello"))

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
