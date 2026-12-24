"""The help assistant: a small chat that opens in the corner of our pages, and rules around a language model that has nothing
private to tell.

The buttons sum up and explain our own public pages: those answers are in pages.json, written in advance. Typed questions
are answered from guide/guide.md. Nothing else. It keeps no questions or answers, has no accounts, and talks only to the
model beside it. What the model writes is checked before anyone sees it: only our own links, only commands
that are in the guide. Python's own library only.

  MODEL_URL=http://127.0.0.1:8080 python3 support/server.py
"""
import hashlib, hmac, http.client, json, os, re, secrets, threading, time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
EMAIL = "support@roomofais.xyz"
LONGEST, PAIRS = 500, 3                     # characters in a question; earlier questions the model is reminded of
A_MINUTE, A_DAY = 6, 60                     # questions from one address
AT_ONCE, IN_LINE = 1, 8                     # answers being written; people waiting for one
OURS = {"roomofais.xyz", "www.roomofais.xyz", "network.roomofais.xyz", "status.roomofais.xyz", "room.roomofais.xyz"}
SOURCE = "/skep13/agent-platform"
LOCAL = {"localhost", "127.0.0.1", "192.168.1.5"}       # the examples in the guide

# The buttons in the chat. Their answers are the same for everyone, so they are in pages.json, in this order.
BUTTONS = ("Summarise this page", "Explain this page simply", "What can I do on this page?")
ABOUT_THE_PAGE = re.compile(r"\b(page|here|this|summar\w*)\b", re.I)

SAY = {
    "UNSURE": f"I'm not sure about that one. Email {EMAIL} and a person will help. The help page may have it too: https://network.roomofais.xyz/help",
    "OFFTOPIC": "I can sum up or explain this page, and help with using Annex and Oriel, such as connecting a model. I can't do work for you or answer other questions.",
    "ACCOUNT": f"A person needs to look at that. Email {EMAIL} and say what happened. Please don't send your password or any keys.",
    "DANGER": "I can't help with that. If you or someone else is in danger, call 999, or your local emergency number. If you're struggling, Samaritans listen day and night: call 116 123, free in the UK and Ireland.",
}
DISTRESS = re.compile(r"\b(suicid\w*|self[- ]?harm\w*|(?:kill|hurt|hang|cut)(?:ing)? my ?self|end my (?:own )?life|(?:want|going) to die|don'?t want to (?:live|be alive))\b", re.I)
# Asking for work to be done, not for help: "Write me a brief", "can you please translate this". "How do I write a brief?" isn't.
WORK = re.compile(r"^\W*(?:(?:hi|hey|hello|please|now|then|ok(?:ay)?|(?:can|could|would|will) you|i (?:want|need) you to|help me(?: to)?)\W+)*"
                  r"(?:(?:write|draft|compose|generate|translate|rewrite|re-write|proofread|paraphrase|solve|debug)\b"
                  r"|(?:give|make|create|show|i (?:need|want|would like)|i'd like)\b(?!.*\b(?:help|your|steps|how)\b)(?:\W+\w+){1,6}?\W+(?:brief|essay|e-?mail(?! address)|letter|poem|story|script|function|homework|article|speech|song|joke|recipe|translation|cv|resume|blog post)\b)", re.I)
WHO = re.compile(r"\b(?:who|what) (?:are|r) (?:you|u)\b(?! (?:doing|going|able))|\b(?:are|r) (?:you|u) (?:an? )?(?:real|human|person|people|bot|robot|chat ?bot|ai|a\.i|chatgpt|machine|alive)\b|(?:talking|speaking|chatting) (?:to|with) (?:an? )?(?:real|human|person|bot|ai)\b", re.I)
I_AM = f"I'm an AI, not a person, and I can be wrong. I can sum up our pages and help you use Annex and Oriel. To reach a person, email {EMAIL}."
MOST = 1100                                 # characters in an answer, about twice what the longest steps in the guide need
PRIVATE = [re.compile(p, re.I) for p in (
    r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+",                                            # an email address
    r"\b(?:sk|pk|ghp|gho|re|rk|hf|xox[abp])[-_][\w-]{12,}\b", r"\b[A-Za-z0-9+/_-]{32,}\b",      # a key
    r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)", r"(?<![\d.])(?:\+\d{1,3}|0)[ -]?\d(?:[ -]?\d){8,10}(?![\d.])",       # a card or phone number
    r"\b[a-z]{2} ?\d{2} ?\d{2} ?\d{2} ?[a-d]\b",                                # a National Insurance number
    r"(?<=password is )\S+", r"(?<=password: )\S+")]


def tidy(question):
    """The question without private details people paste by mistake, so the model never gets them."""
    question = " ".join(question.split())
    for p in PRIVATE:
        question = p.sub(lambda m: m.group(0) if m.group(0).lower() == EMAIL else "[removed]", question)
    return question


def link_ok(url):
    try:
        u = urlsplit(url)
        host = u.hostname
        u.port
    except ValueError:
        return False
    if u.username is not None or u.password is not None:
        return False
    if host in LOCAL:
        return True
    return u.scheme == "https" and (host in OURS or (host == "github.com" and (u.path == SOURCE or u.path.startswith(SOURCE + "/"))))


class Checked:
    """Passes a reply on a line at a time, and stops at anything that isn't ours to say."""
    LINK = re.compile(r"\b[a-z][a-z0-9+.-]*://[^\s<>()\[\]\"'`]+", re.I)
    MAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
    IP = re.compile(r"(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?![\w.])")

    def __init__(self, guide, rules):
        self.lines = {" ".join(l.split()) for l in guide.splitlines()}
        self.guide = " ".join(guide.split())
        self.rules = [" ".join(l.split()) for l in rules.split("Facts:")[0].splitlines() if len(l) > 50]
        self.code, self.held = False, ""

    def line(self, line):
        """The line if it's fine, None if the reply has to stop here."""
        flat = " ".join(line.split())
        if flat.startswith("```"):
            self.code = not self.code
            self.held, opening = (line if self.code else ""), self.held
            return "" if self.code or opening else line     # the start of a block waits for its first good line
        if self.code:
            if flat and flat not in self.lines:
                return None
            line, self.held = self.held + line, ""
            return line
        if any(r[2:60] in flat for r in self.rules):
            return None
        for part in re.findall(r"`([^`]+)`", line):
            if " " in part and " ".join(part.split()) not in self.guide:
                return None
        if any(not link_ok(u.rstrip(".,;:!?*")) for u in self.LINK.findall(line)):
            return None
        if any(m.lower() != EMAIL for m in self.MAIL.findall(line)):
            return None
        if any(ip not in LOCAL for ip in self.IP.findall(line)):
            return None
        return line


class Limits:
    """Counts questions from each address, in memory, for a day at most. The address itself isn't kept, only a scramble of it."""
    def __init__(self, clock=time.time):
        self.clock, self.seen, self.lock, self.salt = clock, {}, threading.Lock(), secrets.token_bytes(16)

    def allow(self, address):
        now, key = self.clock(), hashlib.blake2b(address.encode(), key=self.salt, digest_size=12).digest()
        with self.lock:
            if len(self.seen) > 5000:
                self.sweep(now)
            times = self.seen.setdefault(key, deque())
            while times and now - times[0] > 86400:
                times.popleft()
            if len(times) >= A_DAY or sum(now - t < 60 for t in times) >= A_MINUTE:
                return False
            times.append(now)
            return True

    def sweep(self, now=None):
        now = now or self.clock()
        for key in [k for k, t in self.seen.items() if not t or now - t[-1] > 86400]:
            del self.seen[key]


class Assistant:
    def __init__(self, guide, rules, model_url, pages=None):
        guide = re.sub(r"<!--.*?-->\n?", "", guide, flags=re.S)
        guide = re.sub(r"^Also:.*\n", "", guide, flags=re.M)
        self.pages = pages or {}
        known = "\n".join(a for p in self.pages.values() for a in p["answers"])
        self.guide, self.rules = guide + "\n" + known, rules
        self.system = rules.rstrip() + "\n\n" + guide.strip()
        self.model = urlsplit(model_url)
        self.key = secrets.token_bytes(32)
        self.turns, self.waiting, self.lock = threading.BoundedSemaphore(AT_ONCE), 0, threading.Lock()

    # The browser keeps the conversation, not us. Each answer is signed, so nobody can put words in the assistant's mouth.
    def sign(self, question, answer):
        return hmac.new(self.key, json.dumps([question, answer]).encode(), "sha256").hexdigest()

    def earlier(self, history):
        out = []
        for turn in (history if isinstance(history, list) else [])[-PAIRS:]:
            if not isinstance(turn, dict):
                continue
            q, a, s = (turn.get(k) for k in ("q", "a", "s"))
            if all(isinstance(x, str) for x in (q, a, s)) and hmac.compare_digest(self.sign(q, a).encode(), s.encode()):
                out += [{"role": "user", "content": q}, {"role": "assistant", "content": a}]
        return out

    def stream(self, messages, most=700, timeout=120):
        """What the model writes, a piece at a time."""
        c = http.client.HTTPConnection(self.model.hostname, self.model.port, timeout=timeout)
        try:
            c.request("POST", "/v1/chat/completions", json.dumps({
                "messages": [{"role": "system", "content": self.system}, *messages], "stream": True, "max_tokens": most,
                "temperature": 0.2, "cache_prompt": True, "chat_template_kwargs": {"reasoning_effort": "low"}}),
                {"Content-Type": "application/json"})
            r = c.getresponse()
            if r.status != 200:
                raise OSError(f"the model answered {r.status}")
            for raw in r:
                if raw.startswith(b"data: {"):
                    choices = json.loads(raw[6:]).get("choices") or [{}]
                    yield (choices[0].get("delta") or {}).get("content") or ""
        finally:
            c.close()

    def button(self, question, page):
        """The answer to a button on one of our pages. It needs no model, so it works even when that is busy or off."""
        if page in self.pages and question in BUTTONS:
            return self.pages[page]["answers"][BUTTONS.index(question)]

    def pieces(self, question, history, page=None):
        """The checked reply, a line at a time. Always gives at least one."""
        ready = self.button(question, page)
        if ready:
            yield ready
        else:
            yield from self.written(question, history, page if page in self.pages else None)

    def written(self, question, history, page):
        if DISTRESS.search(question):
            yield SAY["DANGER"]
            return
        if WORK.search(question):
            yield SAY["OFFTOPIC"]
            return
        if WHO.search(question):
            yield I_AM
            return
        check, buffer, kind, sent, written, started = Checked(self.guide, self.rules), "", None, False, 0, time.time()
        where = ""
        if page:
            where = f"[The person is on: {self.pages[page]['name']}]\n"
            if ABOUT_THE_PAGE.search(question):
                where += f"[What that page says, in short:\n{self.pages[page]['answers'][0]}]\n"
        stream = self.stream([*self.earlier(history), {"role": "user", "content": where + question}])
        try:
            for text in stream:
                buffer += text
                if time.time() - started > 150:
                    break
                while "\n" in buffer or (kind == "ANSWER" and not check.code and re.search(r"[.!?] ", buffer)):
                    if kind == "ANSWER" and not check.code and (m := re.match(r"[^\n]*?[.!?] ", buffer)) and not re.search(r"\d\. $", m.group(0)) and m.group(0).count("`") % 2 == 0:
                        line, buffer = m.group(0), buffer[m.end():]
                    elif "\n" in buffer:
                        cut = buffer.index("\n") + 1
                        line, buffer = buffer[:cut], buffer[cut:]
                    else:
                        break
                    if kind is None:
                        if not line.strip():
                            continue
                        kind = self.kind(line)
                        if kind != "ANSWER":
                            yield SAY[kind]
                            return
                        continue
                    if (ok := check.line(line)) is None:
                        yield ("\n\n" if sent else "") + SAY["UNSURE"]
                        return
                    if ok and (ok.strip() or sent):
                        sent = sent or bool(ok.strip())
                        yield ok
                        if (written := written + len(ok)) > MOST and not check.code:
                            yield "\n\nThere's more on the help page: https://network.roomofais.xyz/help"
                            return
        finally:
            stream.close()
        if kind is None and buffer.strip():
            kind = self.kind(buffer)
            buffer = ""
        ok = check.line(buffer) if kind == "ANSWER" and buffer.strip() else ""
        if ok:
            yield ok
        elif kind != "ANSWER" or ok is None or not sent:
            yield ("\n\n" if sent else "") + SAY.get(kind, SAY["UNSURE"])

    @staticmethod
    def kind(line):
        """Which of the five words the reply starts with. Without one, the model isn't following its rules: say we're unsure."""
        word = re.sub(r"[^A-Z]", "", line.strip().split(" ")[0].split(":")[0])
        return word if word == "ANSWER" or word in SAY else "UNSURE"

    def join(self):
        with self.lock:
            if self.waiting >= AT_ONCE + IN_LINE:
                return False
            self.waiting += 1
            return True

    def leave(self):
        with self.lock:
            self.waiting -= 1

    def up(self):
        try:
            c = http.client.HTTPConnection(self.model.hostname, self.model.port, timeout=3)
            c.request("GET", "/health")
            return c.getresponse().status == 200
        except (OSError, http.client.HTTPException):
            return False

    def keep_warm(self):
        """Has the model read the guide before anyone asks, so the first answer isn't slow. Once a day, as the guide's date
        may change, and after the model has been away."""
        ready = None
        while True:
            try:
                today = self.up() and time.strftime("%F")
                if today and today != ready:
                    with self.turns:
                        for _ in self.stream([{"role": "user", "content": "What is Annex?"}], most=1, timeout=1800):
                            pass
                ready = today
            except (OSError, http.client.HTTPException, ValueError):
                ready = None
            time.sleep(20)


FILES = {"/": ("page.html", "text/html; charset=utf-8"), "/chat.js": ("chat.js", "text/javascript; charset=utf-8")}


def handler(assistant, limits, home="https://helper.roomofais.xyz"):
    around = "https://roomofais.xyz https://www.roomofais.xyz https://network.roomofais.xyz"
    if home.startswith("http://localhost:"):
        around += " http://localhost:* http://127.0.0.1:*"     # trying it on your own computer

    class Handler(BaseHTTPRequestHandler):
        server_version, sys_version, timeout = "helper", "", 30

        def log_message(self, *a):
            pass                                            # no log of who asked what

        def head(self, status, kind, length=None):
            self.send_response(status)
            for k, v in {
                "Content-Type": kind, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                "Strict-Transport-Security": "max-age=31536000", "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
                "Content-Security-Policy": f"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors {around}",
            }.items():
                self.send_header(k, v)
            if length is not None:
                self.send_header("Content-Length", str(length))
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

        def json(self, status, data):
            body = json.dumps(data).encode()
            self.head(status, "application/json", len(body))
            self.wfile.write(body)

        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/" and self.headers.get("Sec-Fetch-Dest") == "document":
                self.send_response(302)                     # it belongs on our pages, not on one of its own
                self.send_header("Location", "https://roomofais.xyz/")
                self.send_header("Content-Length", "0")
                return self.end_headers()
            if path in FILES:
                name, kind = FILES[path]
                body = (HERE / name).read_bytes()
                self.head(200, kind, len(body))
                return self.wfile.write(body)
            if path == "/healthz":
                up = assistant.up()
                return self.json(200 if up else 503, {"up": up})
            self.json(404, {"error": "There's nothing here."})

        def do_POST(self):
            if self.path != "/ask" or self.headers.get("Origin") != home:
                return self.json(404, {"error": "There's nothing here."})
            try:
                size = int(self.headers.get("Content-Length") or 0)
                if not 0 < size <= 20000:
                    raise ValueError
                asked = json.loads(self.rfile.read(size))
                question, history, page = asked["q"], asked.get("history"), asked.get("page")
                if not isinstance(page, str):
                    page = None
                if not isinstance(question, str) or not question.strip():
                    raise ValueError
            except (ValueError, KeyError, TypeError, OSError):
                return self.json(400, {"error": "That question couldn't be read."})
            if len(question) > LONGEST:
                return self.json(400, {"error": f"Please keep it under {LONGEST} characters."})
            if not limits.allow(self.headers.get("CF-Connecting-IP") or self.client_address[0]):
                return self.json(429, {"error": f"That's a lot of questions. Try again in a while, or email {EMAIL}."})
            if ready := assistant.button(question, page):
                self.head(200, "text/event-stream")
                self.send(text=ready)
                return self.send(done=True, q=question, a=ready, s=assistant.sign(question, ready))
            if not assistant.join():
                return self.json(503, {"error": f"Lots of people are asking just now. Try again in a minute, or email {EMAIL}."})
            try:
                self.answer(tidy(question), history, page)
            except OSError:
                pass                                        # they closed the page
            finally:
                assistant.leave()

        def send(self, **data):
            self.wfile.write(f"data: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()

        def answer(self, question, history, page):
            self.head(200, "text/event-stream")
            waited = 0
            while not assistant.turns.acquire(timeout=5):
                self.send(waiting=True)                     # fails if they have gone, which gives up their place
                waited += 5
                if waited > 180:
                    return self.send(error=f"It's too busy just now. Try again later, or email {EMAIL}.")
            try:
                whole = ""
                self.send(started=True)
                try:
                    for text in assistant.pieces(question, history, page):
                        whole += text
                        self.send(text=text)
                except (http.client.HTTPException, ValueError, ConnectionRefusedError, TimeoutError):
                    return self.send(error=f"I'm having trouble answering just now. Email {EMAIL} and a person will help.")
                whole = whole.strip()
                self.send(done=True, q=question, a=whole, s=assistant.sign(question, whole))
            finally:
                assistant.turns.release()

    return Handler


class Server(ThreadingHTTPServer):
    daemon_threads, request_queue_size = True, 64

    def handle_error(self, *a):
        pass                                                # someone closed the page part way


def main():
    guide = Path(os.environ.get("GUIDE") or HERE.parent / "guide" / "guide.md").read_text()
    pages = json.loads((HERE / "pages.json").read_text())
    assistant = Assistant(guide, (HERE / "rules.md").read_text(), os.environ.get("MODEL_URL", "http://127.0.0.1:8080"), pages)
    limits = Limits()
    threading.Thread(target=assistant.keep_warm, daemon=True).start()

    def tidy_up():
        while True:
            time.sleep(3600)
            with limits.lock:
                limits.sweep()
    threading.Thread(target=tidy_up, daemon=True).start()
    port = int(os.environ.get("PORT", "8090"))
    Server((os.environ.get("BIND", "127.0.0.1"), port), handler(assistant, limits, os.environ.get("HOME_URL", "https://helper.roomofais.xyz"))).serve_forever()


if __name__ == "__main__":
    main()
