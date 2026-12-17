# ACP client bridge

`annex acp` is an optional [Agent Client Protocol](https://agentclientprotocol.com/protocol/v1/overview)
v1 agent over stdin/stdout. It complements the installable phone app and its
approvals inbox. The core, models, repository worktrees and approval policy stay
on the server. This command adds no model or protocol SDK dependency.

Build the CLI with `npm run build`, then configure an ACP client to launch the
installed `annex` executable with these arguments:

```json
{
  "command": "annex",
  "args": ["acp", "--repo", "my-project"]
}
```

This is a command/arguments example, not a client-specific configuration file.
For a source checkout, use `node` as the command and an absolute path to
`packages/cli/dist/main.js` as the first argument, followed by `acp` and its
options. On Windows this also avoids relying on a client to execute an npm shim.

Use `annex repos` to find allowed repository names. `--repo` selects a name on
the server and is useful when the client's checkout path differs from the
server's. Without it, `session/new.cwd` must exactly match a path returned by
`/api/repos`, and the bridge asks the core for that listed path, so two allowed
repositories with the same folder name stay distinct. The command never opens an
arbitrary folder supplied by a client.
`cwd` must still be absolute when `--repo` is supplied. Additional directories,
custom system prompts and client MCP servers are rejected.

The server address and token use the same lookup as other CLI commands:
`--server` or `ANNEX_SERVER`, and `--token`, `ANNEX_TOKEN` or eligible local token
files. Prefer environment configuration over a token in process arguments. Like
the other commands, `annex acp` warns on stderr when it would send a token over
plain http to another machine.
Remote access for this optional client goes over Tailscale, not a relay. Configure
an authenticated server and its allowed hosts as usual. Tailscale encrypts its
network transport; never expose an unauthenticated core to the internet. The ACP
client inherits the authority of the configured token, including approval rights.
No credentials are exchanged over ACP or printed. Startup diagnostics go to
stderr; stdout carries only newline-delimited JSON-RPC during ACP operation.

## Supported flow

- `initialize` returns protocol version 1 with honest capabilities: no session
  loading, images, audio, embedded context or client MCP support. Authentication
  is configured before launch, so no interactive auth method is advertised.
- `session/new` creates a build-mode chat in a server-managed repository
  worktree. Its chat ID becomes the ACP session ID. Conversations and tool
  activity remain on the core chat timeline and can be viewed in the own app.
- `session/prompt` sends text or resource links to that chat and streams
  `session/update` notifications until the turn finishes. Resource links become
  text references; this bridge does not fetch files or URLs on the client.
  A prompt over 20,000 characters is refused before it reaches the core.
  Follow-up prompts use the same chat. Each prompt first reads the chat's resume
  point from the core, so a chat that the core reloaded after a restart (and
  whose event numbers start again from zero) keeps working.
- Text becomes `agent_message_chunk`; tool starts and results become `tool_call`
  and `tool_call_update`. Unified patches from the chat diff endpoint appear as
  fenced diff text in an edit tool call. They are not native ACP full-file diffs,
  because the core endpoint supplies patches rather than old/new file contents.
- Approval questions use the `tier` and `everyTime` fields of the core's chat
  `approval` event. A question in the `publish` tier (a command that can reach
  the network or publish something) is never sent to the ACP client: it appears
  as a pending tool call that waits for the owner in the Annex app, and the
  stream keeps going. Other questions become `session/request_permission` with
  allow once, always allow this program, and deny options; the always option is
  left out when the core asks every time. Selected choices return to the core
  approval endpoint. Cancelled, unknown or failed replies deny permission.
  Unanswered requests time out after 60 seconds and deny.
- The bridge keeps reading core events while a permission request is open. If
  the question is answered in the Annex app first, or the turn ends, the bridge
  sends `$/cancel_request` for the open request and reports the core's decision
  as a `tool_call_update`. A late client answer that the core no longer needs
  (404 or 409) is treated as already answered. If the core refuses the client's
  answer for the token (403, for example a named token), the question stays
  with the owner in the Annex app and the turn continues. Approval rights are
  decided by the core for every answer.
- `session/cancel` stops the core chat turn and completes the prompt with
  `cancelled` once the core reports the stopped turn, or after 10 seconds if it
  does not, so a follow-up prompt does not collide with a turn that is still
  stopping. It works while permission is pending, and a cancel that arrives
  after the core already finished still completes with `cancelled`. A turn
  stopped from the Annex app also completes with `cancelled`. Each prompt only
  reports events after the core echoes that prompt, so a late event from an
  earlier turn never shows up in the next one. EOF, SIGINT, SIGTERM and SIGHUP
  stop active turns before the bridge exits (on Windows a killed process cannot
  catch SIGTERM or SIGHUP, so there the editor closing stdin or stdout does it);
  when stdout closes, the bridge does the same with a 3 second cap before it exits. Changes stay in the server
  worktree; apply them through the own app or chat workflow, not an automatic
  merge from this bridge.

Only one prompt per session may run at once. A connection permits 64 sessions,
128 concurrent operations and messages up to 1 MiB. Unknown methods, malformed
JSON and invalid parameters produce JSON-RPC errors. A core refusal is reported
with its HTTP status and a fixed description, never the core's own error text.
A broken core stream is
reported as an error and triggers a stop attempt; it is not silently retried.
Reconnect using the own app to recover an existing chat. This bridge does not
implement `session/load`, client filesystem operations or client terminals.

## Verification and limits

The throwaway proof used the official `@agentclientprotocol/sdk` 2.15.0 stable v1
agent and client over child-process stdio. Integration tests use a fake ACP
client over streams and a fake HTTP core on loopback, covering prompts, tool and
patch updates, permission decisions, owner-only and app-answered approvals, core
restarts, cancellation, signals, a closed stdout and malformed messages. The
approval routing was also run against a real core chat service with a scripted
model on loopback.

T3 Code itself was not tested. Its custom-command configuration and ACP transport
integration remain unverified; this document does not claim compatibility with
its desktop or mobile apps. Zed's UI, real models, and real Windows/macOS clients
were not tested either. Do not use third-party client names or logos as branding.
