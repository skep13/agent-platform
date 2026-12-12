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
- [Stop a task](#stop-a-task)
- [Stop all](#stop-all)
- [Other endpoints](#other-endpoints)
- [Not there yet](#not-there-yet)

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
`GET /api/health`, `POST /api/login` and `POST /api/logout`. Everything else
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
every other route.

| Route | Reply |
|---|---|
| `GET /api/tokens` | `{ "ownerTokenFile": "<path>", "tokens": [{ "name", "createdAt" }] }`: names and times only |
| `POST /api/tokens` with `{ "name": "laptop" }` | **201** `{ "name", "createdAt", "token" }`. The token is shown here once; only its SHA-256 hash is stored |
| `DELETE /api/tokens/:name` | `{ "revoked": "laptop" }`; the token stops working at once, its sessions end and its open event streams close. 404 `not found` for an unknown name |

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

## Errors

Every error from these endpoints is a JSON object with one field:

```json
{ "error": "Cannot approve a task that is running" }
```

| Status | When |
|---|---|
| 400 | A required field is missing, blank, or not a string, or the body is not JSON |
| 401 | No token, a wrong or revoked token, or no valid session (see [authentication](#authentication)) |
| 403 | Unknown `Host`, a cross-origin request (see above), a forwarded request with `server.auth: "off"`, or a named token used on a token route |
| 404 | No task with that id (or no token with that name) |
| 409 | The task is not in a state that allows the action; a token name is taken; or a token route used with `server.auth: "off"` |
| 413 | `prompt` or `note` is longer than 20,000 characters, or the request body is over 256 KB |
| 503 | A message cannot be served because no worker model is online |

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
| `created` | `prompt` | The task is created |
| `routed` | `skill`, `reason`, `by` | The router chose a skill. `by` is the model id, or `null` for the keyword fallback |
| `plan` | `by`, `split`, `reason`, `subtasks` | The overseer was asked whether to split the task. `subtasks` is a list of `{ id, title, instructions, dependsOn, skill }`; empty when `split` is false |
| `assigned` | `role` (`worker` or `overseer`), `model` | A model took a role |
| `output` | `model`, `attempt`, `text` | A draft. `attempt` counts drafts, starting at 1 |
| `review` | `model`, `verdict` (`approve` or `revise`), `notes` | The overseer judged a draft |
| `subtask` | `subtaskId`, `event` | An event of a sub-task. `event` is one of `assigned`, `output`, `review`, `done`, `stopped`, `failed`, in the shapes of this table. Sub-tasks nest under their parent this way; there is no separate sub-task endpoint |
| `combine` | `model`, `used`, `failed`, `note?` | The sub-task results were combined. `model` is `null` when no overseer was online. `note` says why a fallback answer was used |
| `message` | `note` | The owner sent a message (see [below](#send-a-message-to-a-task)) |
| `done` | `result` | The task finished and waits for approval. Also recorded when a revision finishes |
| `approved`, `rejected` | none | The owner decided |
| `stopped` | none | The task was stopped. When it cancels a revision, the status goes back to `awaiting_approval` |
| `failed` | `error` | The task failed. After a failed or interrupted revision it is recorded while the status is `awaiting_approval` |

## Start a task

`POST /api/tasks`

```json
{ "prompt": "Write a haiku about tea" }
```

- `prompt` (string, required): the request. Surrounding whitespace is
  trimmed. At most 20,000 characters.

**201** with the new task. The task starts at once, so `status` is normally
`running` and `events` holds only `created`. Follow it with
[watch live](#watch-live) or poll [get one task](#get-one-task).

Errors: 400 `prompt is required` (missing, blank, not a string, or the body
is not valid JSON), 413 `prompt is too long`, or 413 `request body is too
large` for a body over 256 KB (checked from `Content-Length`, or while the
body is read, before it is parsed).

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

There is no paging or filtering yet.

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
worker could write the revision; the task is left as it was. Messages to
tasks that are still running are refused rather than queued. Checks run in
this order: body size, note, then the task, so a missing note on an unknown id
answers 400, not 404.

```bash
curl -s -X POST http://127.0.0.1:4400/api/tasks/$ID/message \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"note":"Make it shorter"}'
```

## Stop a task

`POST /api/tasks/:id/stop`, no body.

**200** with the task, now `stopped`. The model call in flight is cancelled,
unfinished sub-tasks get a `stopped` event, and a reply that arrives late is
ignored. A task that is only being revised after a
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

## Other endpoints

These exist for the web UI and are not covered by the terminal client.

| Endpoint | Reply |
|---|---|
| `GET /api/health` | `{ "ok": true }`; needs no token |
| `GET /api/info` | `{ "name", "version", "auth", "providers", "slots" }`: the brand name, the version, `"token"` or `"off"`, each provider's status, and the model chosen for each slot |
| `GET /api/models` | `{ "models", "slots" }`: every known model with its roles, skills, scores and whether it is online |
| `POST /api/models/refresh` | Asks every provider for its models again, then replies as `GET /api/models` plus `providers` |
| `GET /api/doctor` | Owner only. `{ "checks": [{ "name", "ok", "detail" }] }`: models, worker, sandbox, memory, skills, jobs, Telegram, Discord, and a Hermes folder to import. `ok` is `null` for optional parts. `annex doctor` prints it |
| `POST /api/import/hermes` | Owner only. Body `{ "from"? }`, else `~/.hermes` of the account the core runs as. Memories become notes, skills Hermes did not ship wait for approval, and its jobs are listed: `{ "notes", "notesSkipped", "skills", "skillsSkipped", "jobs" }`. Hermes is left as it was. `annex import hermes` calls it |
| `POST /api/schedules/:id/hook` | Owner only. Gives a job a new webhook secret (the old address stops working) and replies with the job |
| `POST /api/hooks/:id/:secret` | Needs no token: the secret in the address is the proof. Starts the job, with the request body (up to 8,000 characters) passed to it as outside data. `202 { "ok", "job" }`, or `404` for a wrong address. Anyone with the address can start the job, so give webhook jobs the least access that works. With `server.auth` `"off"` a webhook works only when called directly on this machine: a request with a forwarding header gets `403`, as every route does in that mode |

A job with `"every": "hook"` runs only when its webhook is called; it gets a
secret when it is made. A job may also carry `"web": { "search": true, "sites": ["bbc.co.uk", "*.github.com"] }`
to search and read those sites by itself (`"*"` for any public site; home,
lab and Tailscale addresses are always refused).

## Not there yet

- **Diff.** The ROADMAP lists a job's diff. Tasks produce text answers only;
  there are no sandboxes, worktrees or file edits yet, so a diff has no
  meaning today. It comes with the sandboxes.
- **Token scopes**, rotating the owner token, and token expiry. Every token
  can do everything except manage tokens. To replace the owner token, stop the
  core, delete `owner-token` and start it again.
- Per-task event streams and paging.
