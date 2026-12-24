# Test site (`/dev`)

A password-protected preview of the Room of AIs, Oriel and Annex websites and the app
walkthrough, built from this repo. Public address: `https://roomofais.xyz/dev/`. It is static
files only: no models, no keys, and nothing on it can run commands.

## How it is wired

- `scripts/devsite.py` is a small standard-library web server. It needs a login for every
  request, serves only under `/dev`, is read only, and refuses `..` paths, directory listings
  and source scripts. The login is stored as a salted scrypt hash, never the password.
- It runs as its own unprivileged user in the container that hosts the Room of AIs hub, bound
  to loopback only. The hub itself is not changed.
- The hub's Cloudflare Tunnel config has one extra rule per host that sends only `/dev` to the
  test site. Everything else still goes to the hub, as before.

## Update the content

Content is built from the repo, so push after `main` changes:

```bash
DEVSITE_SSH_HOST=<ssh host> DEVSITE_CT=<container id> python3 scripts/deploy-dev.py push
```

To look at it without the server, build it and run the same script locally (no login, loopback only):

```bash
python3 scripts/deploy-dev.py build build/dev
python3 scripts/devsite.py --root build/dev --no-auth
```

then open `http://127.0.0.1:8800/dev/`. `pages.html` there lists everything on the test site.

## Change the password

On your own machine, make a new hash (the password is read from stdin, not the command line):

```bash
printf '%s' "$NEW_PASSWORD" | python3 scripts/devsite.py hash dev
```

Put that one line in the container's `/etc/devsite/auth` (owner `root`, group `devsite`, mode
`640`) and run `systemctl restart devsite`. Use at least 12 characters, and keep the password
in a password manager, not in the repo or in chat logs.

## Take it down

Remove the two `path: ^/dev(/.*)?$` rules from the tunnel's `config.yml` and restart
`cloudflared`. A dated backup of the original, `config.yml.bak-*`, sits next to it. Then
`systemctl disable --now devsite`.

## Limits

- One shared login, no accounts. Failed logins are delayed by a second but not locked out, so
  use a long random password.
- It is behind Cloudflare, which terminates TLS, so Cloudflare can see the traffic.
- It is a preview of sample data. Do not put anything private in the sites (`apps/chat-design`) or `docs/app-preview.html`.
