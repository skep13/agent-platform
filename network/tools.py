"""Shared tools the network offers members' agents: read a web page, read a document.

Standard library only. The page reader only fetches public addresses: it resolves the name itself,
refuses private, loopback, link-local and other non-public addresses (so it can't be pointed at the
hub's own network), connects to the address it checked, and checks every redirect the same way.
"""
import html.parser
import http.client
import io
import ipaddress
import re
import socket
import ssl
import zipfile
from urllib.parse import urljoin, urlparse

FETCH_MAX_BYTES = 2 * 1024 * 1024
FETCH_TIMEOUT = 12
FETCH_REDIRECTS = 4
TEXT_MAX_CHARS = 60000
DOC_MAX_BYTES = 5 * 1024 * 1024


class ToolError(Exception):
    pass


def public_ip(host, port):
    """The first public address for host, or ToolError. Every address the name has must be public,
    so a name that points both outside and inside can't be used to reach the inside."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise ToolError("that address doesn't exist")
    addrs = []
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if getattr(ip, "ipv4_mapped", None):
            ip = ip.ipv4_mapped
        if not ip.is_global or ip.is_multicast:
            raise ToolError("only public web addresses can be read")
        addrs.append(str(ip))
    if not addrs:
        raise ToolError("that address doesn't exist")
    return addrs[0]


class _Pinned(http.client.HTTPConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port, timeout=timeout)
        self._ip = ip

    def connect(self):
        self.sock = socket.create_connection((self._ip, self.port), self.timeout)


class _PinnedTLS(http.client.HTTPSConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._ip = ip

    def connect(self):
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def fetch(url, resolve=public_ip):
    """GET a public page: (final url, content type, body bytes). Raises ToolError."""
    for _ in range(FETCH_REDIRECTS + 1):
        u = urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            raise ToolError("give a full http:// or https:// address")
        if u.username or u.password:
            raise ToolError("addresses with a login in them aren't read")
        port = u.port or (443 if u.scheme == "https" else 80)
        ip = resolve(u.hostname, port)
        conn = (_PinnedTLS if u.scheme == "https" else _Pinned)(u.hostname, ip, port, FETCH_TIMEOUT)
        path = (u.path or "/") + (f"?{u.query}" if u.query else "")
        try:
            conn.request("GET", path, headers={"User-Agent": "AnnexReader/1 (+https://network.roomofais.xyz)",
                                               "Accept": "text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.5",
                                               "Accept-Encoding": "identity"})
            r = conn.getresponse()
            if r.status in (301, 302, 303, 307, 308) and r.getheader("Location"):
                url = urljoin(url, r.getheader("Location"))
                continue
            if r.status >= 400:
                raise ToolError(f"the page answered {r.status}")
            body = r.read(FETCH_MAX_BYTES + 1)
            if len(body) > FETCH_MAX_BYTES:
                raise ToolError("that page is too big to read")
            return url, (r.getheader("Content-Type") or "").split(";")[0].strip().lower(), body
        except (OSError, http.client.HTTPException) as e:
            raise ToolError(f"couldn't read it: {type(e).__name__}")
        finally:
            conn.close()
    raise ToolError("too many redirects")


class _Text(html.parser.HTMLParser):
    SKIP = {"script", "style", "noscript", "svg", "template", "head", "nav", "footer", "form"}
    BLOCK = {"p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article", "pre", "blockquote"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.skip, self.title, self.in_title = [], 0, "", False

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        if tag == "title":
            self.in_title = True
        if tag in self.BLOCK:
            self.out.append("\n")
        if tag in ("h1", "h2", "h3"):
            self.out.append("# ")

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        if tag == "title":
            self.in_title = False
        if tag in self.BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif not self.skip:
            self.out.append(data)


def html_text(raw):
    p = _Text()
    p.feed(raw)
    text = re.sub(r"[ \t\r\f\v]+", " ", "".join(p.out))
    text = re.sub(r"\n\s*\n+", "\n\n", text).strip()
    return re.sub(r"\s+", " ", p.title).strip(), text


def decode(body):
    for enc in ("utf-8", "latin-1"):
        try:
            return body.decode(enc)
        except UnicodeDecodeError:
            continue
    return body.decode("utf-8", "replace")


def read_page(url, resolve=public_ip):
    """The readable text of a public page: {url, title, text}."""
    final, ctype, body = fetch(url, resolve)
    if ctype in ("text/html", "application/xhtml+xml") or body.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
        title, text = html_text(decode(body))
    elif ctype.startswith("text/") or ctype in ("application/json", "application/xml", ""):
        title, text = "", decode(body)
    else:
        raise ToolError(f"that's a {ctype or 'file'}, not a page: use the document reader")
    return {"url": final, "title": title[:200], "text": text[:TEXT_MAX_CHARS], "cut": len(text) > TEXT_MAX_CHARS}


def _xml_text(xml, para_tags):
    xml = re.sub(r"<(?:%s)\b[^>]*/?>" % "|".join(para_tags), "\n", xml)
    xml = re.sub(r"<w:tab/>|<text:tab/>", "\t", xml)
    text = re.sub(r"<[^>]+>", "", xml)
    import html as _h
    return re.sub(r"\n\s*\n+", "\n\n", _h.unescape(text)).strip()


def read_document(name, data):
    """Plain text from a document: Word (.docx), OpenDocument (.odt), HTML, Markdown and other text."""
    if len(data) > DOC_MAX_BYTES:
        raise ToolError("documents can be up to 5 MB")
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    if data[:4] == b"PK\x03\x04":
        try:
            z = zipfile.ZipFile(io.BytesIO(data))
            if "word/document.xml" in z.namelist():
                info = z.getinfo("word/document.xml")
                if info.file_size > 50 * 1024 * 1024:
                    raise ToolError("that document is too big inside")
                text = _xml_text(z.read("word/document.xml").decode("utf-8", "replace"), ["w:p", "w:br"])
            elif "content.xml" in z.namelist():
                if z.getinfo("content.xml").file_size > 50 * 1024 * 1024:
                    raise ToolError("that document is too big inside")
                text = _xml_text(z.read("content.xml").decode("utf-8", "replace"), ["text:p", "text:h", "text:line-break"])
            else:
                raise ToolError("that zip isn't a Word or OpenDocument file")
        except zipfile.BadZipFile:
            raise ToolError("that file is damaged")
    elif data[:5] == b"%PDF-":
        raise ToolError("PDFs can't be read yet: paste the text instead")
    elif ext in ("html", "htm") or data.lstrip()[:15].lower().startswith((b"<!doctype", b"<html")):
        text = html_text(decode(data))[1]
    else:
        if b"\x00" in data[:4096]:
            raise ToolError("that isn't a document this can read")
        text = decode(data)
    return {"name": name[:120], "text": text[:TEXT_MAX_CHARS], "cut": len(text) > TEXT_MAX_CHARS}


# ---- the [blocks] a model writes ----
# Any model on the network can send any text, and a pattern that goes back over the same stretch holds up every
# thread of the hub. So these look for one mark after the other and never go back.
PATH_FIELD = 1000            # what may stand after "path=", spaces and all


class Block:
    """A kind of block, used like a compiled pattern. spans(text) gives (start, end, part, ...) for each one."""

    def __init__(self, spans):
        self.spans = spans

    def findall(self, text):
        return [parts[0] if len(parts) == 1 else tuple(parts) for _, _, *parts in self.spans(text)]

    def search(self, text):
        return next(iter(self.spans(text)), None)

    def sub(self, put, text):
        out, at = [], 0
        for start, end, *_ in self.spans(text):
            out += [text[at:start], put]
            at = end
        return "".join(out) + text[at:]


def _ahead(pattern, text):
    """next_at(place): the first match from there on. Ask for later and later places: each stretch is searched once."""
    found = re.compile(pattern, re.I)
    m = found.search(text)

    def next_at(place):
        nonlocal m
        if m and m.start() < place:
            m = found.search(text, place)
        return m
    return next_at


def _trimmed(text):
    """What is between two marks, without the spaces and the one line end that only set the marks apart."""
    text = text.lstrip(" \t").removeprefix("\n")
    end = text.rstrip(" \t")
    return end.removesuffix("\n")


def _path(text):
    """The path in [file path="..."], or '' if that isn't one."""
    path = text.strip() if len(text) <= PATH_FIELD else ""
    path = path[path[:1] in ("'", '"'):]
    path = path[:-1] if path[-1:] in ("'", '"') else path
    return "" if re.search("[\"'\n]", path) else path or " " * (" " in text)


def _with_path(tag, text, end_of):
    """The [tag path=...] blocks. end_of(place) says where a body that starts there ends, and its block; None if it doesn't."""
    head, shut, at = _ahead(rf"\[{tag}\s+path\s*=", text), _ahead(r"\]", text), 0
    while (m := head(at)) and (close := shut(m.end())):
        at, path = m.end(), _path(text[m.end():min(close.start(), m.end() + PATH_FIELD + 1)])
        ends = end_of(close.end()) if path else None
        if ends:
            body, at = text[close.end():ends[0]], ends[1]
            yield m.start(), at, path, body


def _files(text):
    """[file path=...]...[/file]. One left open ends where the next block starts. The words in a file may look like a mark."""
    stop, edit = _ahead(r"\[/file\]|\[file\s+path\s*=", text), _ahead(r"\[edit\s+path\s*=", text)

    def end_of(place):
        m = stop(place)
        if m and m.group()[1] == "/":
            return m.start(), m.end()
        end, e = m.start() if m else len(text), edit(place)
        end = min(end, e.start()) if e else end
        return end, end
    for start, end, path, body in _with_path("file", text, end_of):
        yield start, end, path, body.removeprefix("\n")


def _edits(text):
    """[edit path=...]...[/edit]."""
    stop = _ahead(r"\[/edit\]", text)
    return _with_path("edit", text, lambda place: (m := stop(place)) and m.span())


def _swaps(text):
    """The [old]...[/old][new]...[/new] pairs of an edit."""
    old, new, stop = _ahead(r"\[old\]", text), _ahead(r"\[/old\]\s*\[new\]", text), _ahead(r"\[/new\]", text)
    at = 0
    while (a := old(at)) and (b := new(a.end())) and (c := stop(b.end())):
        at = c.end()
        yield a.start(), at, _trimmed(text[a.end():b.start()]), _trimmed(text[b.end():c.start()])


def _tasks(text):
    """[task skill=... after=...]...[/task]. One left open runs to the next or to the end."""
    head, shut, stop, at = _ahead(r"\[task\b", text), _ahead(r"\]", text), _ahead(r"\[/task\]|\[task\b|\Z", text), 0
    while (m := head(at)) and (close := shut(m.end())):
        end = stop(close.end())
        at = end.end() if end.group().startswith("[/") else end.start()
        yield m.start(), at, text[m.end():close.start()], text[close.end():end.start()]


def _names(text):
    """[name]...[/name]."""
    head, stop, at = _ahead(r"\[name\]", text), _ahead(r"\[/name\]", text), 0
    while (m := head(at)) and (end := stop(m.end())):
        at = end.end()
        yield m.start(), at, text[m.end():end.start()]


def _looks(text):
    """[read]...[/read] and [find]...[/find], each at the start of a line and closed or not."""
    for m in re.finditer(r"^[ \t]*\[(read|find)\]([^\n]*)", text, re.M | re.I):
        end = re.search(rf"\[/{m[1]}\]", m[2], re.I)
        asked = (m[2][:end.start()] if end else m[2]).strip(" \t")
        if m[2]:
            yield m.start(), m.start(2) + end.end() if end else m.end(), m[1], asked


def _searches(text):
    """[search]...[/search], or to the end of the line."""
    head, stop, at = _ahead(r"\[search\]", text), _ahead(r"\[/search\]|\n|\Z", text), 0
    while m := head(at):
        end = stop(m.end())
        at = end.end() if end.group().startswith("[") else end.start()
        yield m.start(), at, text[m.end():end.start()].strip(" \t")


FILES, EDITS, SWAPS, TASKS = Block(_files), Block(_edits), Block(_swaps), Block(_tasks)
NAMES, LOOKS, SEARCHES = Block(_names), Block(_looks), Block(_searches)


# ---- working on files: small edits, and looking things up in a project ----
LINE_NO = re.compile(r"^\s*\d+\t")


def _indent(line):
    return line[:len(line) - len(line.lstrip(" \t"))]


def nearest(content, old):
    """The lines most like the ones asked for, so a model can copy them right the next time."""
    lines = content.splitlines()
    key = max((x.strip() for x in old.splitlines()), key=len, default="")
    words = {w for w in re.split(r"\W+", key) if len(w) > 2}
    score = [sum(w in words for w in re.split(r"\W+", x)) for x in lines]
    best = max(range(len(lines)), key=score.__getitem__, default=0)
    start = max(0, best - 5) if lines and score[best] else 0
    return f"from line {start + 1}:\n" + "\n".join(lines[start:start + max(12, len(old.splitlines()) + 10)])[:1500]


def replace_once(content, old, new):
    """Swap one passage of a file. The passage may differ in line-end spaces, copied line numbers, or by being
    indented differently as a whole block. Returns the new text; ToolError says why not."""
    if not old.strip():
        raise ToolError("the [old] part is empty")
    hits = content.count(old)
    if hits == 1:
        return content.replace(old, new)
    if hits > 1:
        raise ToolError("the [old] part is there more than once: add the lines around it")
    lines, want, put = content.split("\n"), old.strip("\n").split("\n"), new.strip("\n").split("\n")
    if all(LINE_NO.match(x) for x in want):
        want = [LINE_NO.sub("", x) for x in want]
        if all(LINE_NO.match(x) for x in put):
            put = [LINE_NO.sub("", x) for x in put]

    def places(trim):
        """The lines where the passage starts, two at most."""
        have, asked = ("\n" + "\n".join(map(trim, x)) + "\n" for x in (lines, want))
        first = have.find(asked)
        hits = [first, have.find(asked, first + 1)] if first >= 0 else []
        return [have.count("\n", 0, x) for x in hits if x >= 0]
    at = places(str.rstrip)
    if not at:
        at = places(str.strip)
        if len(at) == 1:
            first = next(j for j, w in enumerate(want) if w.strip())
            have, gave = _indent(lines[at[0] + first]), _indent(want[first])

            def moved(x):
                return "" if not x.strip() else have + x[len(gave):] if x.startswith(gave) else None
            put = [moved(x) for x in put]
            if None in put or any((moved(w) or "").rstrip() != lines[at[0] + j].rstrip() for j, w in enumerate(want)):
                at = []
    if len(at) > 1:
        raise ToolError("the [old] part is there more than once: add the lines around it")
    if not at:
        raise ToolError("the [old] part isn't in the file. The closest part of it, " + nearest(content, "\n".join(want)))
    return "\n".join(lines[:at[0]] + put + lines[at[0] + len(want):])


def look(files, asked, budget):
    """Answer an AI's [read] and [find] lines from a project's own files: {path: content}, [(what, text)]."""
    out = []
    for what, text in asked:
        text = text.strip()
        if what == "find":
            low = text.lower()
            hits = [f"{p}:{i}: {line.strip()[:200]}" for p, c in sorted(files.items())
                    for i, line in enumerate(c.splitlines(), 1) if low in line.lower()] if text else []
            got = f'Lines with "{text[:100]}":\n' + ("\n".join(hits[:60]) or "(none)")
            if len(hits) > 60:
                got += f"\n({len(hits) - 60} more)"
        else:
            m = re.match(r"(.+?)(?:\s+(?:lines?\s+)?(\d{1,7})\s*(?:-|to)\s*(\d{1,7}))?$", text[:300])   # no path is longer
            path = (m.group(1) if m else text).strip(" \"'")
            if path not in files:
                got = f"There's no file called {path[:200]}. The files: " + (", ".join(sorted(files))[:1500] or "(none yet)")
            else:
                lines = files[path].splitlines()
                a, b = (int(m.group(2)), int(m.group(3))) if m and m.group(2) else (1, len(lines))
                a = max(1, a)
                got = f"{path}, lines {a}-{min(b, len(lines))} of {len(lines)}:\n" + "\n".join(lines[a - 1:b])
        if len(got) > budget:
            got = got[:max(0, budget)] + "\n(cut: ask for fewer lines, like [read]path 40-120[/read])"
        budget -= len(got)
        out.append(got)
        if budget <= 0:
            break
    return "\n\n".join(out)
