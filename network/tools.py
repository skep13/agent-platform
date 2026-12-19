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
