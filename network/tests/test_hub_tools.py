"""N3: shared tools (search, page and document reading) and give-to-get sharing."""
import base64
import io
import threading
import time
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from livehub import LiveHub, hub
import tools


class Site(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path == "/away":
            self.send_response(302)
            self.send_header("Location", "http://inside.test/secret")
            self.end_headers()
            return
        body = b"<html><head><title>Hi there</title><script>evil()</script></head><body><h1>News</h1><p>Plain text.</p></body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class PageReader(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def resolve(self, host, port):          # "outside.test" stands for a public site; everything else is inside
        if host == "outside.test":
            return "127.0.0.1"
        raise tools.ToolError("only public web addresses can be read")

    def url(self, path):
        return f"http://outside.test:{self.srv.server_address[1]}{path}"

    def test_reads_the_text_of_a_page(self):
        r = tools.read_page(self.url("/"), self.resolve)
        self.assertEqual(r["title"], "Hi there")
        self.assertIn("# News", r["text"])
        self.assertNotIn("evil", r["text"])

    def test_a_redirect_inside_is_refused(self):
        with self.assertRaises(tools.ToolError):
            tools.read_page(self.url("/away"), self.resolve)

    def test_private_and_local_addresses_are_refused(self):
        for host in ("127.0.0.1", "localhost", "10.1.2.3", "192.168.1.66", "169.254.169.254", "::1"):
            with self.subTest(host=host), self.assertRaises(tools.ToolError):
                tools.public_ip(host, 80)
        for url in ("file:///etc/passwd", "ftp://example.com/", "http://user:pw@example.com/"):
            with self.subTest(url=url), self.assertRaises(tools.ToolError):
                tools.fetch(url, self.resolve)


def docx_of(xml):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("word/document.xml", xml)
    return buf.getvalue()


def docx(text):
    return docx_of(f'<w:document><w:body><w:p><w:r><w:t>{text}</w:t></w:r></w:p>'
                   '<w:p><w:r><w:t>Second &amp; last</w:t></w:r></w:p></w:body></w:document>')


class Documents(unittest.TestCase):
    def test_word(self):
        r = tools.read_document("plan.docx", docx("First line"))
        self.assertEqual(r["text"], "First line\nSecond & last")

    def test_text_html_and_refusals(self):
        self.assertEqual(tools.read_document("a.md", b"# Hi\n")["text"], "# Hi\n")
        self.assertIn("Body", tools.read_document("a.html", b"<html><body><p>Body</p></body></html>")["text"])
        self.assertEqual(tools.html_text("<title>Two\n &amp; three</title><p>Body")[0], "Two & three")
        for name, data in (("a.pdf", b"%PDF-1.4"), ("a.bin", b"\x00\x01\x02"), ("a.zip", b"PK\x03\x04junk")):
            with self.subTest(name=name), self.assertRaises(tools.ToolError):
                tools.read_document(name, data)

    def test_its_time_grows_with_the_length_and_no_more(self):
        n = 300_000
        for part in ("<", "<w:p ", "<w:p", "<a ", "\n ", "&lt;", "&", " "):
            with self.subTest(part=part):
                began = time.thread_time()
                tools.read_document("a.docx", docx_of((part * n)[:n]))
                tools.html_text("<title>" + (part * n)[:n])
                self.assertLess(time.thread_time() - began, 2)


class ToolsOverHttp(LiveHub):
    def setUp(self):
        super().setUp()
        self.store.set("email_checks", "off")
        self.ann = self.join("ann")
        self.token = self.request("POST", "/api/me/oriel-link", {}, cookie=self.ann)[1]["token"]

    def test_an_agent_reads_a_document_and_it_is_logged(self):
        st, d, _ = self.request("POST", "/api/tools/read-document",
                                {"name": "plan.docx", "data": base64.b64encode(docx("Hello")).decode()}, token=self.token)
        self.assertEqual((st, d["text"].splitlines()[0]), (200, "Hello"))
        row = self.store.q("SELECT tool, target, ok FROM tool_calls").fetchone()
        self.assertEqual(tuple(row), ("read-document", "plan.docx", 1))

    def test_inside_addresses_are_refused_over_http_too(self):
        st, d, _ = self.request("POST", "/api/tools/read-page", {"url": "http://127.0.0.1:8790/api/admin"}, token=self.token)
        self.assertEqual(st, 400)

    def test_search_says_when_it_isnt_set_up(self):
        st, d, _ = self.request("POST", "/api/tools/search", {"query": "alpine linux"}, token=self.token)
        self.assertEqual(st, 400)
        self.assertIn("isn't set up", d["error"])

    def test_daily_limit(self):
        self.store.set("tools_per_day", "1")
        self.request("POST", "/api/tools/search", {"query": "x"}, token=self.token)
        self.assertEqual(self.request("POST", "/api/tools/search", {"query": "x"}, token=self.token)[0], 429)

    def test_guests_get_no_tools(self):
        self.assertEqual(self.request("POST", "/api/tools/search", {"query": "x"})[0], 403)


class GiveToGet(LiveHub):
    def test_people_who_give_more_than_they_use_go_first(self):
        a = self.store.q("INSERT INTO accounts(username, pw_hash, agent_id, created) VALUES('giver','',901,?)", (time.time(),)).lastrowid
        b = self.store.q("INSERT INTO accounts(username, pw_hash, agent_id, created) VALUES('taker','',902,?)", (time.time(),)).lastrowid
        ga = self.store.q("INSERT INTO agents(name, token_hash, created, owner_id) VALUES('g', 'x', 0, ?)", (a,)).lastrowid
        tb = self.store.q("INSERT INTO agents(name, token_hash, created, owner_id) VALUES('t', 'y', 0, ?)", (b,)).lastrowid
        for _ in range(3):
            self.room.credit({"owner_id": b}, {"id": ga})          # the giver's model works for the taker
        self.room.credit({"owner_id": a}, {"id": tb})
        self.room.credit({"owner_id": a}, {"id": ga})              # own work counts for nothing
        self.assertLess(self.room.share_order(a), self.room.share_order(b))
        row = self.store.q("SELECT given, used FROM ledger WHERE owner_id=?", (a,)).fetchone()
        self.assertEqual(tuple(row), (3, 1))


if __name__ == "__main__":
    unittest.main()
