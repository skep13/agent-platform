# Security

Annex can run commands on your machine, so security reports matter
to us.

## Reporting a problem

Don't open a public issue. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository. Include what you
found, how to reproduce it, and what an attacker could do with it.

We aim to reply within a week and to fix serious issues before they are
made public. We'll credit you unless you ask us not to.

## Supported versions

The project is early. Only the latest commit on `main` gets fixes.

## How the core decides who is the owner

The owner is whoever presents the owner token, or a web login made with it.
The address a request comes from never makes it the owner: behind a tunnel
or reverse proxy on the same machine every visitor arrives from `127.0.0.1`.
`server.auth: "off"` is an opt-in for one person on one machine; it refuses
requests that carry a forwarding header (`X-Forwarded-For`, `Forwarded`,
`CF-Connecting-IP` and similar) and is not safe behind any proxy or tunnel.
See [docs/API.md](docs/API.md#who-may-call-it).

## The own-account service and its shared folder

`annex install --system` runs the core as the `annex` account, which cannot
read your home folder. The shared folder `/srv/annex-work` is the exception
by design: the service can write everything there, including `.git/config`
and `.git/hooks`. Running git in those repositories as yourself can run code
the service put there, with your rights. Treat them as untrusted, or review
`.git/config` and `.git/hooks` first. See
[docs/SERVICE.md](docs/SERVICE.md#own-account-annex-install---system).

The unit also lets the service make namespaces, use mount calls and set the
SUID or SGID bit on its own files, so that the bubblewrap jail for unattended
commands can run. It gains no privilege from these (`NoNewPrivileges`, no
capabilities). SERVICE.md shows how to turn them off, which also turns off
unattended commands in that service.

## In scope

- Escaping a sandbox, or running actions without the approval they need.
- Reading or leaking keys, tokens or uploads.
- Getting into another person's account or projects on the global network.
- Getting owner rights without the owner token or a web login, for example
  through a tunnel or reverse proxy that reaches the core from loopback.
- Prompt injection that makes the agent act outside its permissions.
