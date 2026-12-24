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

## What a coding job can reach

A coding job edits files only inside its own git worktree. Its commands are
limited to an allowlist and run without a shell. When you watch the job from
a terminal (`annex code`) and there is no container, they run as the
service's user, with that user's files and network, so a project's own tests
can do anything that user can. With `tasks.container` (see
[docs/API.md](docs/API.md#containers-for-coding-jobs)) they run in a Docker or
Podman container that mounts only the worktree, with its `.git` read-only,
has no network unless you allow it, and has CPU, memory and process limits.
`git` stays outside the container, on the host, with hooks and
`core.fsmonitor` turned off. A container narrows what a command can reach; a
kernel or runtime bug can still break out of it.

Commands nobody is watching (unattended chats, and coding jobs not started
from a terminal that is watching them) run in a container when the container
settings apply and a runtime is found, since a container has no network and
none of the host's files. Otherwise they run in the sandbox (macOS, or
bubblewrap on Linux); with neither they are refused. `git` cannot run in the
container, because it would run outside it, so it runs in the sandbox, and is
refused where there is none.

Each task has a safety tier (read-only, workspace-write, commands or ask) that
the service enforces on every tool call. A command outside the allowlist is
only run after the owner says yes, and a command that reaches the network or
publishes (a `git push`, `npm publish`, `curl` and others, also behind
`env`, `sudo`, `xargs` and similar wrappers or inside `sh -c`, behind the
program's own options such as `npm -w pkg publish`, and scripts or make
targets named for publishing or deploying) is put to the owner every
time, never remembered. That is a check on the command line: an allowed
program such as `node` can still reach the network from its own code, which
only the sandbox or a container without network stops. Every tool call, question, answer and owner
action goes into an append-only action log per task. See
[docs/API.md](docs/API.md#safety-tiers-and-approvals).

A pull request from a job uses a GitHub token from the service's environment
or `gh`. It reaches git as an HTTP header, only when the remote is on
`github.com` or the host of `tasks.github.apiUrl` (any other remote is
refused), and is
kept out of the timeline, the action log and error messages. Review comments
from GitHub reach the worker only from the repository's owner or its
collaborators, only after the owner has seen them and said yes (a comment
edited after that is not sent), and marked as other people's words.

## Stored secrets

A secret you store is encrypted in the data folder and given to no agent. The core adds
it to https requests to the hosts you listed, or hands it to a program you listed, and
asks you each time, except in a scheduled job at *full* for which you named that secret. The key lies beside the
store, so anyone with the service's account or a copy of the whole data folder can read
it. See [docs/SECRETS.md](docs/SECRETS.md) for what this does not stop.

## Share links

Anyone who has a share link can read its page until it ends or is revoked, so treat
the link like a password. The page is a fixed copy with no scripts and no session,
and its token opens nothing else. Only the owner token can make one, and
`local-only` work can't be shared. The text is checked for known secrets, paths and
private addresses, but that check can miss some. See
[docs/API.md](docs/API.md#share-links).

## In scope

- An agent or a named token getting the value of a stored secret, or using one it was not given.
- Reading more than its page with a share link, or opening one that ended or was revoked.
- Escaping a sandbox, or running actions without the approval they need.
- Reading or leaking keys, tokens or uploads.
- Getting into another person's account or projects on the global network.
- Getting owner rights without the owner token or a web login, for example
  through a tunnel or reverse proxy that reaches the core from loopback.
- Prompt injection that makes the agent act outside its permissions.
