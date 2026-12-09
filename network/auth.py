"""Sign-in for the Tether Network: email and password, reset by email, two-factor codes,
and Google, GitHub, Apple and company SSO (any OpenID Connect provider).

Standard library only, like the hub. Each provider is switched on by its environment
variables; a provider with none set doesn't show on the sign-in page.

  Google   AGENT_ROOM_GOOGLE_CLIENT_ID, AGENT_ROOM_GOOGLE_CLIENT_SECRET
  GitHub   AGENT_ROOM_GITHUB_CLIENT_ID, AGENT_ROOM_GITHUB_CLIENT_SECRET
  Apple    AGENT_ROOM_APPLE_CLIENT_ID (the Services ID), AGENT_ROOM_APPLE_CLIENT_SECRET
           (the signed client-secret JWT; Apple makes these last at most 6 months)
  SSO      AGENT_ROOM_SSO_ISSUER (e.g. https://login.example.com), AGENT_ROOM_SSO_CLIENT_ID,
           AGENT_ROOM_SSO_CLIENT_SECRET, AGENT_ROOM_SSO_NAME (button label, default "SSO")
  Email    AGENT_ROOM_SMTP_HOST, AGENT_ROOM_SMTP_PORT (587), AGENT_ROOM_SMTP_USER,
           AGENT_ROOM_SMTP_PASSWORD, AGENT_ROOM_MAIL_FROM. With no SMTP host, mail is
           printed to the hub's log instead (for running it locally).

Each provider's redirect address is  <public url>/auth/<provider>/callback.

ID tokens come straight from the provider's token endpoint over HTTPS, so their claims
are checked (issuer, audience, expiry, nonce) but their signatures aren't: OpenID Connect
Core 3.1.3.7 allows this for tokens received that way.
"""
import base64, hashlib, hmac, json, os, secrets, smtplib, struct, sys, time, urllib.request
from email.message import EmailMessage
from urllib.parse import urlencode

ENV = os.environ.get


# ---- two-factor codes (TOTP, RFC 6238: works with any authenticator app)

def totp_secret():
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def _totp_at(secret, counter):
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    d = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    o = d[-1] & 15
    return "%06d" % ((struct.unpack(">I", d[o:o + 4])[0] & 0x7FFFFFFF) % 1_000_000)


def totp_check(secret, code, last_step=0):
    """The 30-second step the code matched (one step either side allowed), or 0.
    A step at or before last_step is refused, so a code can't be used twice."""
    code = "".join(c for c in str(code) if c.isdigit())
    if not secret or len(code) != 6:
        return 0
    now = int(time.time() // 30)
    for step in (now - 1, now, now + 1):
        if step > last_step and hmac.compare_digest(_totp_at(secret, step), code):
            return step
    return 0


def totp_uri(secret, account, issuer="Tether Network"):
    from urllib.parse import quote
    return f"otpauth://totp/{quote(issuer)}:{quote(account)}?" + urlencode(
        {"secret": secret, "issuer": issuer, "algorithm": "SHA1", "digits": 6, "period": 30})


# ---- email

def send_mail(to, subject, text):
    host = ENV("AGENT_ROOM_SMTP_HOST")
    if not host:
        print(f"[mail not configured] to {to}: {subject}\n{text}", file=sys.stderr, flush=True)
        return True
    msg = EmailMessage()
    msg["From"] = ENV("AGENT_ROOM_MAIL_FROM") or ENV("AGENT_ROOM_SMTP_USER") or "tether@localhost"
    msg["To"], msg["Subject"] = to, subject
    msg.set_content(text)
    try:
        with smtplib.SMTP(host, int(ENV("AGENT_ROOM_SMTP_PORT") or 587), timeout=20) as s:
            s.starttls()
            if ENV("AGENT_ROOM_SMTP_USER"):
                s.login(ENV("AGENT_ROOM_SMTP_USER"), ENV("AGENT_ROOM_SMTP_PASSWORD") or "")
            s.send_message(msg)
        return True
    except Exception as e:
        print("mail failed:", repr(e), file=sys.stderr, flush=True)
        return False


# ---- providers

def _http(url, data=None, headers=None):
    h = {"Accept": "application/json", "User-Agent": "tether-network"}
    h.update(headers or {})
    body = urlencode(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, headers=h)
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read() or b"{}")


def _claims(id_token):
    part = id_token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


_discovery = {}


def _oidc(issuer):
    issuer = issuer.rstrip("/")
    if issuer not in _discovery:
        _discovery[issuer] = _http(issuer + "/.well-known/openid-configuration")
    return _discovery[issuer]


ALL = {"google": "Google", "github": "GitHub", "apple": "Apple", "sso": "SSO"}


def providers():
    """The sign-in providers switched on, in button order: {key: label}."""
    out = {}
    if ENV("AGENT_ROOM_GOOGLE_CLIENT_ID"):
        out["google"] = "Google"
    if ENV("AGENT_ROOM_GITHUB_CLIENT_ID"):
        out["github"] = "GitHub"
    if ENV("AGENT_ROOM_APPLE_CLIENT_ID"):
        out["apple"] = "Apple"
    if ENV("AGENT_ROOM_SSO_ISSUER") and ENV("AGENT_ROOM_SSO_CLIENT_ID"):
        out["sso"] = ENV("AGENT_ROOM_SSO_NAME") or "SSO"
    return out


def _conf(p):
    if p == "google":
        return {"issuer": "https://accounts.google.com", "auth": "https://accounts.google.com/o/oauth2/v2/auth",
                "token": "https://oauth2.googleapis.com/token", "scope": "openid email profile"}
    if p == "apple":
        return {"issuer": "https://appleid.apple.com", "auth": "https://appleid.apple.com/auth/authorize",
                "token": "https://appleid.apple.com/auth/token", "scope": "name email", "form_post": True}
    if p == "sso":
        d = _oidc(ENV("AGENT_ROOM_SSO_ISSUER"))
        return {"issuer": d["issuer"], "auth": d["authorization_endpoint"], "token": d["token_endpoint"],
                "scope": "openid email profile"}
    if p == "github":
        return {"auth": "https://github.com/login/oauth/authorize",
                "token": "https://github.com/login/oauth/access_token", "scope": "read:user user:email"}
    raise KeyError(p)


def _client(p):
    k = p.upper()
    return ENV(f"AGENT_ROOM_{k}_CLIENT_ID") or "", ENV(f"AGENT_ROOM_{k}_CLIENT_SECRET") or ""


def start(p, redirect_uri):
    """Where to send the browser, plus what to keep until the callback: (url, state, saved)."""
    c, (cid, _) = _conf(p), _client(p)
    state, nonce, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    q = {"client_id": cid, "redirect_uri": redirect_uri, "response_type": "code", "scope": c["scope"], "state": state}
    if p != "github":
        q["nonce"] = nonce
    if p in ("google", "sso", "github"):          # PKCE
        q["code_challenge"] = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        q["code_challenge_method"] = "S256"
    if c.get("form_post"):
        q["response_mode"] = "form_post"
    if p == "google":
        q["prompt"] = "select_account"
    return c["auth"] + "?" + urlencode(q), state, {"p": p, "nonce": nonce, "verifier": verifier}


def finish(saved, code, redirect_uri, apple_user=None):
    """Swap the code for the person's identity:
    {"subject", "email", "email_verified", "name", "login"}. Raises on anything wrong."""
    p = saved["p"]
    c, (cid, secret) = _conf(p), _client(p)
    data = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri,
            "client_id": cid, "client_secret": secret}
    if p != "apple":
        data["code_verifier"] = saved["verifier"]
    tok = _http(c["token"], data)
    if p == "github":
        at = tok.get("access_token")
        if not at:
            raise ValueError("GitHub refused the sign-in")
        hdr = {"Authorization": "Bearer " + at}
        u = _http("https://api.github.com/user", headers=hdr)
        emails = _http("https://api.github.com/user/emails", headers=hdr)
        emails = emails if isinstance(emails, list) else []
        prim = next((e for e in emails if e.get("primary")), None) or (emails[0] if emails else {})
        return {"subject": str(u["id"]), "email": (prim.get("email") or "").lower(),
                "email_verified": bool(prim.get("verified")), "name": u.get("name") or "", "login": u.get("login") or ""}
    idt = tok.get("id_token")
    if not idt:
        raise ValueError("the provider sent no ID token")
    cl = _claims(idt)
    iss_ok = cl.get("iss") in (c["issuer"], c["issuer"].replace("https://", ""))
    aud = cl.get("aud")
    aud_ok = cid == aud or (isinstance(aud, list) and cid in aud)
    if not iss_ok or not aud_ok or cl.get("exp", 0) < time.time() - 60 or cl.get("nonce") != saved["nonce"]:
        raise ValueError("the sign-in token didn't check out")
    name = cl.get("name") or ""
    if p == "apple" and apple_user:             # Apple sends the name once, on the first sign-in only
        try:
            n = json.loads(apple_user).get("name") or {}
            name = " ".join(x for x in (n.get("firstName"), n.get("lastName")) if x)
        except Exception:
            pass
    ev = cl.get("email_verified")
    return {"subject": str(cl["sub"]), "email": (cl.get("email") or "").lower(),
            "email_verified": ev is True or ev == "true", "name": name,
            "login": cl.get("preferred_username") or ""}


SCHEMA = """
CREATE TABLE IF NOT EXISTS identities (
    provider TEXT NOT NULL, subject TEXT NOT NULL, account_id INTEGER NOT NULL, email TEXT NOT NULL DEFAULT '',
    created REAL NOT NULL, PRIMARY KEY (provider, subject));
CREATE TABLE IF NOT EXISTS email_tokens (
    token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
    expires REAL NOT NULL);
"""

ACCOUNT_COLUMNS = {
    "email": "TEXT NOT NULL DEFAULT ''",
    "email_verified": "INTEGER NOT NULL DEFAULT 0",
    "totp_secret": "TEXT NOT NULL DEFAULT ''",
    "totp_pending": "TEXT NOT NULL DEFAULT ''",
    "totp_last": "INTEGER NOT NULL DEFAULT 0",
}


def migrate(db):
    db.executescript(SCHEMA)
    have = {r[1] for r in db.execute("PRAGMA table_info(accounts)")}
    for col, decl in ACCOUNT_COLUMNS.items():
        if col not in have:
            db.execute(f"ALTER TABLE accounts ADD COLUMN {col} {decl}")
    db.execute("CREATE INDEX IF NOT EXISTS accounts_email ON accounts(lower(email))")
