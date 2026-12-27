# Phone app

This page is about the web app. The native app for Android and iPhone, which
shows the same views and pairs with a code, is in [MOBILE.md](MOBILE.md).

The core's own web app, installed to the home screen, is the phone client
(see "Phone and remote access" in [DECISIONS.md](DECISIONS.md)). Chats are on
the front page (`/`), as on a computer. A chat can be open on both at once: both
follow it live, and either can type into it, stop it and answer what it asks.
The chat list is fetched again every 15 seconds and when the page comes back
into view. Tasks have these views at `/#phone`:

- **Approvals**: every command waiting for an answer, across all running and
  queued tasks, with the command and the reason. Approve once or deny, with an
  optional note. Finished tasks waiting for your review are listed under them
  and open the task, where Approve and Reject are.
- **Ask**: start a task, then follow it.
- **Follow**: every task with its status; open one for its live timeline,
  result and actions (stop, cancel, approve, reject, answer).
- **Runs**: training runs with their status, latest metrics and the rules
  that fired. Open one for its metrics, notes and the end of its log, pick two
  to compare, stop a run Annex started, or ask for a fix (for a run that allows
  the fix action; the job starts only after you approve it).
- **Watchers**: each watcher's last state, last alert and recovery. Read-only.

Runs and watchers are for the owner token; with a named token those two views
only say so.

It uses the same routes as the desktop web app and keeps up through the same
event stream (`GET /api/events`), and also reloads when the app comes back to
the foreground, when the network returns and every 15 seconds while it is
visible. The desktop web app links to it as **Phone**.

A note on an approval goes on the task timeline with the answer. The job
itself is only told yes or no.

## Reaching the core from a phone

There is no relay. Use one of:

- **Tailscale**, with an HTTPS name for the core (for example through
  Tailscale Serve), listed in `server.allowedHosts`, with `server.auth`
  `"token"`.
- **The Cloudflare Tunnel** from [REMOTE.md](REMOTE.md), which already needs
  token auth and an allowed host name.

Use HTTPS. Browsers allow installing, the service worker and push only on
HTTPS (or `localhost`), so `http://` to a Tailscale address shows the app but
cannot install it or turn notifications on.

## Connecting a phone

**Settings**, **Phone** on the computer shows a QR code. It holds the address and a
one-time code (`https://name/#pair=CODE`), never a token. The code ends after five
minutes, one use or ten wrong tries. The part after `#` is not sent to the server,
and the page takes it out of the address before it uses it. The code can also be typed
on the sign-in page, which a home-screen app may need: it can have cookies of its own.

The phone then holds a secret of its own in a cookie that scripts can't read
(`annex_device`: HttpOnly, SameSite=Strict, and Secure over HTTPS). It lasts a year and
through restarts; the core keeps only its hash, in `tokens.json`. A connected phone is
the owner, so it can do what the owner can, except that it can't:

- connect or remove phones, or make, list or end tokens
- change `server.allowedHosts`, or open folders outside the list

The secret works only as that cookie, not as a token. **Remove** in the same panel ends
it at once, along with anything the phone has open. Signing out on the phone does too.

`POST /api/pairing` with `{"browser": true}` makes such a code. Without it the code is for
the native app and gives a named token, as before.

The owner token and named tokens still work on the sign-in page. A named token cannot
turn on notifications, answer a question about a command that publishes, or act on the
owner's chats.

## Installing

- **Android, Chrome**: open the address, then Install app (or Add to Home
  screen) from the menu.
- **iPhone and iPad, Safari**: open the address, Share, Add to Home Screen,
  then open the app from the home screen. Web Push on iOS and iPadOS needs
  16.4 or newer and works only in the app added to the home screen.

The name on the home screen is `brand.name` from the config, served in
`/manifest.webmanifest`. That file needs no token, because browsers fetch it
without credentials, so anyone who can reach the core can read the brand
name. The icons are the existing `icon.svg` and PNGs made from it
(`apps/web/public/icon-192.png`, `icon-512.png`).

## Offline

The service worker (`/sw.js`, made at build time from `apps/web/public/sw.js`)
caches only the app shell: the page, the built script and style files and the
icons. It never caches or answers API requests, requests with a query string,
other sites or anything else. The page is fetched from the network first and
falls back to the cached copy offline; built files come from the cache. A new
build gets a new cache name and the old one is removed. Without a connection
the app opens but shows an error until the core answers.

## Notifications

Tap **Turn notifications on** in the installed app and allow them. This needs
the owner (a named token gets 403). A notification is sent when a task asks
for an approval, finishes or fails. It says only "Approval requested", "Task
finished" or "Task failed"; tapping it opens that task. Alerts from runs and
watchers, and bottleneck warnings, arrive too: "Run alert", "Watcher alert" or
"Bottleneck warning", and tapping one opens Runs or Watchers. During quiet
hours (`quietHours`) none are sent; when they end one "Alerts held during quiet
hours" arrives for all of them. The prompt, command,
result, error and note, and the name or metrics of a run, are never in it. A notification can arrive after the
question was answered somewhere else.

The Watchers tab, and Watchers in the chat's side panel, have a switch each for
pushed run alerts, watcher alerts and bottleneck warnings. They hold for all your
devices; approvals, finished tasks and failed tasks are always pushed.

Turn notifications off on the device before you stop using it: signing out
ends the session but not the browser's push subscription.

How it works:

- The core makes a VAPID key pair (P-256) on first use and keeps it, with the
  list of subscriptions, in `<dataDir>/push/` (`push-vapid.json`,
  `push-subscriptions.json` and `push-alerts.json`; files mode 0600, folder 0700 on Linux and macOS;
  on Windows the data folder's permissions apply). The private key is never
  sent or logged. Deleting the folder makes a new key; each phone then has to
  turn notifications on again.
- Payloads are encrypted with RFC 8291 (`aes128gcm`) and signed with RFC 8292
  VAPID (ES256), both with `node:crypto`; no npm package is used. The tests
  check the encryption against the RFC 8291 example, byte for byte.
- Subscription endpoints must be `https` on the default port with no user
  name, password or fragment, and their name must resolve only to public
  addresses: loopback, private, link-local, carrier-grade NAT (which includes
  Tailscale), and documentation ranges are refused. This is checked when a
  phone subscribes and again before every send, and the connection goes to
  the address that was checked.
- Each send gives up after 5 seconds, reads at most 4 KB of the answer, and
  follows no redirect. At most 32 subscriptions are kept and 64 sends run at
  once. A 404 or 410 from the push service removes that subscription. A failed
  send is logged as a count, never with the endpoint, and never fails the task.
- The push service of the phone's browser (Apple, Google or Mozilla) carries
  the message, so the core needs outbound HTTPS to it even when the phone
  reaches the core through Tailscale. It sees when messages are sent and
  their size, not their content.
- The VAPID subject is `https://` plus the first `server.allowedHosts` entry
  (`https://localhost` without one).

## Tested and not tested

Connecting: tests cover used, ended and wrong codes, a removed phone and its open
connections, restarts, signing out and another site's page. It was tried with two
browser windows on one computer, one at phone width. Not tried: a real phone, Tailscale
Serve, a tunnel, or an iPhone's home-screen app. Chats don't send push notifications yet.

Tested here: the encryption against the RFC example, the VAPID signature, the
endpoint checks, the storage, the routes and their owner check, delivery to a
local fake push service on 127.0.0.1 that decrypts what it receives, the HTTPS
sender connecting to the checked address, the service worker's caching and
notification rules, and the inbox logic. Not tested: installing on a real
phone and delivery through Apple's, Google's or Mozilla's push services.
