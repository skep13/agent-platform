# Connectors

The core starts configured connectors through `ConnectorRegistry`. A connector
implements `start(signal)`, `stop()`, `status()`, `send(channel, text)` and
`confirm(question, signal)`. Inbound owner messages go through `ConnectorService`
to read-only unattended chats or the existing job runner. Job work and command
approval answers use the existing task timeline and action log.

Telegram and Discord keep their existing implementations. They can move onto
this interface later. No new SDK or runtime dependency is required.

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
    channelId: null
    appTokenEnv: ANNEX_SLACK_APP_TOKEN
    botTokenEnv: ANNEX_SLACK_BOT_TOKEN
```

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

## Messages and owner rules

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
A configured channel receives approval prompts; otherwise they go to the first
owner's DM. Only a configured owner in the original approval conversation and
workspace can answer. Allow once and Deny buttons settle a pending request once.
Timeout, shutdown, cancellation or a delivery error denies it. An answer in the
web app or CLI cancels the Slack request through the existing approval signal.
Once settled, the approval message is edited with
[`chat.update`](https://docs.slack.dev/reference/methods/chat.update/) to replace
the buttons with the outcome; if that edit fails, the old buttons stay but are
inert. Existing scheduled
jobs retain their Telegram/Discord delivery and approval behavior.

Security: every configured owner can authorize commands, including publish
operations. Choose these IDs as carefully as the install's owner token. Channel
members can read prompts, results and approval questions posted in that channel,
even though they cannot issue requests or answer buttons. Prefer owner DMs or a
private channel restricted to owners.

## Limits and recovery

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
