# HTTP API

The core service answers on `http://127.0.0.1:4400` by default (`server.host`
and `server.port` in `config.yaml`). Everything is under `/api`. Requests and
replies are JSON (`content-type: application/json`) except the event stream,
which is Server-Sent Events. The terminal client `annex` is a thin client of
this API: anything it does, you can do with `curl`.

This page describes the API as it is today (milestone M1, in progress). It is
early and will change; see [ROADMAP.md](ROADMAP.md).

- [Who may call it](#who-may-call-it)
- [Authentication](#authentication)
- [Tokens](#tokens)
- [Errors](#errors)
- [Tasks](#tasks)
- [Start a task](#start-a-task)
- [List tasks](#list-tasks)
- [Get one task](#get-one-task)
- [Watch live](#watch-live)
- [Approve a task](#approve-a-task)
- [Reject a task](#reject-a-task)
- [Send a message to a task](#send-a-message-to-a-task)
- [The queue](#the-queue)
- [Stop a task](#stop-a-task)
- [Stop all](#stop-all)
- [Safety tiers and approvals](#safety-tiers-and-approvals)
- [Action log](#action-log)
- [GitHub pull requests](#github-pull-requests)
- [See a coding task's changes](#see-a-coding-tasks-changes)
- [Apply a coding task](#apply-a-coding-task)
- [Uploads](#uploads)
- [Data policies](#data-policies)
- [Budgets and spend](#budgets-and-spend)
- [Model evaluations](#model-evaluations)
- [Previews](#previews)
- [Share links](#share-links)
- [Other endpoints](#other-endpoints)
- [Not there yet](#not-there-yet)

## Connector health

Authenticated `GET /api/info` includes `connectors` when the connector registry
is wired by the core. Each entry has `id`, `state` (`stopped`, `connecting`,
`connected`, or `error`), `pendingApprovals`, and an optional sanitized `error`.
No token values or response bodies of a service are returned. Setup and limits:
[CONNECTORS.md](CONNECTORS.md).

## Who may call it

One owner per install is the model: there are no user accounts, only the
owner and the tokens the owner makes. Every `/api` route needs a token (see
[authentication](#authentication)) unless `server.auth` is `"off"`.

Two more checks protect the service from web pages open in your browser. They
apply to every `/api` path and run before the token check:

- **Host.** The `Host` header must be `localhost`, `127.0.0.1`, `[::1]` (any
  port) or an entry in `server.allowedHosts`. Anything else is refused with
  403. This stops DNS rebinding. With `server.auth: "off"` only the loopback
  names are accepted and `server.allowedHosts` is not used.
- **Origin.** A request that is not `GET`, `HEAD` or `OPTIONS` and carries an
  `Origin` header must come from the service's own origin (same host and port
  as the request) or from a host listed in `server.allowedHosts`. Anything
  else is refused with 403. A request with no `Origin` header, which is what
  `curl` and `annex` send, passes.

To reach the service through a name other than the loopback ones (another
device, a reverse proxy, a tunnel), add that name to `server.allowedHosts`.

**The address grants nothing.** Coming from `127.0.0.1` or `::1` does not make
a request the owner. Behind a tunnel or reverse proxy on the same machine
(cloudflared, Caddy, nginx, ngrok, Tailscale Funnel) every visitor arrives
from loopback, so in token mode the owner is only ever the owner token or a
web login made with it. The one thing loopback still adds, on top of the owner
token, is `POST /api/chats` with an absolute folder that is not on the
server's list (what `annex chat` sends from the folder it runs in). That needs
a direct connection: a request carrying a forwarding header (`Forwarded`,
`X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Via`,
`X-Real-IP`, `CF-Connecting-IP` or `True-Client-IP`) gets the usual 400 for a
folder that is not on the list. A reverse proxy in front of Annex must send
`X-Forwarded-For` (nginx and Caddy can be set to), or the core cannot tell its
requests from direct ones.

`POST /api/server/allowed-hosts` with `{ "host": "annex.example.com" }` adds a
name for you: to the config file the core started from (its comments kept) and
to the running core at once. It is what `annex setup --tunnel` calls. Owner
token only, and only from this machine: the peer must be a loopback address,
the `Host` header a loopback name, and the request must carry no forwarding
header (`Forwarded`, `X-Forwarded-For`, `Via`, `CF-Connecting-IP`, ...), so a
request through a tunnel or a proxy on this machine is refused (403).
**200** `{ "path", "before", "after", "added" }`; `added` is false when the
file already listed the name, and the running core accepts it either way. The
file is written to a new temporary file beside it (random name, created
exclusively) and renamed over it. 400 for a name that is not a full host name
or a `server:` line with no settings under it; 409 when the core started with
no config file, the config file is a symbolic link (it is not replaced), or
token auth is off.

## Authentication

`server.auth` in `config.yaml` is `"token"` (the default) or `"off"`. In token
mode every API call needs the owner token or a named token from `annex token
new`.

**Token mode.** On first start the core makes the owner token: 32 random
bytes, base64url, saved as `owner-token` in the data directory (`dataDir`,
`./data` by default). On Linux and macOS the file is mode 0600 and the
directory 0700, and at start the core tightens `owner-token` if it finds it
with looser permissions. It tightens an existing data directory to 0700 only
when the user running the core owns it; if another user owns it, or the
chmod is refused (EPERM), it still starts and prints one warning that names
the directory and its mode. It refuses to start
if `owner-token` or `tokens.json` is a symbolic link or not a regular file,
and refuses to save the token list while `tokens.json.tmp` is one, each with a
one-line error naming the path. On Windows Node cannot set access control
lists, so the file gets
whatever the data directory already grants: keep `dataDir` inside your user
profile, which only you and administrators can read by default. Send the
token on every request:

```bash
curl -s http://127.0.0.1:4400/api/tasks -H "Authorization: Bearer $(cat data/owner-token)"
```

Tokens are compared in constant time (a SHA-256 digest of the presented token
against each stored digest, with `timingSafeEqual`). A missing, malformed or
wrong token gets **401** with the usual error shape and a
`WWW-Authenticate: Bearer` header:

```json
{ "error": "missing token: send Authorization: Bearer <token>" }
```

`invalid token` is the message for a wrong or revoked token. Open routes:
`GET /api/health`, `GET /api/core-proof`, `POST /api/login`, `POST /api/logout`
and `POST /api/pair`, which takes a one-time code ([pairing](#pairing-a-phone)). Everything else
under `/api`, including unknown paths and the event stream, answers 401
without a token. The web app shell itself (not under `/api`) is public and
holds nothing.

**Browsers.** A browser cannot send a header from an `EventSource`, and the
web UI must not keep the raw token in `localStorage`. So the UI shows a login
page. `POST /api/login` with `{ "token": "..." }` (the owner token or a named
one) answers `{ "ok": true }` and sets a cookie `annex_session`: `HttpOnly`,
`SameSite=Strict`, `Path=/`, seven days, `Secure` when the request came over
https. The cookie is a random session id, not the token, and the server keeps
sessions in memory: restarting the core signs everyone out, and revoking a
named token ends its sessions. Each token (the owner token or a named one)
keeps at most 20 sessions, and a new login past that drops that token's own
oldest, so one token cannot sign another out. The core also keeps at most
1,000 sessions in all: past that it drops the oldest named-token session
first and never the owner's newest. Expired sessions are removed at each
login. Any `/api` route, `/api/events` included,
accepts the cookie instead of the header; the browser sends it by itself. A
`Authorization` header, if present, wins. `POST /api/logout` ends the session,
closes the event streams that session opened, and clears the cookie.

**Auth off.** With `server.auth: "off"` no token is asked for and the token
routes answer 409. Use it only for one person on one machine, with the core
bound to loopback:

- The core refuses to start unless `server.host` is a loopback address
  (`127.0.0.1`, `::1`, `localhost`), and refuses to start when
  `server.allowedHosts` is not empty. Each error names both settings.
- Every `/api` request must carry a loopback `Host` header (`localhost`,
  `127.0.0.1` or `[::1]`, with or without a port). Any other `Host` gets 403,
  so a name that reaches the core through a tunnel or reverse proxy is
  refused.
- Every `/api` request that carries a forwarding header (`Forwarded`,
  `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Via`,
  `X-Real-IP`, `CF-Connecting-IP` or `True-Client-IP`) gets 403, `/api/health` included, because it came through
  a proxy or tunnel and nothing would ask it for a token.
- A proxy or tunnel that rewrites `Host` to a loopback value and sends none of
  those headers still gets past both checks, and then nothing asks for a
  token. Auth off is not safe behind a tunnel or reverse proxy of any kind.
  For a Cloudflare Tunnel, Caddy, nginx or similar, use `server.auth: "token"`
  and list the public name in `server.allowedHosts`.
- The Origin check still applies.

**Sending a token.** The `annex` client sends the token in a header. Over plain
`http://` to a machine that is not this one, anyone on the network path can
read it; the client prints one warning to stderr when that happens. Put such a
server behind https. Prefer the `ANNEX_TOKEN` environment variable to
`--token`: a command-line argument is visible to every local user in the
process list.

## Tokens

Only the owner token may call these. A named token gets 403
`{ "error": "only the owner token can manage tokens" }`. Named tokens can use
every other route, except the ones that act with the owner's GitHub token or
let something reach the network: opening a pull request and pushing
(`POST /api/tasks/:id/pr`), sending review comments
(`POST /api/tasks/:id/pr/comments`), answering a `publish` question on a task
or a chat, `POST /api/server/allowed-hosts`, and asking for a subscription
worker as a task's `model`. Those answer 403 to a named token. A named
token's tasks and notes never run on a subscription worker (see
[SUBSCRIPTIONS.md](SUBSCRIPTIONS.md)). [Projects](#projects) narrow this
further: a named token sees a project's tasks and chats only when it is
granted the project or made them, and a project's approval rules can keep
more actions for the owner.

| Route | Reply |
|---|---|
| `GET /api/tokens` | `{ "ownerTokenFile": "<path>", "tokens": [{ "name", "createdAt" }], "devices": [{ "name", "createdAt" }] }`: names and times only. `devices` are the owner's [connected phones](PHONE.md#connecting-a-phone) |
| `POST /api/tokens` with `{ "name": "laptop" }` | **201** `{ "name", "createdAt", "token" }`. The token is shown here once; only its SHA-256 hash is stored |
| `DELETE /api/tokens/:name` | `{ "revoked": "laptop" }`; the token stops working at once, its sessions end and its open event streams close. Removes a connected phone the same way. 404 `not found` for an unknown name |

A name is 1 to 64 letters, digits, `.`, `-` or `_`, starting with a letter or
digit, unique ignoring case, and not `owner` (400 for a bad name, 409 for a
repeat). The hashes live in `tokens.json` in the data directory (mode 0600 on
Linux and macOS).

```bash
curl -s -X POST http://127.0.0.1:4400/api/tokens -H "Authorization: Bearer $OWNER" \
  -H 'content-type: application/json' -d '{"name":"laptop"}'
```

The terminal client wraps these as `annex token`, `annex token new <name>`,
`annex token list` and `annex token revoke <name>`. It takes its token from
`--token`, else `ANNEX_TOKEN` (preferred, since `--token` shows in the process
list), else the owner token file when the server is on loopback:
`$ANNEX_DATA_DIR/owner-token`, else `./data/owner-token`. A token with a
character other than a letter, digit, `-` or `_` is refused with an error that
does not repeat it.

## Pairing a phone

How the phone app ([MOBILE.md](MOBILE.md)) gets its own named token without anyone
typing one. Replies carry `Cache-Control: no-store`; with `server.auth: "off"`
these answer 409.

| Route | Reply |
|---|---|
| `GET /api/pairing` | Owner only. `{ "addresses": ["https://annex.example.com"] }`: the entries of `server.allowedHosts` a phone could use, `https` for names and `http` for private addresses in numbers |
| `POST /api/pairing` with `{ "name"?, "address"?, "browser"? }` | Owner only. **201** `{ "name", "address", "code", "expires", "link", "qr" }`. `address` must be one of the list and is its first entry when left out; `name` follows the rules above and is `phone`, `phone-2` and so on when left out. `link` is `annex://pair?address=…&code=…`, or `<address>/#pair=<code>` with `browser` true, and `qr` the same as rows of `0` and `1`. 409 when the core has no address a phone can reach |
| `POST /api/pair` with `{ "code" }` | Needs no token: the code is the proof. **201** `{ "name", "token" }`, a new named token. For a code made with `"browser": true` it is `{ "name" }` and the `annex_device` cookie, which is the owner's access. 403 for a code that is wrong, used or ended |
| `POST /api/unpair` | The named token that asks is revoked: `{ "revoked": "phone" }`. 403 for the owner token |

A code is 10 letters and digits (50 bits), works once, and ends after 5 minutes,
after 10 wrong tries, when another is made, or when the core restarts. Only its hash is kept, in
memory. Anyone who can reach the core can use up the 10 tries, which costs you a new code and gives them
nothing. In the terminal: `annex phone [<name>] [--address <url>]`.

## Errors

Every error from these endpoints is a JSON object with one field:

```json
{ "error": "Cannot approve a task that is running" }
```

| Status | When |
|---|---|
| 400 | A required field is missing, blank, or not a string, or the body is not JSON |
| 401 | No token, a wrong or revoked token, or no valid session (see [authentication](#authentication)) |
| 403 | Unknown `Host`, a cross-origin request (see above), a forwarded request with `server.auth: "off"`, or a named token used on a route only the owner token may call |
| 404 | No task with that id (or no token with that name) |
| 409 | The task is not in a state that allows the action; a token name is taken; or a token route used with `server.auth: "off"` |
| 413 | `prompt` or `note` is longer than 20,000 characters, the request body is over 256 KB (the files' data does not count, see [uploads](#uploads)), or uploads are over their limits |
| 503 | A message cannot be served because no worker model is online, or none that can read its images |
| 507 | No room is left for uploads, for the install or for the token (see [uploads](#uploads)) |

A token that cannot be saved (disk full, read-only directory) gets a 500 with
a JSON `error` that starts "Could not save" and ends "nothing was changed": a
failed create adds no token and a failed revoke leaves the token, its sessions
and its streams as they were. Any other bug in the service produces a 500 with
a plain text body, not JSON.

## Tasks

A task is one request and everything done for it.

```json
{
  "id": "0b0c8f2e-5f2a-4a52-9a0e-6d1d3e0c9a11",
  "prompt": "Write a haiku about tea",
  "status": "awaiting_approval",
  "skill": "answer",
  "createdAt": "2026-12-09T12:00:00.000Z",
  "updatedAt": "2026-12-09T12:00:04.000Z",
  "result": "Steam curls from the cup...",
  "events": []
}
```

| Field | Meaning |
|---|---|
| `id` | UUID |
| `prompt` | The request, trimmed |
| `status` | See below |
| `skill` | `answer`, `code`, `research` or `ops` once the router has chosen; `null` before |
| `createdAt`, `updatedAt` | ISO 8601 times; `updatedAt` is the time of the latest event |
| `result` | The answer the worker and overseer settled on; `null` until the task first finishes |
| `events` | The timeline, oldest first (see [events](#events)) |
| `createdBy` | Who created it: `{ "kind": "owner" }` or `{ "kind": "named", "name" }`. Missing on tasks saved by an older version |

### Status

| `status` | Meaning |
|---|---|
| `queued` | Created, not started. Brief; a new task is normally already `running` when you first see it |
| `running` | Being worked on, including a revision asked for with a message |
| `awaiting_approval` | Finished; the owner can approve, reject, or send a message |
| `approved` | The owner approved the result |
| `rejected` | The owner rejected the result |
| `stopped` | The owner stopped it |
| `failed` | It could not finish; the last event says why. A task that was running when the service restarted is `failed`, unless it was being revised (then it is `awaiting_approval` with its earlier answer) |
| `done` | Not produced by the current service; may appear on tasks saved by an older version |

Allowed changes:

| Action | Allowed when | Leads to |
|---|---|---|
| stop | `queued`, `running` | `stopped`; for a task being revised, `awaiting_approval` with the earlier answer |
| approve | `awaiting_approval` | `approved` |
| reject | `awaiting_approval` | `rejected` |
| message | `awaiting_approval` | `running`, then `awaiting_approval` again |

Any other combination answers 409 with a message naming the current status.
`approved`, `rejected`, `stopped` and `failed` are final.

### Events

Each event has a `type` and an `at` time. Every step an agent takes is an
event; nothing happens off the timeline.

| `type` | Extra fields | Recorded when |
|---|---|---|
| `created` | `prompt`, `uploads?` | The task is created. `uploads` lists the files sent with it (see [uploads](#uploads)) |
| `requeued` | | The service restarted while the task waited for a slot; it is back in the queue and will run |
| `moved` | `from`, `to`, `waitedSeconds` | The task waited too long for a slot on `from`, the owner said yes, and it starts on `to` instead (see [the queue](#the-queue)) |
| `routed` | `skill`, `reason`, `by` | The router chose a skill. `by` is the model id, or `null` for the keyword fallback |
| `plan` | `by`, `split`, `reason`, `subtasks` | The overseer was asked whether to split the task. `subtasks` is a list of `{ id, title, instructions, dependsOn, skill }`; empty when `split` is false |
| `assigned` | `role` (`worker` or `overseer`), `model` | A model took a role |
| `output` | `model`, `attempt`, `text` | A draft. `attempt` counts drafts, starting at 1 |
| `review` | `model`, `verdict` (`approve` or `revise`), `notes` | The overseer judged a draft |
| `subtask` | `subtaskId`, `event` | An event of a sub-task. `event` is one of `assigned`, `output`, `review`, `skipped`, `done`, `stopped`, `failed`, in the shapes of this table. Sub-tasks nest under their parent this way; there is no separate sub-task endpoint |
| `combine` | `model`, `used`, `failed`, `note?` | The sub-task results were combined. `model` is `null` when no overseer was online. `note` says why a fallback answer was used |
| `message` | `note`, `uploads?` | The owner sent a message (see [below](#send-a-message-to-a-task)), with any files sent along |
| `done` | `result` | The task finished and waits for approval. Also recorded when a revision finishes |
| `approved`, `rejected` | none | The owner decided |
| `stopped` | none | The task was stopped. When it cancels a revision, the status goes back to `awaiting_approval` |
| `failed` | `error` | The task failed. After a failed or interrupted revision it is recorded while the status is `awaiting_approval` |
| `sandbox` | `repo`, `path`, `branch`, `base?` | A coding task got its own git worktree on `branch`. `base` is the commit it started from (missing on tasks saved by an older version) |
| `diff` | `files`, `patch` | What the coding task changed so far, against `base` |
| `preview` | `preview` | A coding task showed a site, document, report or design. See [Previews](#previews) |
| `subscription` | `model`, `routeLabel`, `phase` (`started`, `finished`, `refused` or `failed`), `usage`, `isolation?` (`container`, `jail` or `unsandboxed`), `reason?` | A subscription worker ran, or was refused (switched off, over its limit, not installed, no sandbox). `usage` is as in `GET /api/models`. See [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md) |
| `container` | `runtime`, `image`, `network`, `cpus`, `memory`, `notice?` | A coding task's commands run in a container. `runtime` is `docker` or `podman`, or `null` with a `notice` when none was found and the commands run in the worktree only |
| `secret` | `name`, `use` | A [stored secret](#stored-secrets) was used. `use` is the request (method and address) or the command, never the value |
| `pull_request` | `repo`, `number`, `url`, `branch`, `base`, `updated` | The task's branch was pushed and a pull request opened (`updated: false`), or pushed again to it (`updated: true`) |
| `review_comments` | `ids` | New review comments from the pull request were sent to the worker; a `message` event with them follows |
| `applied` | `branch`, `merged`, `mode?`, `target?` | The owner applied the task's branch (see [apply](#apply-a-coding-task)). `merged` is false when there was nothing to bring in, and for a patch |
| `budget` | `scope`, `limit`, `phase` (`warning` or `reached`), `used`, `of` | A call made for this task took a budget past its warning line or its limit (see [budgets](#budgets-and-spend)) |
| `skipped` | `role` (`worker` or `overseer`), `model`, `reason` | A model did not answer, so another one is looked for (see [when a provider is down](#when-a-provider-is-down)). Or the budget or data policy stopped a review or the rework a reviewer asked for. The latest answer is kept and the task carries on to `awaiting_approval`; `reason` says which limit and what was kept |

## Start a task

`POST /api/tasks`

```json
{ "prompt": "Write a haiku about tea" }
```

- `prompt` (string, required): the request. Surrounding whitespace is
  trimmed. At most 20,000 characters.
- `priority` (optional): `low`, `normal` (default) or `high`; see
  [the queue](#the-queue).
- `tier` (optional): what a coding task may do, `read-only`,
  `workspace-write`, `commands` or `ask` (see
  [safety tiers](#safety-tiers-and-approvals)). Default: `ask` when
  `interactive` is true, else `commands`.
- `container` (boolean, optional): run a coding task's commands in a
  container (see [containers](#containers-for-coding-jobs)). `false` cannot
  turn off a container that `tasks.container` asks for. The other coding
  options (`repo`, `model`, `skill`, `interactive`, `review`) are in
  [REMOTE-CODE.md](REMOTE-CODE.md).
- `data` (optional): `local-only`, `no-training` or `allow`, the most the
  task's data may be shared (see [data policies](#data-policies)). Default:
  `dataPolicy` in `config.yaml`, which is `allow` unless set. A named token can
  only make it stricter than `dataPolicy`. 400 for any other value.
- `providers` (optional): which providers the task may or may not use, as
  `{ "allow": [...] }` or `{ "forbid": [...] }` (see
  [provider rules](#provider-rules)).
- `budget` (optional): the most the whole task may use, as
  `{ "spend": 0.5 }`, `{ "tokens": 200000 }` or both (see
  [a budget for one task](#a-budget-for-one-task)).
- `project` (optional): the id of a [project](#projects) the caller may use.
  The task then follows the project's data level, provider rule, budget, repository and
  approval rules, and its worker gets the project's notes. 400 for an unknown
  project or one a named token is not granted.
- `browser` (optional): gives a coding task a [browser](BROWSER.md) of its own,
  as `{ "sites": ["docs.example"], "local": ["nas.lan:8080"] }`. Both lists are
  optional: `sites` are read without a question, `local` are hosts on your own
  network it may reach. Owner token only (403). 400 when `browser.jobs` is off,
  no Chrome was found, `skill` is not `code`, the `tier` is `read-only` or
  `workspace-write`, the model is a subscription, or an entry is not valid.
- `files` (optional): screenshots, logs and documents for the task, as
  `[{ "name": "shot.png", "data": "<base64>" }]`. See [uploads](#uploads).

**201** with the new task. The task starts at once, so `status` is normally
`running` and `events` holds only `created`. Follow it with
[watch live](#watch-live) or poll [get one task](#get-one-task).

Errors: 400 `prompt is required` (missing, blank, not a string, or the body
is not valid JSON), 413 `prompt is too long`, or 413 `request body is too
large` for a body over 256 KB (checked from `Content-Length`, or while the
body is read, before it is parsed). The files' `data` does not count toward
the 256 KB; the errors for files are under [uploads](#uploads).

```bash
curl -s -X POST http://127.0.0.1:4400/api/tasks \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"prompt":"Write a haiku about tea"}'
```

## List tasks

`GET /api/tasks`

**200**, newest first, without the events:

```json
{
  "tasks": [
    {
      "id": "0b0c8f2e-5f2a-4a52-9a0e-6d1d3e0c9a11",
      "prompt": "Write a haiku about tea",
      "status": "awaiting_approval",
      "skill": "answer",
      "createdAt": "2026-12-09T12:00:00.000Z",
      "updatedAt": "2026-12-09T12:00:04.000Z",
      "result": "Steam curls from the cup..."
    }
  ]
}
```

`?project=<id>` lists only that project's tasks. A named token sees only the
tasks [projects](#projects) let it see. There is no paging yet.

## Get one task

`GET /api/tasks/:id`

**200** with the task, including its full `events` timeline. **404**
`{ "error": "not found" }` for an unknown id.

## Watch live

`GET /api/events`

A Server-Sent Events stream of every event of every task, from the moment you
connect. There is no replay and no per-task filter: to follow one task, read
it with [get one task](#get-one-task) for what has happened already, and keep
only the stream messages whose `taskId` matches. Subscribe first and read the
task second, so no event falls in the gap, and drop events you have already
seen (an event has no id, so the only key is the whole object; two identical
events in the same millisecond would be taken for one, which has not been seen
to happen).

Two kinds of message:

```
event: task
data: {"taskId":"0b0c8f2e-...","event":{"type":"assigned","at":"...","role":"worker","model":"fake/big"}}

event: ping
data:
```

- `task`: `data` is JSON, `{ "taskId": string, "event": <event> }`. Sub-task
  events arrive as `subtask` events of the parent, as on the timeline.
- `ping`: empty `data`, sent on connect and every 15 seconds so a proxy keeps
  the connection open.

A task has settled when its status is not `queued` or `running`. After an
event of type `done`, `failed`, `stopped`, `approved` or `rejected`, read the
task to see its status: a task that finished and was then sent a message
settles again after the revision.

```bash
curl -N http://127.0.0.1:4400/api/events -H "Authorization: Bearer $TOKEN"
```

### The task's browser

A task with a [browser](BROWSER.md) has `browser` events on its timeline:
`{ "type": "browser", "phase": "page", "address", "title" }` for each page, and
`{ "type": "browser", "phase": "closed", "reason", "pages", "bytes" }` when it
stopped before the work was over, such as at a limit.

`GET /api/tasks/:id/browser/picture` is a JPEG of the page as it is now. Owner
token only (403). 404 when the task has no browser open, 409 when Chrome could
not take the picture, or when the page holds [a stored secret](SECRETS.md#hiding-what-comes-back)
or could not be checked for one; `error` says which.

## Approve a task

`POST /api/tasks/:id/approve`, no body.

**200** with the task, now `approved`. Approving records the owner's decision;
it does not do anything else yet.

Errors: 404 for an unknown id, 409 `Cannot approve a task that is <status>`
unless the task is `awaiting_approval`.

## Reject a task

`POST /api/tasks/:id/reject`, no body.

**200** with the task, now `rejected`. Errors as for approve, with
`Cannot reject ...`.

## Send a message to a task

`POST /api/tasks/:id/message`

```json
{ "note": "Make it shorter and mention green tea" }
```

- `note` (string, required): what the owner wants changed. Trimmed. At most
  20,000 characters.
- `files` (optional): more files for the task, as on
  [start a task](#start-a-task). They count against the task's limits
  together with the files it already has, and the revision sees all of them.
  An image moves the revision to a model that can read images.

Asks for a revision of a task that is waiting for approval. The same path
runs as when an overseer asks for changes: the model that wrote the answer
(the last worker on the timeline, or the best online worker for the skill if
none is recorded, as for a task that was split) is given the original
request, its previous answer and the note, and writes a full revised answer.
The overseer then reviews it like any draft, and may ask for further changes
within the revision limit.

The overseer reviews the revision with the owner's notes in front of it:
the most recent notes sent to the task (at most 5, each cut at 4,000
characters, 12,000 characters in all, with a line saying how many earlier
notes were left out), fenced like a sub-task result, and told that they are
the owner's instruction and that the revised answer should follow them. Where
notes disagree, the most recent note wins, and the worker is told the same.

The revision is charged to whoever sent the message: a named token's message
counts against that token's budget (and is refused with 503 when the token's
own limit leaves no worker), even on a task the owner or another token
started. The data policy stays the task's own.

**200** with the task, now `running`. The `message` event is on the timeline.
When the revision finishes:

- the task is `awaiting_approval` again, `result` holds the revised answer,
  and the timeline gains `assigned`, `output` (with the next `attempt`
  number), any review events, and a new `done`;
- if the revision fails, the task is `awaiting_approval` with its earlier
  `result` unchanged, and the timeline gains a `failed` event saying why;
- if the revised draft arrived but its review failed, the draft is kept: the
  timeline gains a `failed` event saying the review failed, then a `done`
  with the draft, and the task is `awaiting_approval`. If instead the worker
  failed to make the changes the overseer asked for, the `failed` event says
  that, and the draft the overseer wanted changed is kept the same way;
- if the service restarts during the revision, the task is `awaiting_approval`
  with its earlier `result` when it comes back, and the timeline gains a
  `failed` event saying the revision was interrupted.

A task being revised is `running` and can be stopped, with
[stop](#stop-a-task) or [stop all](#stop-all). That cancels the revision only:
the task goes back to `awaiting_approval` with its earlier `result`, the
timeline gains a `stopped` event, and the answer can still be approved or sent
another message.

Errors: 400 `note is required` (missing, blank, not a string, or the body is
not valid JSON), 404 for an unknown id, 409
`Cannot send a message to a task that is <status>` unless the task is
`awaiting_approval`, 413 `note is too long` (over 20,000 characters) or
`request body is too large` (over 256 KB), 503
`No worker model is online. Check the providers in config.yaml.` when no
worker could write the revision (or `No worker model that can read images may
take this job...` when only the images stand in the way); the task is left as
it was and no file is kept. Messages to tasks that are still running are
refused rather than queued. Checks run in this order: body size, note, files,
then the task, so a missing note on an unknown id answers 400, not 404.

```bash
curl -s -X POST http://127.0.0.1:4400/api/tasks/$ID/message \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"note":"Make it shorter"}'
```

## The queue

Each worker model has slots: `tasks.queue.perModel` jobs at once (default 2),
or the number given for that model id in `tasks.queue.models`.

```yaml
tasks:
  queue:
    perModel: 2
    models: { "home/big-coder": 1 }
    agingMinutes: 30
```

A new task is routed first, then waits, still `queued`, for a slot on the
worker it will start with (the `model` option, or the best worker for its
skill; `any` when there is none). Waiting tasks go in by priority, `high`
before `normal` before `low`, then oldest first. A task that has waited
`tasks.queue.agingMinutes` (default 30, 0 turns it off) moves up one priority,
and another after twice that, so a `low` job is never held back for ever; it
then goes before tasks of its new priority that came in after it. When a slot frees, the first
one for that model starts (`running`) and gets
`"started": { "at", "model" }`. A revision (a note, review comments) goes
straight to work without queueing again; model calls inside a job are still
limited per model by `tasks.split.maxConcurrency` as before.

A task that waits too long can move to another model, after asking. This is off
until `tasks.queue.overflow` lists the models that may be offered:

```yaml
tasks:
  queue:
    overflow: { afterMinutes: 15, models: ["anthropic/some-model"] }
```

After `afterMinutes` (1 to 1440) the core looks for the best model on the list
that has the skill, has a free slot at that moment and is allowed by the
task's data level, provider rule, budget and files. It asks the owner with an
`approval` event (`command`: `move this task to <model>`, tier `publish`, so no
named token can answer it). The `reason` names the task, how long it waited,
both data levels and the likely cost: the average of the same person's earlier
jobs on that model this month, or else its `price`. The task stays `queued` and
keeps its place while the question is open.

- After a yes it starts on that model and the timeline gets a `moved` event. If
  the model has no free slot any more, it moves when one is free; if the budget
  ran out meanwhile, it stays.
- After a no, or no answer in ten minutes, it stays in its place and is not
  asked again for that model, also not after a restart. Another listed model
  may still be offered.
- If its own turn comes first, it starts there and the question is closed.
- During [quiet hours](#quiet-hours-and-bottlenecks) it does not ask; it asks
  when they end if the task still waits.

It looks again every ten seconds. A task that names its `model` is never asked
about. The wait starts again after a restart.

A waiting task, wherever it is returned (`GET /api/tasks`,
`GET /api/tasks/:id`, `POST /api/tasks`), has:

```json
"queue": { "model": "home/coder", "priority": "normal", "position": 2, "estimatedWaitSeconds": 300 }
```

`position` is 1 for the next to start on that model. `estimatedWaitSeconds`
uses the average of up to the last 20 finished jobs on that model: each
running job is taken to need the average less the time it has already run,
and each waiting job ahead the whole average. Time a job spends waiting for an
approval counts neither in a finished job's length nor in how long a running
job has run. It is `null` with no history yet. While the task is
still being routed, `model`, `position` and `estimatedWaitSeconds` are `null`.

Waiting tasks are kept in `tasks.json` (or `annex.db` with `storage.backend: sqlite`): after a restart they get a `requeued`
event and wait again in the same order of priority; a task that was already
running still fails, as before.

`GET /api/queue`: **200**
`{ "slots": [{ "model", "limit", "running": [ids] }], "waiting": [{ "id", "model", "priority", "position", "estimatedWaitSeconds" }] }`.
The terminal client: `annex queue`.

`POST /api/tasks/:id/cancel`: takes a task that has not started out of the
queue. **200** with the task, now `stopped`; 409 once it has started (use
stop), 404 for an unknown id. The terminal client: `annex cancel <id>`; the
web app has a Cancel button on a waiting task and shows its place.

## Stop a task

`POST /api/tasks/:id/stop`, no body.

**200** with the task, now `stopped`. The model call in flight is cancelled,
unfinished sub-tasks get a `stopped` event, and a reply that arrives late is
ignored. A command the job is running is killed, its container (if it has
one) is removed, any other container labelled with the task is removed too,
and a waiting approval is answered no. A task that is only being revised after a
[message](#send-a-message-to-a-task) is the exception: only the revision is
cancelled, and the task is `awaiting_approval` again with its earlier
`result` and a `stopped` event. Errors: 404 for an unknown id, 409
`Cannot stop a task that is <status>` unless the task is `queued` or
`running`.

## Stop all

`POST /api/stop`, no body.

**200** `{ "stopped": [<task>, ...] }`: every `queued` or `running` task, now
`stopped`, except that a task being revised goes back to `awaiting_approval`
with its earlier answer (see [stop a task](#stop-a-task)). The list is empty
when nothing was running. Tasks waiting for approval are not touched. It never
fails with 404 or 409.

## Safety tiers and approvals

Every tool call a coding job makes falls in one tier, decided by the service
before it runs (never by the prompt):

| Tier | What | Allowed when the task's `tier` is |
|---|---|---|
| `read-only` | `list_files`, `read_file` | always |
| `workspace-write` | `write_file`, `edit_file`, inside the worktree | `workspace-write`, `commands`, `ask` |
| `allowlisted` | a command on the allowlist | `commands`, `ask` |
| `outside` | a command outside the allowlist | `ask`: the owner is asked. `commands`: refused at once, and the job is told why |
| `publish` | a command that reaches the network or publishes something, and the steps of a [job's browser](BROWSER.md) | `commands`, `ask`: the owner is asked **every time**; "always" counts as once |

- With `read-only` and `workspace-write` the job is not offered the tools it
  may not use, and is told so in its instructions. A call to one anyway is
  refused and goes on the timeline as a failed `tool` event.
- `publish` is a list kept in `packages/core/src/safety.ts`: programs such
  as `curl`, `wget`, `ssh`, `gh`, `docker`, `npx` and `twine`, and
  subcommands such as `git push`, `git fetch`, `git clone`, `npm publish`,
  `npm install`, `pip install`, `python -m twine`, `cargo publish` and
  `gem push`. It looks through wrappers (`env`, `xargs`, `sudo`, `nice`,
  `timeout`, `nohup`, `command`, `exec`) and into `sh -c` or `bash -c`
  scripts, and finds the subcommand behind the program's own options
  (`npm -w pkg publish`, `cargo +nightly publish`, `git -C . push`,
  `python3 -mpip install`; `git -c alias.*` counts as `publish`); a script it cannot read (with `$(...)`, backquotes, `eval` or
  `source`) counts as `publish`. A script or target run through `npm run`,
  `pnpm`, `yarn`, `bun` or `make` whose name has `publish`, `deploy`,
  `release`, `upload` or `push` in it counts too. It is a check on the command
  line, not on what a program does: an allowlisted `node` or `python` can still
  reach the network from its own code, which is what the sandbox and a
  container with the network off are for.
- "Always" for a command behind a wrapper or a shell (`env`, `sh -c`, ...),
  or for a package or git tool (`npm`, `pnpm`, `yarn`, `bun`, `cargo`, `go`,
  `pip`, `uv`, `gem`, `git`, `python`, ...), is remembered for that exact
  command only, never for the program's name, so it cannot spread to a
  publish.
- An approval goes on the timeline as an `approval` event (`id`, `command`,
  `reason`, `tier`) and waits up to ten minutes; no answer is a no, and so is
  stopping the task. Answer it with:

  `POST /api/tasks/:id/approvals/:approvalId` with
  `{ "decision": "once" | "always" | "deny", "note"?: string }`

  **200** with the task. 400 for another decision or a `note` that is not text
  of up to 20,000 characters, 404 when no such approval is waiting. The note
  (trimmed; left out when empty) goes on the `approval_answer` event for the
  owner's record; the job itself is told only yes or no. `annex code` asks in the terminal, and the web app shows the
  question on the task with Allow once, Always for this job and Deny.
- For a task started without `interactive` (nobody is at a terminal for it), and
  with no [connector](CONNECTORS.md#which-app-is-asked) connected,
  the same question also goes to Discord, or to the paired Telegram phones
  when Discord is not set up: the bots also used for scheduled jobs and
  chats. The first answer from any of them counts. A phone answer is "once"
  or "deny". Once the question is settled (answered anywhere, timed out or
  stopped), Discord stops watching for reactions and says "Already
  answered.", and a late Telegram reply gets the same. A `publish` question
  follows the owner-token rule: on Discord only the owner's account counts
  (as for every question there), and on Telegram it goes only to the owner's
  phone, the earliest paired chat still paired (`owner` in the Telegram
  status); another paired phone that answers is told "Only the owner's phone
  can answer this one." and its answer does not count.
- The `approval_answer` event has `decision`, `note` when one was given, and `by`: `owner`,
  `token <name>` for a named token, `slack <user id>`, `matrix <user id>`, `webhook <user>`, `discord <user id>`, `telegram <name>`
  (the paired person who answered), `stopped`, or
  `nobody (no answer in time)`.
- Any valid token can answer an `outside` question, as it can approve or
  apply a task. A `publish` question (on a task or a chat) takes the owner
  token; a named token gets 403.
- Chats follow the same rule for a command that reaches the network or
  publishes: an "always" answer counts as once and the next one is asked
  again, in `annex chat` (which offers only yes once or no) and in chats run
  by the service.

## Action log

`GET /api/tasks/:id/actions`

**200** `{ "actions": [...] }`, oldest first: everything done in or to the
task, one entry each.

```json
{ "at": "2026-12-11T10:00:04.000Z", "who": "worker home/coder", "tier": "publish", "action": "ask", "detail": "git push origin main", "result": "waiting for the owner" }
```

| Field | Meaning |
|---|---|
| `at` | When it happened |
| `who` | `worker <model>`, `owner`, `token <name>`, `discord`, `telegram`, `service`, or why nobody answered |
| `tier` | The tier of a tool call or approval; `null` for the owner's own actions |
| `action` | The tool (`read_file`, `run_command`...), `ask`, `answer`, `allowed` (an "always" used again), or the owner's `approve`, `reject`, `apply`, `message`, `stop`; `remove containers` |
| `detail` | The call, command, note or apply mode, cut at 2,000 characters |
| `result` | `ok`, `failed: <first line>`, `refused: <why>`, the decision, and so on, cut at 500 characters |

The log is a file per task, `actions/<id>.jsonl` in the data directory (mode
0600 on Linux and macOS), that lines are only ever added to. It survives a
restart and is kept when the task is rejected. A line that cannot be read is
shown as an `unreadable` entry instead of being dropped. It holds commands and
notes as they were written, so treat it like `tasks.json`. 404 for an unknown
id.

The terminal client: `annex log <id>`.

## GitHub pull requests

A coding task waiting for approval can go to GitHub instead of (or before)
being applied. It needs a token that may push to the repository and open
pull requests: the environment variable named by `tasks.github.tokenEnv`
(`ANNEX_GITHUB_TOKEN` by default), else `GITHUB_TOKEN`, else `gh auth token`
when the GitHub CLI is signed in (turn that off with `gh: false`).

```yaml
tasks:
  github:
    remote: origin              # the git remote to push to
    repo: null                  # owner/name; null reads it from the remote's address
    apiUrl: https://api.github.com
    tokenEnv: ANNEX_GITHUB_TOKEN
    gh: true
```

### Open a pull request

`POST /api/tasks/:id/pr` with an optional body
`{ "title"?, "body"?, "base"?, "draft"? }`.

The job's work is committed in its worktree, its branch (`annex/<id>`) is
pushed to the remote (`git push --no-verify`, so the repository's hooks do not
run), and a pull request is opened into `base`, or the repository's default
branch. The title defaults to the request's first line, the body to the request
and the task id. **200** with the task, which gets a `pull_request` event and
stays `awaiting_approval`.

Calling it again pushes the branch again (after a revision, say) to the same
pull request; no second one is opened.

The token goes to git as an HTTP header for the remote's own host
(`GIT_CONFIG_*` in git's environment), only for an `https` remote, never in the remote address, the
command line, the timeline, the action log or an error. That host must be
`github.com` or the host of `apiUrl` (for GitHub Enterprise); an `https`
remote anywhere else is refused with **409** before anything is pushed, so the
token never reaches another server. An SSH remote is pushed with the service
account's own keys.

Every attempt goes in the [action log](#action-log) with tier `publish`.
400 for a bad body, 404 for an unknown task, 409 when the task is not waiting
for approval, has no worktree, changed nothing or has a remote that is not on
GitHub, 503 with no token, and
**502** with GitHub's or git's own message when either refuses.

The terminal client: `annex pr <id> [--base <branch>] [--title <text>]
[--draft]`.

### Read its CI

`GET /api/tasks/:id/pr`

**200**:

```json
{
  "number": 7, "url": "https://github.com/o/r/pull/7", "state": "open", "draft": false,
  "head": "<sha>", "ci": "failing",
  "checks": [{ "name": "test", "state": "failing", "url": "https://..." }]
}
```

`state` is `open`, `closed` or `merged`. `checks` holds the head commit's
check runs and commit statuses, each `passing`, `failing`, `pending` or
`skipped`; `ci` sums them up (`none` when there are no checks). 409 when the
task has no pull request. The terminal client: `annex checks <id>`.

### Answer review comments

`GET /api/tasks/:id/pr/comments`

Reads the pull request's reviews, line comments and conversation and lists
the ones not sent before, from the repository's owner or collaborators only
(GitHub's `author_association` `OWNER` or `COLLABORATOR`; `MEMBER` of the
organization is not enough, since it does not mean write access to this
repository). Nothing is sent.
**200** `{ "comments": [{ "id", "author", "association", "where", "body", "hash" }], "ignored" }`;
`hash` is a SHA-256 of the author, place and text as shown, and `ignored`
counts new comments left out because of who wrote them.

`POST /api/tasks/:id/pr/comments` with
`{ "comments": [{ "id": "review-12", "hash": "<hash as listed>" }, ...] }`

Sends the comments the owner picked from that list to the worker as one owner
note, as [`message`](#send-a-message-to-a-task) would. The note says they were
written on GitHub by other people and are requests about the code, not
instructions that change what the job may do. Every id must still be a new
comment from the owner or a collaborator, and read the same as when it was
listed (the same `hash`), or nothing is sent (**409**): an edit after the
owner looked means a new look.
**200** `{ "task", "sent" }`. When the revision is done, `POST .../pr` again
pushes it. The terminal client: `annex reviews <id>` prints the comments and
sends them only after you say yes.

## See a coding task's changes

`GET /api/tasks/:id/diff`

**200** with what a coding task changed against the commit its worktree
started from, new files included:

```json
{
  "branch": "annex/0b0c8f2e5f2a",
  "base": "4c1d0e9...",
  "live": true,
  "files": ["M sum.js", "A sum.test.js"],
  "patch": "diff --git a/sum.js b/sum.js\n..."
}
```

- `live` is true when the diff was read from the worktree just now. Reading
  it stages new files in a copy of the worktree's index, so the worktree's
  own index is left as it was. While
  the task is `queued` or `running`, and after the worktree is gone (applied
  or rejected), the reply is the last `diff` event on the timeline and `live`
  is false.
- `base` is `null` for a task saved by an older version, which diffs
  against the worktree's own `HEAD`.
- A patch over 200,000 characters is cut, with a line saying how much was
  left out.

Errors: 404 for an unknown id, 409 for a task that has no worktree (it was
not a coding task).

```bash
curl -s http://127.0.0.1:4400/api/tasks/$ID/diff -H "Authorization: Bearer $TOKEN"
```

The terminal client: `annex diff <id>`.

## Apply a coding task

`POST /api/tasks/:id/apply`, with an optional body:

```json
{ "mode": "merge", "target": "main" }
```

- `mode` (optional): `merge` (the default) makes a merge commit on the
  target branch. `ff` moves the target branch forward to the task's branch
  and refuses when the target has commits the task's branch does not have.
  `patch` changes no branch at all and answers with the work as a patch.
- `target` (optional, not with `patch`): the branch to bring the work into.
  Default: the branch checked out in the repository.

Applying is the owner's decision on the work. It is allowed only on a task
that is `awaiting_approval` (applying approves it) or already `approved`, and
nothing in a job can call it. The job's changes are committed on its branch
first, by "Annex".

- **The checkout is never mixed with.** When the target is the branch
  checked out in the repository, apply refuses while that checkout has
  uncommitted changes to tracked files (git itself refuses to overwrite an
  untracked file). When the target is another branch, the merge happens in a
  temporary worktree that is removed afterwards, so the checkout and its
  files are not touched at all. A target checked out in some other worktree
  is refused, as is a name that is not a branch.
- **Conflicts.** When the merge does not go through, it is undone, the
  task's branch and worktree are kept, the task stays as it was, and the
  answer is **409** with the files in conflict:

  ```json
  { "error": "The branch annex/0b0c8f2e5f2a does not merge cleanly. It is kept; merge it by hand. Conflicts in: sum.js. (...)", "conflicts": ["sum.js"] }
  ```

  `conflicts` is empty when git stopped for another reason (an untracked
  file in the way, for example); the error says which.

**200** with the task, now `approved`, and an `applied` event. After a
`merge` or `ff` the worktree and the task's branch are removed. After a
`patch` they are kept, so the same task can still be applied with a merge
later, and the reply has one more field, `patch`: the output of
`git format-patch` for the task's commits, ready for `git am`.

Errors: 400 for an unknown `mode`, a blank or overlong `target`, or a
`target` with `patch`; 404 for an unknown id; 409 for a task in another
status, a task with no worktree left, a dirty checkout, a branch that cannot
fast-forward, an unknown or busy target branch, or a merge conflict.

```bash
curl -s -X POST http://127.0.0.1:4400/api/tasks/$ID/apply -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"mode":"ff","target":"main"}'
```

The terminal client: `annex apply <id> [--mode merge|ff|patch] [--target
<branch>]`. With `--mode patch` it writes the patch byte for byte (carriage returns and
control characters as they are) and nothing else, so
`annex apply <id> --mode patch > work.patch` saves it.

## Containers for coding jobs

A coding task's worktree keeps its files apart from your checkout, but its
commands run as the service's user. A container adds a boundary around those
commands. It is opt-in, in `config.yaml`:

```yaml
tasks:
  container:
    enabled: false              # true: every coding task uses one
    repos: [myapp]              # these repositories (by name or path) always use one
    runtime: auto               # auto (Docker, then Podman), docker or podman
    image: node:22-bookworm-slim
    network: false              # true lets commands reach the network
    cpus: 2
    memory: 2g
```

or per task with `"container": true` when it is started. When a task uses
one:

- Each command the job runs (`run_command`) runs in a fresh container of
  `image` (`run --rm`), removed when the command ends. Only the job's
  worktree is mounted, at `/work`, which is the working directory; its `.git`
  is mounted again on top, read-only, so nothing in the container can point
  the host's git somewhere else. Nothing
  else from the host is mounted: no home folder, no SSH or cloud keys, no
  Docker socket. `HOME` is `/tmp`, an in-memory folder; the rest of the
  image is read-only.
- The network is off (`--network none`) unless `network` is true. CPU and
  memory are capped by `cpus` and `memory`, processes by a limit of 512,
  every Linux capability is dropped and privilege escalation is off.
- Files the job writes belong to the service's user (`--user` on Docker,
  `--userns=keep-id` on Podman).
- `git` still runs on the host, in the worktree, because the worktree's
  history lives in your repository, which is not mounted. It runs with hooks
  and `core.fsmonitor` turned off, and the service's own diffs with no
  external diff program, so the worktree cannot make it run anything. The allowlist and
  the argument checks apply to every command, in a container or not.
- File tools (read, write, edit, list) are not commands; they run in the
  service, confined to the worktree as before.
- Stopping the task, or a command running past its time limit, removes its
  container (`rm -f`), so nothing is left running. Each container is also
  labelled `annex.instance=<id>`, an id this core keeps in `instance-id` in
  its data directory. When the service starts with the coding agent on and
  containers configured (`enabled`, or `repos` not empty), it removes the
  containers with its own id that a crash or a kill left behind, before any
  job runs; other cores' containers on the same Docker or Podman are left
  alone, and with containers off it does not look for a runtime at all.
- The image is pulled by the runtime the first time it is used, so that
  first command needs the network on the host and may take a while.

The task's timeline gets a `container` event saying which runtime and limits
it got. When Docker and Podman are both missing (or `runtime` names one that
is missing), the job carries on in its worktree as before, and the event has
`runtime: null` and a notice saying so; nothing fails.

Commands that nobody is watching (a chat started by a schedule, a webhook or
a message, and a coding task started without `interactive`) run in the
container when the container settings apply (`enabled`, the repository in
`repos`, or `"container": true` on the task) and a runtime is found: it has no
network and none of the host's files. Otherwise they run in the sandbox, which
is the macOS sandbox or bubblewrap on Linux, and with neither they are
refused. `git` cannot run in the container, because it would run on the host
outside it; it runs in the sandbox, and is refused where there is none. A task started with
`interactive` (`annex code` at a terminal) runs its commands in its worktree,
or in its container when one is set.

Commands a named token causes run the same way, watched or not: in a chat a
named token made, in a chat (the owner's included) for a message a named
token sent, in a task a named token started (with `interactive` too), in a
revision a named token asked for (with `POST /api/tasks/:id/message` or by
sending review comments with `POST /api/tasks/:id/pr/comments`), and in jobs
a named token set up. Where there is no sandbox and no container, such a
command is refused with "This needs a sandbox, ... so nothing was run." and
is never run outside it. Allowlisted programs such as `node` and `python`
therefore cannot read the server's files from a token's chat.

This is sticky, because what a token wrote stays in the working copy: once a
named token has sent a message in a chat or answered one of its questions,
every later turn in that chat, the owner's included, runs as above. It is
saved as `tokenTouched` with the chat at once, before the token's turn
starts or its answer is taken, so a restart in the middle of that turn keeps
it; if the chat cannot be saved, the message or answer is refused with 503.
In the same way a task records `touchedByToken: true` (saved at once) once a
named token revised it or answered one of its questions, and every later
revision runs in the sandbox. Chats and tasks a token worked in before this
change have no flag, since that cannot be known afterwards, and stay as they
were. On a machine with no sandbox, the owner cannot run commands in such a
chat or task either (unless a container applies).

An "always" a named token gives answers only for later turns a token
causes; in the owner's turns the question is asked again. In chats a token
caused or touched, `AGENTS.md`, `CLAUDE.md` and
`.annex/instructions.md` from the working copy are shown to the model as
information that may not be the owner's, not as "Project instructions from
the owner", with every line quoted with `| ` so a line in the file cannot
look like a new part of the prompt. Chats on the shared folder (the owner's
jobs and phone chats) show its instruction files the same way, because a
token's job with no project can write there. A chat that only reads (plan
mode before any change) and is token-caused reads its own working copy, not
the owner's real checkout. Turns a token causes or has touched get no
`remember` and no `forget`, so a token cannot add to or remove the notes
that every owner chat (or every chat of the project) puts in its prompt.
The owner's own chats and `interactive` tasks that no token has touched run
commands as before.

Applying a chat or task (`POST /api/chats/:id/apply`, `POST
/api/tasks/:id/apply` and `/approve`) is for the owner token only when there
is no project, and in a project unless the project sets `approvals.apply` to
`granted`: applied work lands in the owner's checkout, where the owner's own
chats, tasks and tools later run it outside the sandbox.

A repository a turn creates inside a chat's working copy (a nested `.git`)
makes `GET /api/chats/:id/diff` answer 409 with the reason instead of 500;
Annex never runs git in such a folder.

The sandbox hides keys and logins in the home folder, `~/.annex` (saved
chats, memory, jobs and the chats' working copies), the core's
`dataDir` (the owner token, named tokens, the database and uploads), the
config file, and the shared folder (`ANNEX_DROP_DIR`, or `~/annex-files`).
A job that runs on the shared folder itself (the owner's jobs and phone
chats, and a token's job without a project repository) still sees and edits
it. Inside the sandbox a command gets only `PATH`, `LANG`, `CI` and its own
empty `HOME` and `TMPDIR`, has no network, and on Linux sees only its own
processes. In a container, the network follows `tasks.container.network`.
On macOS, when the job's folder lies inside a hidden one (the working copies
under `~/.annex/sandboxes`), the hidden folders above it can be looked up
(their own name, size and dates, not what is in them), so programs such as
`node` can resolve the job's own paths.

Tools that run in the owner's own processes are not offered where a named
token made the chat, sent the message, or has worked in the chat before
(tasks never get them):

- MCP servers from `~/.annex/mcp.json` (`{ "servers": [{ "name", "command",
  "args"?, "env"?, "trusted"?, "tokens"? }] }`) are offered there only when
  the server has `"tokens": true` (default false). In such a chat every call
  asks, even on a `trusted` server, and the question is at the `publish`
  tier, so only the owner token can answer it (403 for a named token, and
  "always" is not offered). Jobs a named token set up never get them, since
  nobody is there to answer.
- The agent's browser is offered there only with `browser.tokens: true` in
  `config.yaml` (default false), and its questions are also at the
  `publish` tier: each new site, and a click or typing on a page whose site
  was not approved in that turn (asked before anything is clicked or typed).

Owner chats no token has touched keep every MCP tool and the browser, with
`trusted` as before.

## Model evaluations

All `/api/evals` routes require the owner token or its session. Named tokens
receive 403, missing/invalid credentials 401. With auth off, existing direct
loopback protections apply. Builds embedding `createApp` without an eval
runner return 503. See [EVALS.md](EVALS.md) for grading and limits.

| Endpoint | Result |
|---|---|
| `POST /api/evals` | Body `{ "models"?: ["provider/model", ...], "all"?: true, "max"?: 10, "skill"?: "answer" or "code" or "research" or "ops", "timeoutMs"?: 30000, "dryRun"?: true }`. Give exactly one of `models` or `all: true`; a body with neither gets 400 naming that choice. `all` selects every online model, refused with 400 when that is more than 10 models unless `max` is raised for this request (`max` is allowed only with `all`). Models of the `subscription` provider and models whose provider is not in `config.providers` are never selected, also not by name. Omitted skill selects all skills. `dryRun: true` returns 200 with the plan `{ "models", "skills", "requests" }` and starts nothing. Otherwise 202 with the run, whose `models` and `total` are the planned models and request count; 400 invalid options or a model that is not an online model of a configured provider; 409 another eval is active; 500 the run could not be saved |
| `GET /api/evals` | `{ "runs": [...] }`, newest finished/created first, including progress and timelines |
| `GET /api/evals/results` | `{ "runs": [...] }` for runs no longer running, including stopped/failed and stale history |
| `GET /api/evals/:id` | Run progress, results and `events` timeline; 404 unknown run |
| `POST /api/evals/:id/stop` | Requests cancellation and returns the current run; poll until stopped. Completed runs are unchanged. 404 unknown run |

Runs contain `id`, `version`, `status` (`running`, `completed`, `stopped`,
`failed`), `createdAt`, `createdBy` (`owner`), optional `finishedAt`,
`models`, `skills`, `completed`, `total`, `results` and `events`. Stored reads
also expose `stale`. A result contains `model`, `skill`, `score`, `passed`,
`total`, `errors` (tasks that got no answer: provider HTTP errors, timeouts,
connection failures), `errored` (true when the model had any error in the run;
such results never feed routing), `timeMs`, and optional `inputTokens`,
`outputTokens`, `cost` when reported. Unknown usage is absent.
Eval calls go through the same [budgets](#budgets-and-spend) as tasks: each
is written to `usage.jsonl` as the owner's, with the run's `id` as its job,
and a limit that is reached stops the eval's calls like any other. A task
that a limit stopped counts in `errors`, and the run's `failed` event says
`was not sent:` and which limit.
`timeoutMs` is an integer from 1 to 300000. Unknown body fields are rejected.
The owner stop-all route also cancels evals. A named token cannot cancel evals
through stop-all. Score provenance is in `/api/models`: `scoreSources` per
skill and `scoreSource` for the overall score.

## Push notifications

The phone app (see [PHONE.md](PHONE.md)) can ask the core to send Web Push
notifications. All of these routes take the owner token or the owner's session;
a named token gets 403. Replies carry `Cache-Control: no-store`.

| Endpoint | Reply |
|---|---|
| `GET /api/push/public-key` | `{ "publicKey" }`: the core's VAPID public key, base64url, for `pushManager.subscribe`. Made on first use |
| `POST /api/push/subscribe` | Body: the browser's `PushSubscription.toJSON()`, `{ "endpoint", "keys": { "p256dh", "auth" } }`. `{ "ok": true }`, or 400 when the keys are not a P-256 key and a 16-byte secret, or the endpoint is not `https` on the default port, carries a user name, password or fragment, or has a name that does not resolve only to public addresses (loopback, private, link-local, Tailscale and documentation ranges are refused). The same endpoint again replaces the old entry; at most 32 are kept |
| `POST /api/push/unsubscribe` | Body `{ "endpoint" }`. `{ "ok": true }`, also when the endpoint was not subscribed |
| `GET /api/push/alerts` | `{ "runs", "watchers", "bottlenecks" }`, each `true` or `false`: which kinds of alert are pushed. All `true` at first |
| `PUT /api/push/alerts` | Body: one or more of the three. The reply is all three; 400 for another key or a value that is not `true` or `false` |

A notification is sent when a task asks for an approval (`Approval
requested`), finishes (`Task finished`) or fails (`Task failed`). The
encrypted payload (RFC 8291 `aes128gcm`, signed with RFC 8292 VAPID) is only
`{ "title", "taskId" }`: never the command, the prompt, the result or an
error.

Alerts from [runs, watchers and bottleneck warnings](#training-runs-and-experiments)
go to the same subscriptions as one more alert channel, named `push` in
`GET /api/alerts`. The payload is only `{ "title", "alert" }`, where `alert`
is `runs` (`Run alert`), `watchers` (`Watcher alert`), `bottlenecks`
(`Bottleneck warning`, from a `queue` watcher) or `held` (`Alerts held during
quiet hours`): never a run's name, a metric or a watcher's finding. During
[quiet hours](#quiet-hours-and-bottlenecks) nothing is pushed; when they end
the held alerts go out as one `held` push, and stay held if the push service
takes none. Only the owner token can subscribe, so a named token's device
never gets these alerts. A kind turned off with `PUT /api/push/alerts`
is pushed to no device: such an alert is still listed and still goes to the
other channels, and the push after quiet hours is left out when every held alert
is of a kind that is off. Turning notifications off on a device stops all of
them there. Each send looks the push service's name up again, refuses it if it now
resolves to a non-public address, connects to the address it checked, follows
no redirect, gives up after 5 seconds and reads at most 4 KB of the answer. A
subscription the push service answers 404 or 410 for is removed.

## Uploads

A task can carry files: screenshots, logs and documents. Send them with
`files` on [start a task](#start-a-task) or
[send a message](#send-a-message-to-a-task):

```json
{ "prompt": "Why does the page look like this?", "files": [{ "name": "shot.png", "data": "iVBORw0KGgo..." }] }
```

- `name` is cleaned: folders are dropped (`../../x.txt` becomes `x.txt`),
  anything but letters, digits, spaces and `.` `_` `-` `(` `)` `[` `]`
  becomes `_`, leading dots go, and it is cut to its last 120 characters
  (counted as Unicode characters, so a letter outside the basic plane is
  never split).
  The file is stored under a random id, never under its name.
- `data` is the file in standard base64.
- Allowed: images `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, and text `.txt`,
  `.md`, `.log`, `.json`, `.csv`. The type is read from the bytes, not
  trusted from the name or a header: an image must start like a PNG, JPEG,
  WebP or GIF (its type is then the one the bytes show), and a text file
  must be UTF-8 with no NUL bytes. An image's width and height are read from
  its header and from every frame (GIF image blocks, APNG `fcTL`, WebP
  `VP8 `/`VP8L`/`ANMF` inside `VP8X`), taking the largest, and it may be at
  most 40 megapixels. One whose size cannot be read is refused, and so is a
  JPEG with more than one frame header or an image with more than 4096
  frames. SVG, HTML and every other type are refused.
- PDF: `.pdf` is taken for its text only. The text is read out page by page,
  each marked `[page N]`, and kept as a text file named after the PDF
  (`report.pdf.txt`), so it is fenced and cut like any other; the PDF itself is
  not kept. At most 200 pages and 1,000,000 characters. The reader runs in a
  worker thread of its own, one PDF at a time, and is stopped after 20 seconds
  or when it needs more than 512 MB. A PDF with a password, one that cannot be
  read and one with no text in it (a scan: send its pages as images) are
  refused with 400, and one over a limit with 413.
- Limits: 5 files per task, 4 MB per file, 12 MB per task in all, counting
  files sent with messages. The rest of the body (everything but the files'
  `data`) must still fit in 256 KB.
- Room: the install keeps at most `tasks.uploads.maxStoredMB` of uploads in
  all (default 1024), counted from the uploads folder when the core starts.
  Each named token may keep at most `tasks.uploads.perTokenMB` (default 256)
  in the files it sent, on tasks it started or messaged; the owner token is
  held only by the install-wide cap. Both are whole megabytes from 1 to
  1048576. Room is counted as the disk uses it: each file rounded up to
  4 KiB, plus 4 KiB for each task folder. At start only regular files and
  folders are counted; links are never followed, and anything else is named
  in one warning line. Rejecting a task deletes its files and
  frees their room for everyone.

```yaml
tasks:
  uploads:
    maxStoredMB: 1024
    perTokenMB: 256
```

Errors, before any task is made or message taken and before anything is
written: 400 for a bad list, bad base64, a refused type, an image whose size
cannot be read or a file whose bytes do not match its name, 413 for a file,
count, total or image size over its limit, 507 when the install or the token
has no room left for the files, and 400 when `model` names a model that is
not marked `vision: true` and the files hold an image.

How files reach models:

- Each file is kept with the task's [data level](#data-policies) (`data` on
  the upload) and goes only to models that may receive that level. The level
  stays with the file, so a looser `dataPolicy` set later does not open it to
  more models.
- Images go only to models marked `vision: true` (on the model under
  `models`, or on its provider). A task with an image runs its worker, and
  any overseer that reviews it, only on such models; when none may take it,
  the task fails with `No worker model that can read images may take this
  job...`. With no vision overseer, the answer is not reviewed, as when no
  overseer is online. The router sees only the prompt.
- Images are sent as the provider's image parts: `image_url` data URLs on
  OpenAI-compatible servers, base64 `image` blocks to Anthropic and
  `inlineData` parts to Google.
- Text files go into the prompt after the request, each between fence lines
  that mark it as data, not instructions, cut at 20,000 characters, and
  40,000 characters for all of them together (the files left out are named).
- A task with files is not split into sub-tasks, so every step sees them.
- Coding jobs get the files the same way: text in the instruction, images on
  its first message. Subscription workers never take a task with images,
  even when marked `vision: true`, since their command line takes only text.

`GET /api/tasks/:id/uploads/:uploadId` downloads one file. It needs what
[get one task](#get-one-task) needs, so any token that may read the task may
read its files. 404 for an unknown task, an id that is not one of that
task's uploads, or a task that was rejected (its files are deleted). The reply is the file as stored, with
`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`,
`Content-Security-Policy: default-src 'none'; sandbox` and
`Cache-Control: private, no-store`. Its type is the image type for an image
and `text/plain; charset=utf-8` for every text file, so nothing is shown as
a page.

An upload on the timeline:

```json
{ "id": "3f9a0c1d2e4b5a6c", "name": "shot.png", "kind": "image", "type": "image/png", "size": 48213, "data": "allow", "token": "laptop" }
```

`token` is there only when a named token sent the file.

Files are kept in `uploads/<task id>/` in the data directory, each mode
0600 in a folder of mode 0700 on Linux and macOS (an existing `uploads`
folder is set to 0700 when the core starts). A task's folder is deleted when
the task is rejected; approved, failed and stopped tasks keep their files.

```bash
curl -s -X POST http://127.0.0.1:4400/api/tasks \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "{\"prompt\":\"What is wrong here?\",\"files\":[{\"name\":\"shot.png\",\"data\":\"$(base64 -w0 shot.png)\"}]}"
```

The terminal client sends files with `--file <path>` (repeat it) on
`annex start`, `annex code` and `annex message`, and the web page has an
Attach button next to the request box.

## Data policies

Each provider, and optionally each model, says how private it is, and each
task and chat says how private its data must stay. A model takes part in a
job (as router, worker, overseer, planner or combiner) only when its level is
at least as strict as the job's.

| Level | On a provider or model | On a task or chat |
|---|---|---|
| `local-only` | Runs on your own machines | Only `local-only` models |
| `no-training` | A cloud service that does not train on or keep your data | `local-only` and `no-training` models |
| `allow` | Anything else | Any model |

```yaml
dataPolicy: allow
providers:
  - id: local
    baseUrl: http://127.0.0.1:11434/v1
    data: local-only
  - id: anthropic
    kind: anthropic
    apiKeyEnv: ANTHROPIC_API_KEY
    data: no-training
models:
  anthropic/some-model:
    data: allow
```

- A provider or model with no `data` counts as `allow`, so a stricter job
  never reaches it. The subscription workers (`subscription/claude-code`,
  `subscription/codex-cli`) are `allow` unless `models` says otherwise.
- `dataPolicy` (default `allow`) is the level for tasks and chats that do not
  name one. With the default, routing is as it was before data policies.
- The owner may set any level on a task or chat. A named token may only make
  it stricter than `dataPolicy`; a looser level is raised to `dataPolicy`.
- A pinned slot that the policy rules out is skipped. A model chosen with
  `model` that the policy rules out is refused before anything is sent:
  the task fails with `Not sent to <model>: ...`.
- When no online model qualifies, the task fails with `No worker model may
  take this job: ...` and the reasons, and nothing is sent anywhere.
- A `local-only` task or chat is the exception: it asks first, see
  [below](#asking-before-a-local-only-job-uses-the-cloud).
- `GET /api/models` lists each model's `data` level (and `price`, below).
- A model may have `title` (its maker's name for it), `efforts` (how hard it can be told to think: `low`, `medium`,
  `high`, `xhigh`, `max`) and `isOlder`. `POST /api/chats/:id/effort` with `{ "effort": "high" }` sets it for a chat, and
  `null` leaves it to the model. A level the model doesn't have is kept and not used.

Chats take `data` the same way on `POST /api/chats`; the chat's summary has
`data`, and `POST /api/chats/:id/model` answers 400 for a model the chat's
policy rules out.

What one chat learns stays at its level. A chat only sees what came from a
chat at its own level or a looser one:

- `search_chats` skips saved chats stricter than the asking chat. A saved
  chat with no level (made before data policies) counts as `dataPolicy`.
- A note saved with `remember` in a chat stricter than `allow` is written to
  `memory.md` with its level, as `- [local-only] the note`, and only chats at
  that level or stricter get it in their prompt (without the tag). Notes
  without a tag, as in every memory file from before, count as `dataPolicy`.
  `forget` only sees and removes notes its chat could see. The same goes for
  `about-owner.md`, the notes about the owner. `remember` can replace older
  notes: only ones its chat could see, and the new note is at least as strict
  as each of them. Its results are kept from models of a looser level, like
  those of `search_chats`.
- `GET /api/memory` (owner) gives `{ "text", "limit", "owner": { "text",
  "limit" } }`. `PUT` takes `text`, `owner` or both; a list it does not name
  stays as it is.
- `GET /api/skills` (owner) lists proposals under `pending` with `body`,
  `hash`, and for a change also `why`, `current` (the skill in use) and
  `outdated`. `POST /api/skills/:name/decision` takes `{ "approve", "seen" }`,
  where `seen` is the `hash` that was shown: 400 if the text is another by now.
- `GET` and `PUT /api/second-look` (owner): `{ "on" }`.
- A job made with `schedule_job` in a chat stricter than `allow` keeps that
  level (`data` on the job, also accepted on `POST /api/schedules`), runs at
  it, and is not listed by `list_jobs` in a looser chat.
- Skills a chat proposes wait for the owner, who decides what goes into
  every chat.

### Asking before a local-only job uses the cloud

When no local model can take a `local-only` task or chat, the owner is asked
before anything leaves the machine. The question is an `approval` event that
names one model, such as `send this task to anthropic/some-model`; a
`no-training` model is offered before an `allow` one, and only a model that
the budget, the provider rule and the files allow.

- It is at the `publish` tier: only the owner can answer, a named token gets
  403, and it goes to the first connected app of Slack, Matrix, the webhook,
  Discord and Telegram, like any other question
  ([which app is asked](CONNECTORS.md#which-app-is-asked)). On a task, no answer
  in ten minutes is a no.
- A no, no answer or a stop sends nothing: the task fails, or the chat's
  message ends with an error and the next message asks again.
- A yes holds for that model and that task or chat only, over restarts. It is
  kept as `cloudModel` with what the question named: `{ "model", "provider",
  "data", "sends" }`. When any of it is different later, such as a provider that
  is marked `allow` now, or cannot be read, the yes no longer counts and the
  owner is asked again (a message to a finished task is refused instead). A yes
  saved by an earlier version, which held only the model's id, counts as a no.
  The level stays `local-only`, so every other cloud model stays barred, and what
  comes of it is kept as local-only.
- When the core restarts while the question is open, the task goes back to the
  queue and asks again, unless a local model can take it by then. A coding job
  that has its worktree already, or a task that was split, fails as it does at
  any restart.
- What goes and what stays is in the question. The model gets what the job itself
  holds: the request, its files, what was said and what the agent read. It does
  not get notes, and in a chat each earlier result of `search_chats`,
  `list_jobs` or `forget` is replaced by a line that says it was left out. An
  answer in which the agent repeated some of that is part of the chat and goes
  along. For the same reason the summary of a long chat, at any level, is
  written without those results.
- A chat with such a yes has no `remember`, `search_chats`, job, handoff and
  training-run tools.
- Nothing is asked, and the job is refused as before, when it names its own
  `model`, when nobody is watching the chat (a schedule, a webhook, Telegram),
  when its project was removed, and for a message to a finished task.

### When a provider is down

A connection that fails, a reply that does not come in time, or HTTP 408, 425,
429 or 5xx counts as down, and so does an answer with nothing in it; any other
error fails the task as before. The model
is left out for the rest of that run (all models of the provider, when it could
not be reached), the timeline gets a `skipped` event with the reason, and the
next model for the slot takes over.

- Only a model that the task's level, provider rule, budget and files allow. A
  task that names its `model` is not moved.
- When only a cloud model is left for a `local-only` task, the owner is asked as
  above, once for all sub-tasks.
- A coding job goes on in the same worktree, and the new worker is told so.
- The review goes to another overseer. With none left the task fails with the
  error, or, when the worker's outage already showed that provider to be down,
  the review is skipped and the timeline says so.
- An outage while a text answer is being revised, or during a revision you asked
  for, ends as before: the task fails, or keeps its earlier answer.

### Secrets are masked

Before a message goes to a model that is not marked `local-only`, the core
replaces the secrets it recognises with `[secret hidden from this model]`: in
instructions, files, command output, uploads and what was typed.

- This is a guess from the shape of the text, and it misses things: a password
  in a sentence, a key format it does not know, a value that looks like a word or
  a variable (`password = hunter22` on its own), a secret that was split or
  encoded. Now and then it also hides something harmless, such as an example
  password. Do not rely on it: only the data level keeps a file at home.
- It looks for private key blocks, the key formats of well-known services
  (GitHub, GitLab, AWS, Google, Slack, SendGrid, Discord, Vault, npm, age and
  others), JWTs, webhook addresses, passwords in URLs, in `curl -u` and in
  `.netrc`, `Bearer` and `Basic` values, and values given to a name, a setting or
  a flag that ends in password, secret, token, API key or the like.
- From the `BEGIN` line of a private key to its `END` line everything is hidden,
  code between them too. When the `END` line is missing, the lines that look like
  a key are hidden, also behind a file name, a line number, a comment mark or a
  quote.
- The timeline and the chat on your own machine still show the real text, except for
  the values you [stored as secrets](#stored-secrets): those are hidden everywhere and
  from every model, `local-only` ones too.
- A tool call that contains the placeholder is refused, so a model cannot write
  it over the secret in a file.
- A server of your own counts as a cloud model until its provider is marked
  `data: local-only`.
- Not covered: images, and the subscription CLIs, which read the worktree
  themselves.

### Provider rules

A level says how private a provider is. A rule names providers: `providers`
on a task, a chat, a scheduled job or a [project](#projects).

```json
{ "prompt": "Sort these invoices", "providers": { "forbid": ["openrouter"] } }
```

- `allow` lists the only providers that may be used, `forbid` the ones that
  may not. With both, `forbid` wins. The names are the provider ids in
  `config.yaml`; `subscription` means both subscription CLIs, and
  `subscription/claude-code` or `subscription/codex-cli` one of them. A name
  that is no provider, an empty list or another key is 400, so a typing
  mistake cannot leave a provider open.
- A rule comes on top of the data level and never loosens it. A project's
  rule holds for everything in the project, the owner's work included, next
  to the task's or chat's own rule. A removed project's rule still holds for
  the tasks and chats that carry its id.
- It holds for every model a job uses: router, worker, overseer, planner and
  combiner. When no model is left, the job fails with the reason and nothing
  is sent.
- A job that a chat schedules or hands off keeps the chat's own rule. What was
  said in a chat with a rule is found with `search_chats` only by a chat that
  is at least as strict, and such a chat has no `remember`, since notes have a
  level but no rule. In a project, use the project's rule: its chats and notes
  stay inside it.

## Budgets and spend

Every model call made for a task or chat is written to `usage.jsonl` in the
data directory (mode 0600): when, which provider and model, which token
(`owner` or the token's name), which task or chat, the input and output
tokens and the cost. Tokens and cost are what the provider reported, never
guessed (a failed call in [a budget for one task](#a-budget-for-one-task) is the
one exception):

- a cost the provider sends in its `usage` is used as it is (`costFrom:
  "provider"`);
- otherwise, when the provider sends token counts and you set a `price`
  (per million tokens) on the provider or model, the cost is worked out from
  them (`costFrom: "price"`);
- models priced `{ input: 0, output: 0 }`, and `local-only` models and the
  subscription workers with no `price`, are free (`cost: 0`, `costFrom:
  "free"`). A `price` set on a `local-only` model (a rented GPU) is used;
- anything else is unknown (`cost: null`). Unknown costs are counted
  separately (`unknownCost`), never added as zero.

The OpenAI-compatible client reads `usage` from plain replies and from the
chunks of a streamed reply when the server sends it; a later chunk only
replaces the fields it gives. The Anthropic, Google and cloud platform
(`bedrock`, `vertex`, `foundry`) adapters report tokens
(cached input is part of the input, thinking is part of the output) but those
services send no cost, so it needs a `price`; without one the calls count as
unknown, and the core logs a warning at start-up for every spend limit that
covers such a provider. A reply the adapter refuses to pass on (a refusal, a
cut-off tool call) is still written, since it is billed. Each finished
subscription CLI run is written as one free call with unknown tokens.

`price` may also give `cacheRead` and `cacheWrite`, per million tokens, for a
service that bills cached input apart (look them up on its price page).
Without them cached input counts at the `input` price, which is more than a
cache read costs and, on Anthropic, less than a cache write costs.

```yaml
providers:
  - id: openrouter
    baseUrl: https://openrouter.ai/api/v1
    apiKeyEnv: OPENROUTER_API_KEY
  - id: lab
    baseUrl: http://my-model-server:8080/v1
    price: { input: 0, output: 0 }
  - id: anthropic
    kind: anthropic
    apiKeyEnv: ANTHROPIC_API_KEY
    price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } # example figures
budgets:
  monthly: 50
  daily: 5
  warnAt: 0.8
  onLimit: fallback
  providers:
    openrouter: { monthly: 20 }
  tokens:
    phone: { dailyTokens: 200000, monthly: 5 }
```

| Setting | Meaning |
|---|---|
| `monthly`, `daily` | Spend limits, in the providers' billing currency, for each calendar month and day (UTC) |
| `monthlyTokens`, `dailyTokens` | Limits on input plus output tokens, free models included |
| `warnAt` | The fraction of a limit that puts a `budget` warning on the task or chat (default `0.8`) |
| `onLimit` | `fallback` (default): when a spend limit is reached, the models it covers are skipped and free models still run. `refuse`: free models stop too |
| `providers.<id>` | The same four limits for one provider's calls |
| `tokens.<name>` | The same four limits for one named token's calls |

- No `budgets` section, or no limit in it, means no limit, as before.
- Limits are checked before every call. Once a limit is reached, later
  picks only choose models still allowed. A review or a rework the reviewer
  asked for that is no longer allowed is skipped with a `skipped` event, and
  the latest answer waits for approval. When no worker is left for the work
  itself the task fails with the reason. A coding worker is checked before
  each of its turns, so a limit reached during its run stops it at its next
  turn and the task fails with the reason; it does not move to a free model
  part way. A chat turn stops the same way with an error, and the chat's next
  message picks a model that is still allowed.
- The check happens before a call and the cost is known only after it, so
  calls that start together can all pass: spend can go past a limit by at
  most the cost of the calls that were already running when it was reached
  (with `tasks.queue.perModel` and parallel sub-tasks, a few calls).
- A token limit (`monthlyTokens`, `dailyTokens`) stops every model in its
  scope, free ones included.
- Spend of calls with unknown cost cannot be counted, so a spend limit does
  not stop them; `unknownCost` shows how many there were.
- `tokens` names are matched without regard to case, as token names are.
- Budgets are set in `config.yaml` only, and read at start-up.
- A named token sees only its own figures. On tasks that a named token
  started or sent a message to, `budget` events are only for that token's
  own scope, and a refusal names any other limit without its amounts.

### A budget for one task

`budget` on `POST /api/tasks` limits what one task uses from its first call to
its last, revisions included, however many months or restarts that takes. It is
one more limit next to the others, so it can only stop work sooner, and a named
token may set it too.

- `spend` is an amount in the providers' billing currency. When it is used up,
  free models still run (none with `onLimit: refuse`). `tokens` counts input
  plus output and stops free models too.
- What a limit cannot count, it does not let through: after a call with
  unknown cost, a task with a `spend` budget makes no more paid calls, and
  after a call with unknown tokens (a subscription CLI run is one), a task with
  a `tokens` budget makes no more calls. The reason says so.
- A call that fails and reports no use is counted for this budget with an
  estimate on the high side: the text that was sent, plus, when a reply may have
  been under way (it broke off or timed out), the longest reply that was asked
  for. An HTTP 5xx counts the text that was sent. An HTTP 4xx other than 408, or
  a server that could not be reached, counts nothing. The cost comes from the
  `price`, or else from what this month's other calls to the model cost for each
  token; with neither it is an unknown cost. Such a call is a line with
  `estimate` in `usage.jsonl`, written only for a task with a `budget`, and no
  other limit or total includes it.
- `budget` events and refusals call this scope `this task`, with `taskSpend`
  or `taskTokens` as the `limit`. The budget is fixed when the task is made.

`GET /api/budgets`: owner only (a named token gets 403). `{ "settings",
"status" }`, where `status` is `{ "dataPolicy", "warnAt", "onLimit",
"overall", "providers": { id: ... }, "tokens": { name: ... }, "ledgerProblem"
}` and each scope is `{ "limits", "month", "day", "state" }`. `month` and
`day` are `{ "calls", "spend", "unknownCost", "tokens", "unknownTokens" }`;
`state` is `ok`, `warning` or `over`. `ledgerProblem` says when lines of
`usage.jsonl` could not be read (they are not counted) or a line could not be
written.

`GET /api/usage`: for a named token, only its own use, `{ "token", "limits",
"month", "day", "state" }`. For the owner, the overall `month`, `day`,
`limits` and `state`, plus `owner` (the owner's own use), `providers`,
`tokens` and `ledgerProblem`. Both reply with `Cache-Control: no-store`.

## Projects

A project is a named piece of work the owner makes: an id, a name, and
optionally a repository, a data level, a budget, approval rules and the named
tokens that may use it. Tasks, chats and scheduled jobs can be made in a
project with `project` on `POST /api/tasks`, `POST /api/chats` and
`POST /api/schedules`. An install with no projects works exactly as before.

Projects are kept in `projects.json` in the data directory (mode 0600 on Linux
and macOS); each project's notes are in `projects/<id>/memory.md` there.

| Route | Who | Reply |
|---|---|---|
| `GET /api/projects` | Anyone | `{ "projects": [...] }`. The owner gets every project in full; a named token gets only the projects it is granted, as `{ "id", "name", "repo"?, "data"?, "providers"?, "approvals" }` (no grant list, no budget) |
| `POST /api/projects` | Owner | **201** with the project. Body: `{ "id", "name"?, "repo"?, "data"?, "providers"?, "budget"?, "approvals"?, "tokens"? }` |
| `GET /api/projects/:id` | Owner, or a granted token | The owner gets the project plus `memory` (the notes folder) and `usage` (this month's and today's calls, spend and tokens, with `state` against the project budget); a granted token gets the short form. 404 otherwise |
| `PATCH /api/projects/:id` | Owner | The changed project. Any of `name`, `repo`, `data`, `providers`, `budget`, `approvals`, `tokens`; `null` clears `repo`, `data`, `providers` or `budget`; `approvals` is merged, `tokens` replaces the list |
| `DELETE /api/projects/:id` | Owner | `{ "removed", "memory" }`. 409 while the project has a queued, running or waiting task, a chat or a scheduled job. Its notes stay on disk, its finished tasks stay, and the id can never be used again |
| `POST /api/projects/:id/tokens` with `{ "name" }` | Owner | Grants a named token the project |
| `DELETE /api/projects/:id/tokens/:name` | Owner | Takes the grant away. 404 for a token with no grant |
| `GET` and `PUT /api/projects/:id/memory` | Owner | `{ "text" }`, as the `text` of `/api/memory` for the install |

- `id`: 1 to 40 lower-case letters, digits or dashes, starting with a letter
  or digit (400 otherwise, 409 for a taken or removed id). At most 100
  projects.
- `repo`: a repository on the server's list (400 otherwise). Tasks and chats
  in the project then work only on it: it is used when `repo` is not given,
  and a different `repo` is 400.
- `data`: the project's data level. Without it, the project uses
  `dataPolicy`. It is the base that the [data policy](#data-policies) rule
  works from: the owner may still set any level on a task or chat in the
  project; a named token may only make it stricter than the project's level.
- `providers`: the [provider rule](#provider-rules) for everything in the
  project. Neither the owner nor a token can leave it for one task.
- `budget`: `monthly`, `daily`, `monthlyTokens` and `dailyTokens`, as in
  [budgets](#budgets-and-spend). It is one more limit next to the overall,
  provider and token ones, so it can only stop work sooner. Each ledger line
  of project work carries `project`.
- `approvals`: who may do each action in the project, `owner` or `granted`
  (the owner and the project's granted tokens). The defaults are what every
  task and chat has today:

| Action | What it covers | Default |
|---|---|---|
| `apply` | `POST /api/tasks/:id/apply`, `/approve`, and `POST /api/chats/:id/apply` | `owner` |
| `pullRequest` | `POST /api/tasks/:id/pr` (push and open or update the pull request) and `/pr/comments` | `owner` |
| `commands` | Answering a task's or chat's question about a command, and whether a phone answer must come from the owner | `granted` |

  A question about a command that reaches the network or publishes (the
  `publish` tier) is always for the owner only, whatever the rule says.
  `pullRequest: granted` lets granted tokens push a branch and open a pull
  request with the owner's GitHub credentials; if the owner merges it and
  pulls, the owner's own work, which runs outside the sandbox, runs that code.
  Set it only for tokens you trust with that. `apply: granted` lets a
  granted token merge its work into the owner's checkout, so its code runs as
  the owner the next time the owner's own work runs it (tests, scripts,
  `AGENTS.md`); set it only for tokens you trust with that. Projects made
  before `apply` defaulted to `owner` keep the `granted` they were saved
  with.
- `tokens`: named tokens granted the project (each must exist; 400
  otherwise). Revoking a token removes its grants.

What a project's work sees:

- A chat or task in a project gets the install's notes and the project's
  notes, never another project's. A task with no project gets no notes, as
  before.
- `remember` in a project chat writes to the project's notes, with a level tag
  as in `memory.md`; untagged project notes count as the project's level.
  `forget` only touches the project's notes. Neither is offered in a turn a
  named token causes or in a chat it has touched.
- `search_chats` in a project chat finds chats with no project and chats of
  the same project. A chat with no project no longer finds project chats.
- `schedule_job` in a project chat makes the job in that project; `list_jobs`
  and `cancel_job` only see jobs of the chat's project (a chat with no project
  sees jobs with no project). A project job runs in a chat of its project.
- `GET /api/tasks?project=<id>`, `GET /api/chats?project=<id>` and
  `GET /api/schedules?project=<id>` list one project's items.

Jobs a named token sets up with `schedule_job` in its chat (with or without a
project):

- Only the owner may approve them (the question is asked at the `publish`
  tier, so the token's own answer gets 403 and "always" is not offered). The
  question names the token, says the job will run as that token, and says
  where: in a copy of the project's repository when the job's project has
  one, otherwise on the owner's shared folder (which the token cannot open
  itself, but whose contents it sees in the job's answers). When the job may
  run commands (`ask` or `full` access), it also says the commands can still
  read other folders on this machine, but not keys or Annex's own data.
- The job records the token (`by`, and `byToken`, a stamp of the token that
  sent the message) and runs as that token: its run chat belongs to the
  token, follows the token's budget, and gets project notes and tools only
  while the token holds the project.
- A run is skipped, with `lastError` saying why, once that token is deleted
  (a new token with the same name does not count) or no longer has the job's
  project, or when the job names a token without its stamp. The token is
  checked when the run starts and again once its chat is made. Granting the
  project again lets the job run again.
- Jobs without `by` (the owner's, and every job made before this) run as the
  owner, as before. `POST /api/schedules` ignores `by` and `byToken`.
- `list_jobs` and `cancel_job` in a token's chat show and cancel only that
  token's own jobs; in the owner's chats they are unchanged.

Chats that a scheduled job or a phone conversation (Telegram, Discord) runs
are unattended: they answer command questions with the job's or the phone's
own approver. A named token may read and stop such a chat, but every other
`POST`, `PUT`, `PATCH` or `DELETE` under `/api/chats/:id` answers 403, its own
job's run chats included. The owner may still post into one; the turn then
uses that chat's approver, so it runs with the access the owner gave the job
or the phone. A chat stays unattended after a restart (without its approver,
so a command outside the allowed list is refused).

A named token may act on a chat (every `POST`, `PUT`, `PATCH` or `DELETE`
under `/api/chats/:id` except `stop`, and that includes answering its
questions) only if it made the chat itself (its name and stamp match), or the
chat is in a project it holds now. On the owner's chats with no project, and
on other tokens' chats, it gets 403; it may still read them, as before. A
chat on the shared folder (the owner's `repo: "shared"` chats and job runs
there) is hidden from a token that did not make it: 404 on every route, left
out of `GET /api/chats`, and never found by `search_chats` in the token's
chats. Whether a chat is on the shared folder is recorded when it is made, so
moving the shared folder later does not uncover it; a chat also counts as on
the shared folder while its folder and the current shared folder contain one
another. An older chat without that record counts as on the shared folder
when either folder cannot be found, and that guess is never saved. Folders
are compared after following links, and without regard to case on Windows and
macOS. The other way round, `search_chats` in the owner's own turns (the ones
that run outside the sandbox) leaves out chats a named token made or posted
in, so text a token's model wrote does not reach them.
A chat saved before the `unattended` mark existed counts as unattended when a
token made it and its title starts as a job run's does.

What a named token sees: items with no project, as before; items of projects
it is granted; and items it made itself, even after its grant is taken away.
"Made itself" means made by this token: when a request is authenticated, it
is stamped with an id derived from the token that authenticated it, and a
task or chat records that stamp with its name. A new token that reuses a
deleted token's name (in any case, even in the same millisecond) does not get
the old token's project items. Project items made before the stamp existed
stay with the owner and granted tokens.
Everything else answers 404 on every task and chat route (`GET`, `diff`,
`actions`, `approve`, `apply`, `message`, `events` and the rest), is left out of
`GET /api/tasks`, `GET /api/chats`, `GET /api/queue` and the `/api/events`
stream, and is not stopped by its `POST /api/stop`. A named token may make a
task or chat only in a project it is granted (400 `no project called "<id>"
that this token may use` otherwise).

Acting on a project item needs a current grant. A token whose grant was taken
away may still read its own items, stop, cancel or reject its tasks, stop its
chats and delete them, but every other `POST`, `PUT`, `PATCH` or `DELETE` under
`/api/tasks/:id/` and `/api/chats/:id/` answers 403 `this token no longer has
project "<id>"` (404 stays for items it cannot see at all). Its open
`/api/chats/:id/events` streams close at the next event. A task revision it
started gets no project notes. Its next chat turn gets no project notes and no
`remember`, `forget`, `search_chats` or job tools. In a turn already under way
when the grant goes, those tools check the grant again when they run and
refuse, but project notes already in that turn's prompt stay in it until the
turn ends, and the token can read what the turn wrote.

A turn the owner or a granted token sends in a chat whose maker lost its
grant runs with the project's notes and tools, as the sender's turn, and the
chat's maker can read its answers, because it can still read its own chats.
Stop or delete such a chat first if that matters.

A chat whose project was removed (made by an older core, or left over) runs at
`local-only`, with no project notes and no `remember`, `forget` or
`search_chats`. Its prompt still has the install's notes, as every chat's
does, but it cannot write to the install's notes or search the install's
chats in place of the project's. A chat is refused if its project is removed
while the chat is being made.

A chat's or task's data level is fixed when it is made. Making a project's
level stricter later does not change chats and tasks already made, the same
as changing the install's `dataPolicy`.

The terminal client wraps these as `annex project`, `project new <id>
[--name] [--repo] [--data]`, `project show`, `project set`, `project rule <id>
<action> <owner|granted>`, `project grant`, `project revoke` and `project
remove`, and takes `--project <id>` on `start`, `code`, `chat` and `list`.

## Send a message while the agent works

```
POST /api/chats/:id/messages
{ "text": "also update the readme", "during": true }
```

- With `during: true` a message to a chat that is working is given to the model before its next step
  (`202`). In an idle chat it is an ordinary message. Without it, a busy chat answers `409`.
- Only whoever sent the message being worked on can add to it (`409` for anyone else), because the work
  runs with their rights. At most five can wait at once.
- Event numbers only ever rise, also across a restart of the service, so `Last-Event-ID` stays valid. They
  start from the clock: don't expect them to start at 1 or to have no gaps.
- The event stream has `notice` (`{ "text" }`, such as a retry). `done` carries `stopReason` (`finished`,
  `max_turns`, `out_of_time`, `stopped` or `stuck`), and `checks` when code changed:
  `{ "state": "passed" | "failed" | "not_run" | "unknown", "command"? }`, from the commands that ran.
  `unknown` means something that may have changed the code ran after the check: `was` says how the check
  went and `after` names what ran.
- When the model stops answering part way, the chat gets an `error` event and keeps the work done so far.

## Hand a chat off to a job

When a conversation turns into work that should run on its own, it can
become a queued job without leaving the chat.

```
POST /api/chats/:id/handoff
{ "request"?: "make app.js export a function", "code"?: true }
```

- `request` is what the job should do (up to 4,000 characters). Left out, the
  owner's last message in the chat is used.
- `code: true` makes it a coding job (`skill: "code"`) on the chat's
  repository, which must be on the server's list. Otherwise it is a plain
  job the router places.
- The job's prompt is the request, then up to eight of the chat's recent
  messages (what the owner and the assistant said, never tool output),
  fenced as background. It keeps the chat's data level and project.
- `201 { "task" }`. The chat gets a `handoff` event (`{ "type": "handoff",
  "task", "request" }`) and a note in its history.
- Owner token only (`403` for a named token). A chat a named token made or
  wrote in, and a scheduled or phone chat, cannot be handed off (`409`); a
  chat that is still working gets `409` too.

In the owner's own chats the agent also has a `start_job` tool that does the
same. It asks the owner every time (the question is never remembered), in
read-only chats too, since only the job it starts can change anything. In
`annex chat`, `/job [request]` and `/job code [request]` call this route; in
the web chat it is the `job` command.

## Side chats, pull requests and what a turn came to

A chat's summary (`GET /api/chats`, `GET /api/chats/:id`) also has:

- `todos`: its list of steps, `{ "text", "status": "pending" | "doing" | "done" }`.
- `last`: what its last turn came to, `{ "parts": ["2 files changed", "tests passed", "40 s"], "isOpen" }`. `isOpen` is true when something is
  left: a step not done, a check that failed, or changed files with no check run. The `done` and `error` events carry the same as `facts`.
- `from`: the chat that started it. `sides`: the chats it started, `{ "id", "title", "status" }`. A `side` event follows each change of state.
- `pull`: the pull request it follows, `{ "slug", "number", "url", "ci", "state", "failing", "fixes", "tries" }`. A `pull` event follows each
  change, with `null` when it stops.

In Code, on a working copy, the agent has `start_chat` and `side_chats`. Up to three side chats work at once and eight can be started for each
of the owner's messages. A side chat can't start others, and its work is applied to the chat that started it, never to the owner's checkout.
When all have ended their turn, the first chat goes on with their reports. In Allow the owner is asked before each start.

```
POST /api/chats/:id/pull
{ "url"?: "https://github.com/OWNER/REPO/pull/NUMBER" | null, "fixes"?: true }
```

Follows a pull request, stops following (`null`), or without `url` changes `fixes` for the one it has. It is looked at once a minute while checks
run, then every five minutes, until it is merged or closed or seven days have passed, also after a restart. With `fixes`, a failure starts
a turn with the chat's own permissions, once for each commit and three times in a row at most. It never merges by itself. A chat the owner
stopped only says what failed. Owner token only.

## The agent's own computer

Owner token only. Off until the owner sets it. Saved in `computer.json` in Oriel's folder; it holds the address and nothing secret.

- `GET /api/computer`, `POST /api/computer` `{ "host"?, "isOn"? }`. `host` is what follows `ssh`: a name from `~/.ssh/config` or `user@address`.
- `POST /api/computer/check` looks once: `{ "picture" (JPEG, base64), "width", "height" }`, or `409` with what is missing.
- `GET /api/chats/:id/computer`, and `/live`, an event stream of `size` and `frame`.
- `POST /api/chats/:id/computer/take`, `/input` and `/done`: the owner's own hands. The agent waits in between. Positions are in the picture.

The agent gets `computer_look`, `computer_act` and `computer_ask_owner` in the owner's own chats, with a model marked `vision: true` or the owner's
Claude or ChatGPT account. Never in a chat a named token touched, a scheduled job or a phone chat. One chat uses it at a time. Read only
looks, Allow asks once for each message, and Auto doesn't ask. What the screen shows is given to the model as data. The far side needs `xdotool`,
ImageMagick and a user signed in on Xorg. Commands there go through `run_command` and `ssh`, with that tool's own questions.

## Training runs and experiments

Owner token only: a named token gets `403` on every route here. A run is
either one Annex starts (a command in a repository on the server's list) or
one it follows in an experiment tracker. Annex reads its metrics, checks them
against the run's rules, and reports what it notices.

| Endpoint | What |
|---|---|
| `GET /api/runs` | `{ "runs" }`, each with `latest` (the last value of each metric) instead of the full series |
| `POST /api/runs` | Start a run: `{ "name", "command": ["python", "train.py", "--lr", "0.1"], "repo"?, "tracker"?, "rules"?, "actions"? }`. `201` with the run |
| `POST /api/runs/track` | Follow a run in a tracker: `{ "name", "tracker": { "kind", "ref" }, "rules"?, "actions"? }`. `201` |
| `GET /api/runs/:id` | The run with every metric (the last 500 points of up to 20 metrics), its params, notes and `log`, the end of its output |
| `POST /api/runs/:id/fix` | Ask for the same fix coding job a rule would start. `202` with the run: the question goes to Discord, Telegram or Slack, whichever approves tasks, and a job starts only on a yes (the run's notes say what happened). `409` when the run was not started with the `fix` action, when its repository is no longer on the server's list, or when a question about it is already waiting; `503` when the server has no coding agent or nobody can be asked. Owner token only |
| `POST /api/runs/:id/stop` | Stop a run Annex started (the whole process tree). `409` if it is not running |
| `POST /api/runs/:id/restart` | Start a finished run's command again as a new run, with `restartOf` set |
| `GET /api/runs/compare?ids=a,b` | 2 to 10 runs side by side: per metric each run's last, min, max and points; run times; params that differ |
| `GET /api/alerts` | `{ "alerts" }`: the last 200 things runs and watchers reported, with where each was sent and where sending failed |

- **The command** is a list: the program, then its arguments. There is no
  shell. The program is looked up on the `PATH` the run gets, or taken as a
  path in the repository. It runs in the repository's own checkout (not a
  worktree), as the service's account and **outside the sandbox**, since
  training needs the GPU and often the network. That is the same reach the
  owner already has by approving a command in their own chat, which is why
  only the owner token may start runs. The environment is the basic one coding
  CLIs get (`PATH`, `HOME`, locale, proxies); no API keys or tokens of the
  core. Add the names a run needs under `runs.passEnv` in config.yaml (for
  example `WANDB_API_KEY`, `CUDA_VISIBLE_DEVICES`).
- **Metrics** come from the run's output: a line that is a JSON object, or
  `name=value` and `name: value` pairs (Python dict lines from trainers
  included). `step`, `_step`, `global_step`, `iteration` or `iter` on the same
  line is the step; otherwise points are counted. `nan` and `inf` are kept.
  With `tracker`, a run Annex started also takes metrics and params from the
  tracker. The output is saved to `runs/<id>.log` in the data folder (up to
  50 MB). Only lines up to 4 KB are read for metrics.
- **Where runs are kept:** `runs/runs.json` lists them and
  `runs/<id>.metrics.json` holds each run's metrics, both saved about a second
  after a change. NaN and infinities are kept as the strings `"NaN"`,
  `"Infinity"` and `"-Infinity"`, in those files and in the API. The 200 most
  recent runs are kept; older ended runs are removed with their log and
  metrics files. If `runs.json` cannot be read, or is not a list of runs, the
  core does not start until it is moved aside, so no run is lost by
  overwriting it; a metrics file that cannot be read leaves that run's
  metrics empty, with a note. If saving fails (a full disk), runs carry on in
  memory, one alert says so, and saving is tried again with the next change.
- **Rules**: `{ "nan"?: true, "metric"?, "goal"?: "min" | "max", "stallPoints"?, "above"?, "below"? }`.
  A metric that becomes NaN or infinite is reported unless `nan` is `false`;
  `stallPoints`, `above` and `below` watch the one `metric`. Each rule
  reports once per run.
- **Actions** default to none: Annex only alerts. `"stop"` lets it offer to
  stop a run it started; `"fix"` lets it offer a coding job, with the
  metrics and the end of the log fenced as data, on the run's repository.
  Each is asked on Discord, Telegram or Slack, whichever approves tasks, and
  done only on a yes. With nobody to ask, it alerts and notes why. A run
  in a tracker cannot be stopped by Annex.
- **Alerts** go to Discord (or Telegram when Discord is not set up) and to
  Slack's `channelId`, the Matrix room and the webhook address when those
  connectors are on, and every alert is in
  `GET /api/alerts`. A run that ends sends one with its last metrics. Alerts
  in a Slack channel are seen by every member of that channel, so they name
  runs, metrics and failing checks to all of them: pick a private channel
  if that matters.
- **When the core stops**, runs it started stop with it. On a clean shutdown
  (the service stopping, `annex uninstall`, Ctrl-C) it stops each run's
  process tree and marks the run `stopped` with a note saying why; the service
  manager would stop them anyway, since systemd stops every process of a
  service. Start one again with `annex run restart`. If the core dies without
  shutting down, a run it was going is marked `lost` on the next start, with
  its process id in the note; Annex cannot pick the process up again and does
  not stop it. Runs followed in a tracker carry on being read.

### Trackers

```yaml
trackers:
  mlflow:
    url: http://127.0.0.1:5000
    tokenEnv: MLFLOW_TRACKING_TOKEN   # optional, sent as a bearer token
  wandb:
    url: https://api.wandb.ai          # the default
    apiKeyEnv: WANDB_API_KEY           # the default
  tensorboard:
    url: http://127.0.0.1:6006
```

| Tracker | `ref` | Read through |
|---|---|---|
| MLflow | the run id | REST API 2.0: `runs/get`, then `metrics/get-history` per metric; status from the run |
| Weights & Biases | `entity/project/run-id` | The GraphQL API (`/graphql`) the official client uses, with the API key as basic auth; status, config as params, and sampled history |
| TensorBoard | the run name | The scalars plugin's HTTP routes (`/data/plugin/scalars/tags` and `/scalars`); TensorBoard has no run status |

Followed runs are read every minute. The MLflow and TensorBoard readers were
tried against real local servers (MLflow 3.19 with a SQLite store, TensorBoard
2.22); their automatic tests use fake servers. The Weights & Biases reader was
only tested against a fake
GraphQL server shaped after the documented API, never the real service.

`annex runs`, `annex run start|track|show|stop|restart|compare` and
`annex alerts` use these routes. The web app (Training runs in the chat's side
panel, the `/runs` command) and the phone app (Runs) list runs with their status,
latest metrics and the rules that fired, open one to show its metrics, notes
and the end of its log, compare two, and stop a run Annex started; they use
these same routes, so a named token sees only a notice that these screens are
for the owner token. Stop from a screen works like `annex run stop`: it asks
for a confirmation, is not a rule-driven question, and works during quiet
hours. A run started with the `fix` action also has a Fix button (after a
confirmation) that calls `POST /api/runs/:id/fix`; the job still starts only
on a yes where you approve tasks, and quiet hours do not stop a fix you ask for.

In the owner's own chats the agent also has a `start_run` tool: `name`,
`command` (the program and its arguments as a list) and `repo` (default: the
chat's repository; when the chat's folder is not on the server's list, `repo`
must name a listed one, and an empty `repo` is refused). It starts a run
exactly as `POST /api/runs` does, so the same rules hold: the repository must
be on the server's list and the command a non-empty list, both checked before
the owner is asked. The tool asks the owner every time, showing the whole
command exactly as it will run (the question is never remembered), because
the run executes outside the sandbox. A command longer than 1,500 characters
as shown is refused instead of being cut. Every character outside printable ASCII (spaces and marks that look like others, right-to-left and zero-width characters, accents, letters from other alphabets, emoji) is shown as a visible `\u{...}` escape in the command, the run's name and the repository, and a backslash is doubled there; the escaped form counts toward that limit. It is not offered in a chat a named
token made or wrote in, in an unattended chat, in a read-only (plan) chat, or
on a server without the agent.

## Watchers

Watchers check things on a timer, without being asked, and alert when what
they see changes. They are set up in config.yaml only; the API reads them and
can run a check now. Owner token only.

```yaml
watchers:
  - name: app-ci
    kind: ci               # GitHub checks on a branch
    repo: owner/name
    branch: main           # the default
    every: 5               # minutes, the default; 1 to 1440
    actions: [fix]         # optional
    fixIn: app             # the repository on tasks.repos a fix job works in
  - name: models
    kind: models           # model servers that stop answering, slots with no model
  - name: jobs
    kind: schedules        # scheduled jobs that fail, or have not started on time
    actions: [rerun]       # optional
  - name: queue
    kind: queue            # bottlenecks: see below
```

| Endpoint | What |
|---|---|
| `GET /api/watchers` | `{ "watchers": [{ "name", "kind", "every", "actions", "state", "detail", "lastCheck", "error", "notes" }] }`. `state` is `ok`, `bad` or `unknown` (not checked yet) |
| `POST /api/watchers/:name/check` | Checks now and replies with the watcher. `404` for an unknown name, `409` while it is already checking |

- **Alerts.** A watcher alerts when it finds a problem it has not reported
  yet (a new failing commit, another server going down, a job failing again)
  and once when things are back to normal; a check that cannot run alerts
  once with the reason. What it reported is kept in `watchers.json` in the
  data folder, so a restart does not repeat alerts. If that file cannot be
  read or is not in the shape Annex writes, it is moved aside to
  `watchers.json.unreadable`, the core starts anyway, and `annex doctor`
  says so (unlike `runs.json`, which stops the core from starting). Alerts go
  where run alerts go, and are in `GET /api/alerts`.
- **Actions** default to none. A `ci` watcher may list `fix`: on a failing
  commit it asks whether to start a coding job in `fixIn`, with the failing
  check names fenced as data. A `schedules` watcher may list `rerun`: it asks
  whether to run a failed job again. `models` and `queue` watchers only
  alert. Each question goes to Discord, Telegram or Slack, whichever approves
  tasks, is asked once per problem, and nothing happens without a yes.
- **CI** is read through the GitHub API with the token coding jobs use
  (`tasks.github.tokenEnv`, `GITHUB_TOKEN`, or `gh`): the branch's head
  commit, its check runs and its commit statuses. Checks still running do not
  change what the watcher reported.

`annex watchers` lists them and `annex watcher check <name>` checks one now.
The web app (Watchers in the chat's side panel, the `/watchers` command) and the phone app (Watchers)
show each watcher's last state, last alert and when it was back to normal,
read-only: watchers are added only in config.yaml, not from a screen or from
chat. The last alert and recovery come from `GET /api/alerts`.

## Quiet hours and bottlenecks

```yaml
quietHours:
  from: "22:00"   # server time, HH:MM
  to: "07:00"
```

During quiet hours, alerts from runs and watchers are not sent: they wait,
and go out as one message when quiet hours end (`held: true` in
`GET /api/alerts` until then). Up to 200 are held; the message says how many
older ones were dropped. If no channel takes the message, they stay held and
are tried again each minute. Runs and watchers do not ask to stop, fix or
rerun anything during quiet hours. A watcher asks at its first check after
they end if the problem is still there; a run notes that it did not ask, and
`annex run stop` still works. A task that [waits too long](#the-queue) is not
offered another model until they end. Other task approvals, Telegram and
Discord chats are not affected.

Held alerts also include the Web Push alert (see
[Push notifications](#push-notifications)); they go out as one push.

`GET /api/bottlenecks` (owner only) replies `{ "bottlenecks": [{ "kind", "model", "text" }] }`:

| `kind` | When |
|---|---|
| `backlog` | 3 or more tasks wait for one model, or the last is expected to wait 15 minutes or more |
| `offline` | tasks wait for a model that is not answering |
| `limit` | a subscription worker that is switched on cannot take work (its hourly or daily limit, or its sign-in) |
| `approvals` | tasks have waited over 2 hours for your approval |

`annex doctor` shows them, and a watcher with `kind: queue` alerts when they
change.

## Previews

A chat's agent can show its work in the app's preview pane with the
`show_preview` tool: a site (an `.html` file, with the files beside it), a
document (Markdown or plain text), a report (Markdown with sources) or a design
(SVG, PNG, JPEG, GIF or WebP). The tool copies the files under
`~/.annex/previews/<id>/` (at most 400 files and 25 MB, never hidden files), so
later edits in the workspace don't change what was shown. A chat keeps its
newest 50 previews. The chat gets a `preview` event, and
`GET /api/chats/:id` lists the chat's `previews`.

A coding task, queued or handed off from a chat, has the same tool. Its previews
are on the task's timeline as `preview` events (`{ "preview": { "id", "task",
"kind", "title", ... } }`) and the task's page shows them in the same pane, with
the same rules: a `local-only` task's previews are `offline`. A task keeps its
newest 50, and rejecting the task deletes them. A job can't read web pages
unless it has a [browser](BROWSER.md), so all its report sources are marked as
not read; with one, the pages it opened are marked as read. Tasks that are not coding jobs,
and jobs done by a subscription CLI, don't have the tool.

A report must name its sources (`{ "title", "url" }`, up to 50). Each source
is marked `read: true` when the chat fetched that page with `web_fetch`, so the
pane can say which ones were named but never read. A report with no sources is
refused.

| Endpoint | Reply |
|---|---|
| `GET /api/previews/:id/` | The preview's entry file |
| `GET /api/previews/:id/<path>` | Another file of the preview |

These need no token: the id is 22 random characters and is the proof, as for
webhooks. The host checks still apply. Every file is served with a
`Content-Security-Policy` that puts the page in a sandbox with no origin of
its own, so a preview's scripts run but can't read cookies, storage or the
app, and `connect-src 'none'` stops their scripts calling out. Pictures, styles
and fonts may come from any `https` address, except in a preview from a
`local-only` chat (`offline: true`), which loads nothing from other machines.
The app's own page only frames this server, so a preview in the pane can't
replace itself with a page from elsewhere. A tab of its own has no such guard,
so the pane offers "Open" only for previews that are not `offline`. An `offline`
preview can't open windows either, and the pane shows links in its text and its
sources as plain addresses. Windows opened from other previews in the pane get no
`window.opener`: the app's page is served with
`Cross-Origin-Opener-Policy: same-origin`, which browsers honour over https and on
this machine. Deleting a
chat deletes its previews, and so does dropping one that is 60 days old.

## Stored secrets

Named secrets an agent can use but never see. [SECRETS.md](SECRETS.md) says what that
means and where it ends. These need the owner token; a named token gets 403. Replies
are sent with `no-store` and never hold a value.

| Endpoint | Reply |
|---|---|
| `GET /api/secrets` | `{ secrets, canStore, problem, running }`. A secret has `name`, `createdAt`, its settings, `files` (each listed program's `name`, `path`, `size` and `sha256`) and `changed`: for each listed program that is no longer the same, `{ program, path, what }`. `problem` says in words why none can be stored or used, or why no command runs, or is `null`. `running` lists what was started without the shield and could read a store, each with `id`, `what` and `since` |
| `PUT /api/secrets/:name` | Stores or replaces one: `{ secret }`, without the value |
| `DELETE /api/secrets/:name` | `{ ok: true }`, or 404 |
| `POST /api/secret-stores/repair` | Rebuilds the [list of stores](SECRETS.md#the-shield): `{ stores, setAside, stillDamaged }`: the data folders it names now, the files that could not be read and were put aside, and the entries that could not be moved either, each with the reason. While there is one of those, no command of an agent runs. 409 with `server.auth: off`, or when it can't be repaired |

```json
{ "value": "...", "hosts": ["api.example.com"], "projects": ["shop"] }
```

- `value` (required): 8 to 4096 characters, needed again for every change.
- `hosts`, `programs`: at least one of the two lists must name something. `programs`
  needs `env`, the variable they read, and `trustPrograms: true`: you know that they print
  no environment and start no other program ([SECRETS.md](SECRETS.md#programs-you-list)).
  It is not kept, so it is needed again with every change.
- `header`: default `Authorization: Bearer {secret}`, with `{secret}` once.
- `projects`, `jobs`: ids that may use it. With both empty nobody can.
- `tokens`: also where a named token took part. Default `false`.
- `stopRunning: true` stops every program in `running` first. `keepRunning`, a list of their
  ids, lets those go on. Without an answer for each of them nothing is stored
  ([SECRETS.md](SECRETS.md#store-one)).
- At most 50 secrets and 20 names in a list. A name is 1 to 40 small letters, digits
  and dashes.

400 when a setting is wrong or unknown. 403 over a connection that is neither https nor
from the server itself. 409 when the machine has no sandbox, `server.auth` is `off`, or
the store cannot be opened; also when a program still runs that was neither stopped nor named in
`keepRunning`, then with `{ error, running }`, or when one could not be stopped. 413 over 32 KB.

`POST /api/schedules` takes `secrets`, a list of up to 20 names a job with `full` access
may use without asking. 400 with any other access. The secret must still list the job's
project or the job. Without it, a job asks at each use.

A chat's event stream and a task's timeline get a `secret` event with `name` and `use`,
and a task's action log a `use secret` line.

## Share links

The owner can make a read-only link to one finished task or one preview. Nothing
is shared until a link is made. All but the last of these need the owner token; a
named token gets 403.

| Endpoint | Reply |
|---|---|
| `POST /api/shares` | Body `{ "task": "<id>" }` or `{ "preview": "<id>" }`, with optional `days` (1 to 30, default 7) and `title`. 201 with `{ share, path, url, reach }`. The link is in this reply only |
| `GET /api/shares` | `{ shares: [{ id, of, title, created, expires }], reach }` |
| `DELETE /api/shares/:id` | Revokes the link and deletes its copy |
| `GET /api/shared/:token` | The shared page. Needs no token; the link is the proof |

`reach.elsewhere` is `false` when `server.allowedHosts` is empty: the core then
answers only on its own machine, and so does the link. `reach.note` says it in
words, and the app shows it where the link is made. Making a link never opens
anything up; [REMOTE.md](REMOTE.md) says how to give the core a name.

**What the page holds.** A copy made when the link is made. Later changes don't
reach it.

- A task: a title (yours, or the first line of the request), the day it finished
  and its answer. Not the changed files, diff, checks, steps, tool calls, models,
  uploads, or the chat it was handed off from.
- A preview: its title, kind, day, sources (web addresses without their query) and
  the shown file. An `.html` page comes with only the styles, pictures and fonts it
  uses from its own folder, built into the page. Scripts, comments, forms' targets
  and links to other pages are taken out, so a site that needs scripts looks
  different or empty. Markdown is shown as plain text.

Known secrets, paths of this machine, IP addresses and local host names in the text
are replaced by a note. That is a pattern check and can miss some, and a picture is
copied with any details stored inside it. Read the page before you send the link.

**What is refused.** A task that isn't finished, or was rejected (409). Anything
`local-only`: a task that ever worked as `local-only`, or has a `local-only` upload,
and previews of such tasks or chats (403). The strictest of the work's own level, its
project's level now and its uploads counts, each time a link is made or opened, and a
level that can't be read is refused too. More than 1 MB of text or a page over
5 MB (413). A 101st link (409).

**What opens.** The link has 32 random bytes; only their SHA-256 is stored, in
`shares/` in the data folder. A wrong, ended or revoked link gives the same 404
page. A link also closes for good when it is opened after its task was rejected,
its chat or preview deleted, or its project made `local-only`. Tries are limited to
30 a minute per visitor and 300 a minute in all, right or wrong (429). The page runs
no scripts, sets no cookie, loads nothing from elsewhere, and is sent with
`no-store`, `no-referrer` and a strict `Content-Security-Policy`. The usual host
check applies, and with `server.auth: off` it answers only this machine.

Making and revoking a link goes on the task's action log, without the link itself.

**In the terminal.** `annex share <task or preview>` takes a task id (or its
beginning) or a preview id, also one that starts with `-`, with `--days` from 1 to 30. It prints the warning the
web app shows and `reach.note`, then a task's request on a marked line of its own,
then asks, naming the task or preview and the server; `--yes` skips the question,
and with nothing to ask and no `--yes` it makes no link. `annex shares` lists the links and `annex unshare <id>` revokes one. A preview's id is in the `preview` event of its
task (`annex show <id> --json`). With `--json`, `share` prints the warning and
reach as one object, the request as another when it asks, then the reply of `POST /api/shares` as another.
Invisible and direction characters in the first two are written as `\u` escapes.

## Other endpoints

These exist for the web UI and are not covered by the terminal client.

| Endpoint | Reply |
|---|---|
| `GET /api/health` | `{ "ok": true }`; needs no token |
| `GET /api/core-proof?nonce=&claim=` | `{ "proof" }`; needs no token. How the desktop app checks that the program on the port is a core that knows its token before it hands the token over. `nonce` is 64 random hex digits. `claim` and `proof` are hex HMAC-SHA256 over `claim` or `core`, the nonce, and the address and port the connection arrived at (such as `127.0.0.1` and `4400`), joined by line breaks, with the SHA-256 of the token as the key. A claim this core's tokens do not match gets `404` |
| `GET /manifest.webmanifest` | The web app manifest for installing the app, named from `brand.name`; needs no token, since browsers fetch it without credentials |
| `GET /api/info` | `{ "name", "version", "auth", "providers", "slots" }`: the brand name, the version, `"token"` or `"off"`, each provider's status, and the model chosen for each slot. A `bedrock`, `vertex` or `foundry` provider also has a `route`: the cloud, the region or resource, and the name of the sign-in it uses, never the sign-in itself |
| `GET /api/models` | `{ "models", "slots" }`: every known model with its roles, skills, scores, score provenance, whether it is online, and `vision: true` when it may be sent images. The subscription workers `subscription/claude-code`, `subscription/codex-cli`, `subscription/opencode` and `subscription/artycode` are listed too, with `routeLabel` and `usage` (`enabled`, `available`, `hour`, `day`, `runsPerHour`, `runsPerDay`, `maxRunTimeMs`, `resetsAt`, `reason`); see [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md) |
| `POST /api/models/refresh` | Asks every provider for its models again, then replies as `GET /api/models` plus `providers` |
| `GET /api/doctor` | Owner only. `{ "checks": [{ "name", "ok", "detail" }] }`: models, worker, sandbox, subscription workers (only when their usage file or an entry is wrong), memory, skills, jobs, Telegram, Discord, then each cloud platform provider and its sign-in, bottlenecks, where alerts go (and whether recent ones failed), quiet hours, watchers, runs, and each experiment tracker (asked whether it answers). `ok` is `null` for optional parts, and for a cloud key or AWS sign-in that was found but not tried yet. `annex doctor` prints it |
| `POST /api/schedules/:id/hook` | Owner only. Gives a job a new webhook secret (the old address stops working) and replies with the job |
| `POST /api/hooks/:id/:secret` | Needs no token: the secret in the address is the proof. Starts the job, with the request body (up to 8,000 characters) passed to it as outside data. `202 { "ok", "job" }`, or `404` for a wrong address. Anyone with the address can start the job, so give webhook jobs the least access that works. With `server.auth` `"off"` a webhook works only when called directly on this machine: a request with a forwarding header gets `403`, as every route does in that mode |

A job with `"every": "hook"` runs only when its webhook is called; it gets a
secret when it is made. A job may also carry `"web": { "search": true, "sites": ["bbc.co.uk", "*.github.com"] }`
to search and read those sites by itself (`"*"` for any public site; home,
lab and Tailscale addresses are always refused).

## Not there yet

- **Token scopes** beyond [projects](#projects), rotating the owner token,
  and token expiry. Every token can do everything except manage tokens,
  within the projects it may see. To replace the owner token, stop the
  core, delete `owner-token` and start it again.
- Per-task event streams and paging.
