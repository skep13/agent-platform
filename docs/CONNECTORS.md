# Connectors

Slack, Matrix and a signed webhook can bring Oriel into the apps you already
use. All are off until you turn them on in `config.yaml`.

The core starts configured connectors through `ConnectorRegistry`. A connector
implements `start(signal)`, `stop()`, `status()`, `send(channel, text)` and
`confirm(question, signal, waitMs, ownerOnly)`. Inbound owner messages go through `ConnectorService`
to read-only unattended chats or the existing job runner. Job work and command
approval answers use the existing task timeline and action log.

Telegram and Discord are on the registry for starting, stopping, status and the
approval questions of jobs (`bot-connectors.ts`). Their setup, pairing, access
level and chats stay their own. No new SDK or runtime dependency is required.

## Which app is asked

A question of a job nobody is watching goes to one app: the first that is
connected of Slack, Matrix, the webhook, Discord, Telegram. If that app loses
its connection, the next question goes to the next one. The web app and the
command line can always answer too, and the first answer counts.

A scheduled job with the `ask` level asks the same way: the first connected app,
and on Discord or Telegram when none of the others is. It has no other place to
be answered, so no answer is a no. Questions only the owner may answer stay
marked as such. A Telegram or Discord chat asks in that app only.

`GET /api/info` lists every connector with its state. For Discord and Telegram
`stopped` also means not set up or nobody paired.

## Slack setup

1. Create an internal Slack app in the workspace you own. Enable Socket Mode
   and generate an app-level token with
   [`connections:write`](https://docs.slack.dev/reference/scopes/connections.write/). Enable Interactivity.
   Neither events nor button actions need a public request URL in Socket Mode.
2. Add bot scopes `chat:write`, `im:write`, and `im:history`. Subscribe to the
   bot event `message.im`. Enable the App Home Messages tab and allow users to
   send messages to the app.
3. For a configured public channel, also add `channels:history` and subscribe to
   `message.channels`. For a private channel, use `groups:history` and
   `message.groups`. Invite the bot to that channel. No channel-join scope is
   needed because the owner invites it.
4. Install or reinstall the app after changing scopes. Set the app-level token
   and bot OAuth token in the service's environment, using the variable names
   below. Never put tokens in YAML, chat, a job prompt or command arguments.
5. Copy the workspace ID and your Slack member ID into config. Restart the core.
   Check the authenticated `GET /api/info` response for connector state and
   sanitized errors.

```yaml
connectors:
  slack:
    enabled: true
    teamId: TWORKSPACE
    ownerIds: [UOWNER]
    approverId: UOWNER
    channelId: null
    appTokenEnv: ANNEX_SLACK_APP_TOKEN
    botTokenEnv: ANNEX_SLACK_BOT_TOKEN
```

`approverId` names the one owner who answers approval questions, and must be in
`ownerIds`. Without it that is the first of `ownerIds`. **Changed on 2026-12-23:**
before, any of `ownerIds` could answer. Settings from before keep working, but
only the first owner answers now; with more than one owner and no `approverId`
the core says so in its log at the start.

`channelId: null` accepts owner DMs only. A channel ID such as `CCHANNEL`
additionally enables that one channel. Workspace and member IDs are required,
including when `enabled` is false. The example config leaves Slack disabled.

The transport opens a temporary WebSocket with the app token using
[`apps.connections.open`](https://docs.slack.dev/reference/methods/apps.connections.open/).
The bot token is used for
[`chat.postMessage`](https://docs.slack.dev/reference/methods/chat.postMessage/),
`chat.update` and
[`conversations.open`](https://docs.slack.dev/reference/methods/conversations.open/).
See Slack's [Socket Mode guide](https://docs.slack.dev/apis/events-api/using-socket-mode/),
[button payload reference](https://docs.slack.dev/reference/interaction-payloads/block_actions-payload/),
and [rate-limit rules](https://docs.slack.dev/apis/web-api/rate-limits/).

## Matrix setup

1. Make an account for the bot on your homeserver. It must not be your own
   account: the connector refuses a token that belongs to one of `ownerIds`.
2. Make a room **without encryption** and invite the bot. Accept the invitation
   with the bot's account; the connector does not join rooms by itself. The
   connector cannot read encrypted rooms, and stops using a room when encryption
   is switched on. Many apps encrypt new private rooms by default and it cannot
   be switched off again, so check this when you make the room.
3. Put the bot's access token in the service's environment, as
   `ANNEX_MATRIX_TOKEN` or the name you give in `tokenEnv`.
4. Copy the room's internal ID, which starts with `!` (not the `#` address), and
   your full user ID into the config. Restart the core.

```yaml
connectors:
  matrix:
    enabled: true
    homeserver: https://matrix.example.org
    roomId: "!room:example.org"
    ownerIds: ["@owner:example.org"]
    tokenEnv: ANNEX_MATRIX_TOKEN
```

The homeserver must be an `https` address, or `http` on this machine. The
connector uses the client-server API: `account/whoami`, `joined_rooms`, `sync`
with a filter for the one room, and `send` with a transaction ID, so a repeated
request does not post twice. See the
[Matrix specification](https://spec.matrix.org/latest/client-server-api/).

A question is one message, and it is answered with a reaction on that message:
✅ allows it once, ❌ refuses. Only a reaction by the first ID in `ownerIds`
counts. The other owners can chat and start jobs, but cannot answer questions.
The bot adds both reactions itself, so you only have to tap one.

When the homeserver refuses a post (`403`), the connector shows as not connected
with the reason, and a job's question stays open in the app instead of counting
as a no. It connects again once the bot may post. After a room upgrade it stops
too: it never follows to the new room by itself. Invite the bot there, accept,
set the new `roomId` and restart the core.

## Signed webhook setup

For an app of your own, an automation tool, or a chat app that has no connector
here. The core posts to one address, and that service posts back to the core.

1. Make a secret of 24 to 64 random bytes, in base64 with `whsec_` in front:
   `node -e "console.log('whsec_' + require('crypto').randomBytes(32).toString('base64'))"`.
2. Put it in the environment of the core, as `ANNEX_WEBHOOK_SECRET` or the name
   in `secretEnv`, and in your service. Both sides sign with it.
3. Set the address of your service and restart the core.

```yaml
connectors:
  webhook:
    enabled: true
    url: https://bridge.example.org/annex
    ownerIds: [ann]
    secretEnv: ANNEX_WEBHOOK_SECRET
```

`url` must be `https`, or `http` on this machine, with no user name, password, `?` or `#` in it.

Every request in both directions is a JSON `POST` with three headers, as in
[Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md):
`webhook-id`, `webhook-timestamp` (seconds since 1970) and `webhook-signature`,
which is `v1,` and the base64 HMAC-SHA256 of `<id>.<timestamp>.<body>` with the
decoded secret as key. Check it in your service before you believe a request.

The core sends these to `url`, and takes any 2xx as received. Redirects are not
followed. After a `410` it sends nothing more, also after a restart: change
`url`, or set `enabled: false`, restart, set it to `true` and restart again.

| `type` | Other fields | Meaning |
|---|---|---|
| `hello` | | Sent at the start and every minute, to see that the address works |
| `text` | `channel`, `text` | An answer or a job's result for that channel; alerts have the channel `alerts` |
| `question` | `question` (its ID), `user`, `text`, `expiresAt` | Ask this person; show the whole text |
| `closed` | `question`, `user`, `outcome` (`allowed`, `denied` or `closed`), `text` | The question no longer waits |

Your service sends these to `POST /api/connectors/webhook` on the core:

| `type` | Other fields | Meaning |
|---|---|---|
| `message` | `user`, `channel`, `text` | What an owner wrote. `channel` is your own name for the conversation, and answers come back with it |
| `answer` | `question`, `user`, `answer` (`allow` or `deny`) | That person's answer to that question |

`202` means taken, `200` with `repeated` that this ID was taken before. `400` is
a request that makes no sense, `401` a wrong signature or time, `403` a person
who is not in `ownerIds` or was not asked, `409` a question that is not waiting,
`413` one that is too large, `429` too many at once, `503` a connector that is
stopped or cannot note down the ID.

- The address needs no token: the signature is the proof. It exists only while
  the connector is on. From another machine the core's host name must be in
  `server.allowedHosts`, and a proxy or tunnel needs `server.auth: token`.
- A request is refused when its time is more than five minutes off, or before
  this start of the core. The start is counted in time that has passed, so a
  clock that is set back later does not shut requests out. For another try after a while, sign again with a new
  time and the same ID.
- Each ID counts once for 30 days, also over a restart: the core keeps them in
  `webhook-seen.json` in its data folder, up to 50000, which is about 1666 a day.
  When that is full it answers `429` and says in its log until when. The IDs are
  not dropped earlier, because a retry signed again has a new time and only its
  ID shows that it is the same. A refused request does not use up its ID. If the file is damaged,
  the core refuses everything for the first five minutes and says so in its log.
- A message that got `202` is kept in the same file, as plain text, until the core
  begins on it, so one that was waiting when the core stopped or crashed is done
  at the next start. One it had begun is not done again: a chat answer that was
  being written is lost, and a job it started is in the job list. Messages of someone no longer
  in `ownerIds` are dropped, and so are all of them when the core starts with the
  connector off.
- **Your service decides who `user` is, and the core believes it.** Whoever has
  the secret can answer every question. Send an `answer` only for a button that
  person pressed on that question, never for words they typed or forwarded.

## Messages and owner rules

Matrix and the webhook start the same read-only chats and `job:` jobs with the
`ask` tier as Slack, described below, and:

- Only IDs in `ownerIds` are answered. Everyone else is ignored.
- An answer belongs to one question and one person, the first in `ownerIds`. No
  answer in ten minutes, a stop or a question that cannot be delivered is a no.
- Words are never a yes, whether typed, quoted, replied or forwarded: only the
  reaction, or the signed `answer`. When an app puts the message replied to at
  the top of a Matrix reply (`> <@name:server> ...`), that part is cut off before
  the message is read. Other lines with `>` stay. Edits are ignored.
- What looks like a secret, and the connector's own token, is replaced by
  `[secret hidden]` in what is posted. A question that holds one is not posted.
  The app gets a note that a question is waiting, and you answer it in the web
  app or the command line. For a scheduled job, training run or watcher,
  which can ask nowhere else, that counts as a no. This is a guess from the shape
  of the text, as in
  [API.md](API.md#secrets-are-masked), and can miss one.
- Alerts go to the Matrix room, and to the webhook with the channel `alerts`.
- Everyone in the Matrix room, and the people who run the homeserver, can read
  questions, results and alerts.

### Slack

Send ordinary text to chat. Chats read the shared drop folder and cannot edit,
run commands, save memory or manage schedules. `tasks.workspace` must be set to
use chat. A `job: describe the work` message starts a job with the existing
`ask` permission tier and returns its task ID. Results and later revisions go
back to the originating conversation. Use the existing web app or CLI to
approve the final result, revise, stop or manage a job. `/job description` is
also understood if delivered as message text, but Slack may intercept slash
commands. `/new` resets a conversation if delivered as message text.

Only configured `ownerIds` in the configured `teamId` can send requests. Bots,
message subtypes (including edits), group DMs, other workspaces and unrelated
channels are ignored. Every envelope with an envelope ID is acknowledged before
processing, including ignored events. Repeated event IDs are deduplicated in a
bounded, in-memory cache. Each owner's conversation is processed in order;
button answers bypass that queue.

When Slack is connected, unattended job command approvals go there first, with existing
Telegram/Discord remote approval behavior as fallback when Slack is disconnected.
A configured channel receives approval prompts; otherwise they go to the
DM of the one owner who answers (`approverId`, or the first of `ownerIds`). Only
that owner, in the original approval conversation and workspace, can answer. Allow once and Deny buttons settle a pending request once.
Timeout, shutdown, cancellation or a delivery error denies it. An answer in the
web app or CLI cancels the Slack request through the existing approval signal.
Once settled, the approval message is edited with
[`chat.update`](https://docs.slack.dev/reference/methods/chat.update/) to replace
the buttons with the outcome; if that edit fails, the old buttons stay but are
inert. Scheduled jobs
ask here too, and still send their results to Telegram or Discord.

What looks like a secret, and the connector's own tokens, is replaced by
`[secret hidden]` in what is posted, and a question that holds one is not posted,
as on Matrix and the webhook.

Security: the owner who answers can authorize commands, including publish
operations, and every configured owner can chat and start jobs. Choose these IDs
as carefully as the install's owner token. Channel
members can read prompts, results and approval questions posted in that channel,
even though they cannot issue requests or answer buttons. Prefer owner DMs or a
private channel restricted to owners.

## Limits and recovery

### Matrix and webhook

- One room or one address per core. No attachments.
- Messages up to 16000 characters; longer results are clipped with a notice. A
  question that does not fit in one message is refused.
- 100 waiting messages and 100 open questions. Rate limits (`429`) are honoured
  as on Slack; a Matrix `retry_after_ms` counts too.
- Messages written in the Matrix room before the core started are not read. After
  a lost connection it reads on from where it was. When more happened than one
  answer of the homeserver holds, it reads the rest from the room's history, only
  what owners wrote, up to 1000 messages and reactions. When that fails, or more
  than 100 messages wait, it says in the room that something was missed.
- A webhook address that fails is tried again after one second, and then less
  often, up to once a minute. Lost messages are not sent again.
- Chats, reply channels and open questions are in memory, as on Slack. Webhook
  messages that wait are not.
- Tested with local stand-in servers only. No real homeserver or webhook service
  has been used.

### Slack

- One configured workspace and one optional channel per core. No attachments,
  threads, Slack slash-command registration, org-wide installs or OAuth setup UI.
- Posted text escapes Slack's control characters `&`, `<` and `>`, so results
  cannot mention people, `@channel` or `@here`.
- Incoming messages are capped at 16000 characters. Results are clipped to that
  size with a notice and sent in 3000-character chunks. Approval questions are
  shown in full up to 16000 characters; larger questions are refused.
- At most 100 queued incoming messages, 100 pending approvals and 1000 tracked
  connector jobs. Overload is refused or reported in sanitized connector status.
  Approval requests expire after ten minutes.
- Event deduplication keeps the latest 2000 IDs. Chats, source-to-job delivery
  mappings and approvals are in memory. A restart loses those mappings and does
  not replay missed results; the job and its timeline remain in the core.
- A link that receives no frame for three minutes is treated as dead: the
  connector reports itself as connecting, so approvals use the Telegram/Discord
  fallback, closes the old socket and reconnects through the same backoff. Node's
  WebSocket does not expose protocol pings, so a workspace with no traffic
  reconnects at that interval and the fresh connection restores the link.
- Rotating tokens (`xoxe.` prefixes) are not supported.
- Tokens must start with `xapp-` (app token) or `xoxb-` (bot token). Any other
  value is never sent and status names only the variable. A missing variable
  is reported separately from a connection failure.
- Text is split into 3000-character pieces on grapheme boundaries, and on code
  point boundaries for a single oversized grapheme, so pairs are never cut.
- An empty `connectors:` key counts as no connectors.
- Connections refresh on disconnect messages or closure. Failed reconnects use
  exponential backoff from one second to one minute, resetting after a connection
  lasts one minute. HTTP calls time out after 20 seconds. HTTP 429 honors
  `Retry-After` for up to three retries, with waits capped at one hour; longer or
  invalid values fail closed. Retries and waits stop on cancellation.
- Result delivery failures set transport status or log a generic delivery error.
  There is no durable outbound queue. Check the task timeline for the full result.
- Tokens are read only from the named environment variables. API response bodies,
  socket addresses and token values are excluded from errors, status and logs.
- Tests use a local HTTP and WebSocket fake on 127.0.0.1. A real Slack installation
  has not been tested. The production connector always uses Slack's HTTPS API and
  secure Slack WebSocket hosts.
