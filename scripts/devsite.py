#!/usr/bin/env python3
"""A small password-protected static server for previewing the sites and the app walkthrough.

Standard library only, so it runs on a bare container and on a laptop.

  Local, no password (loopback only):
    python3 scripts/devsite.py --root build/dev --no-auth

  Behind a tunnel, with a login:
    python3 scripts/devsite.py --root /srv/devsite --auth-file /etc/devsite/auth

  Make an auth-file line (the password is read from stdin, never from the command line):
    printf '%s' "$PASSWORD" | python3 scripts/devsite.py hash USERNAME

The auth file holds a salted scrypt hash, never the password itself. Everything is served
under --prefix (default /dev); other paths answer 404.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import ipaddress
import mimetypes
import os
import posixpath
import secrets
import sys
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SCRYPT = {"n": 2**14, "r": 8, "p": 1, "dklen": 32}
FAIL_DELAY_SECONDS = 1.0
MAX_AUTH_HEADER = 1024


def hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, **SCRYPT)
    return f"{base64.b64encode(salt).decode()}${base64.b64encode(digest).decode()}"


def load_auth(path: str) -> tuple[str, bytes, bytes]:
    with open(path, encoding="utf8") as f:
        line = f.read().strip()
    user, _, rest = line.partition(":")
    salt_b64, _, digest_b64 = rest.partition("$")
    if not user or not salt_b64 or not digest_b64:
        raise SystemExit(f"{path} is not a valid auth file (expected user:salt$hash)")
    return user, base64.b64decode(salt_b64), base64.b64decode(digest_b64)


def is_loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return host == "localhost"


def make_handler(root: str, prefix: str, auth: tuple[str, bytes, bytes] | None):
    root = os.path.realpath(root)

    class Handler(BaseHTTPRequestHandler):
        server_version = "devsite"
        sys_version = ""

        def log_message(self, fmt, *args):  # no client addresses, no credentials
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

        def _headers(self, extra=()):
            for k, v in (
                ("Cache-Control", "no-store"),
                ("X-Content-Type-Options", "nosniff"),
                ("X-Robots-Tag", "noindex, nofollow"),
                ("Referrer-Policy", "no-referrer"),
                *extra,
            ):
                self.send_header(k, v)

        def _text(self, status: HTTPStatus, body: str, extra=()):
            data = body.encode()
            self.send_response(status)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self._headers(extra)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def _authorised(self) -> bool:
            if auth is None:
                return True
            header = self.headers.get("Authorization", "")
            ok = False
            if header.startswith("Basic ") and len(header) <= MAX_AUTH_HEADER:
                try:
                    user, _, password = base64.b64decode(header[6:], validate=True).decode().partition(":")
                    want_user, salt, want = auth
                    got = hashlib.scrypt(password.encode(), salt=salt, **SCRYPT)
                    # Both checks always run, so timing does not reveal which part was wrong.
                    ok = hmac.compare_digest(got, want) & hmac.compare_digest(user.encode(), want_user.encode())
                except Exception:
                    ok = False
            if not ok:
                time.sleep(FAIL_DELAY_SECONDS)
            return ok

        def _file_for(self, url_path: str) -> str | None:
            path = posixpath.normpath(urllib.parse.unquote(url_path))
            if path != prefix and not path.startswith(prefix + "/"):
                return None
            rel = path[len(prefix):].lstrip("/")
            target = os.path.realpath(os.path.join(root, rel))
            if target != root and not target.startswith(root + os.sep):
                return None
            if os.path.isdir(target):
                target = os.path.join(target, "index.html")
            return target if os.path.isfile(target) else None

        def _serve(self):
            url = urllib.parse.urlsplit(self.path)
            if "\0" in url.path:
                return self._text(HTTPStatus.BAD_REQUEST, "Bad request")
            if not self._authorised():
                return self._text(HTTPStatus.UNAUTHORIZED, "Sign in to see the test site.", [("WWW-Authenticate", 'Basic realm="Test site", charset="UTF-8"')])
            clean = posixpath.normpath(urllib.parse.unquote(url.path))
            if clean == prefix and not url.path.endswith("/"):
                self.send_response(HTTPStatus.MOVED_PERMANENTLY)
                self.send_header("Location", prefix + "/")
                self.send_header("Content-Length", "0")
                self._headers()
                self.end_headers()
                return
            target = self._file_for(url.path)
            if target is None:
                return self._text(HTTPStatus.NOT_FOUND, "Not found")
            ctype = mimetypes.guess_type(target)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "image/svg+xml"):
                ctype += "; charset=utf-8"
            size = os.path.getsize(target)
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(size))
            self._headers()
            self.end_headers()
            if self.command != "HEAD":
                with open(target, "rb") as f:
                    self.wfile.write(f.read())

        def do_GET(self):
            self._serve()

        def do_HEAD(self):
            self._serve()

        def do_POST(self):
            self._text(HTTPStatus.METHOD_NOT_ALLOWED, "Read only", [("Allow", "GET, HEAD")])

        do_PUT = do_DELETE = do_PATCH = do_POST

    return Handler


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[0] == "hash":
        password = sys.stdin.read().rstrip("\n")
        if len(password) < 12:
            raise SystemExit("Use a password of at least 12 characters.")
        print(f"{argv[1]}:{hash_password(password)}")
        return 0

    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--root", required=True, help="folder to serve")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8800)
    p.add_argument("--prefix", default="/dev")
    p.add_argument("--auth-file", help="file with one line: user:salt$hash")
    p.add_argument("--no-auth", action="store_true", help="no login; only allowed on loopback")
    a = p.parse_args(argv)

    if bool(a.auth_file) == a.no_auth:
        p.error("give exactly one of --auth-file or --no-auth")
    if a.no_auth and not is_loopback(a.host):
        p.error("--no-auth is only allowed when --host is a loopback address")
    if not os.path.isdir(a.root):
        p.error(f"--root {a.root} is not a folder")
    prefix = "/" + a.prefix.strip("/")
    auth = load_auth(a.auth_file) if a.auth_file else None

    server = ThreadingHTTPServer((a.host, a.port), make_handler(a.root, prefix, auth))
    print(f"serving {a.root} at http://{a.host}:{a.port}{prefix}/ ({'login required' if auth else 'no login'})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
