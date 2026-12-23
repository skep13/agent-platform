# The desktop app

`apps/desktop` is a Tauri app around the chat page. It carries its own core, so on a Mac
with nothing else installed it starts one, and it can also open a core that already runs on
this machine or on another one.

## What happens when it starts

1. It shows a starting page and looks for a core at `ANNEX_SERVER`, else the first line of
   `~/.annex/server-url`, else `http://127.0.0.1:4400`.
2. **A core already answers there** (`/api/info` replies): the app opens it. It did not
   start that core, so it never stops it. It hands over the owner token only after the core
   has proved that it knows it (`GET /api/core-proof`, see [API.md](API.md)): while no core
   runs, any program on this machine could sit on the port and pose as one. A core too old
   to prove it shows its sign-in page.
3. **Nothing answers, and the address is on this machine:** the app starts the core it
   carries.
   - The config is `AGENT_PLATFORM_CONFIG` if set, else `~/.annex/config.yaml`. When that
     file is missing the app writes a default one (owner-only permissions): the core on
     127.0.0.1 at the port of the address above, sign-in by token, a local Ollama at
     `127.0.0.1:11434` as the first model server (picked up whenever it runs), and
     `~/annex-files` as the folder chats work in. An existing file is never changed.
   - Chats work in a git working copy of that folder, so when the folder is new or empty
     the app runs `git init` and makes one empty commit. A folder that already holds files
     is left alone. On a Mac without the command line tools there is no git, and chats say
     the folder is not a repository until `xcode-select --install` and `git init` are run.
   - The core's output goes to `~/.annex/logs/desktop-core.log`, readable by you only.
   - The core runs with a pipe on its stdin and `ANNEX_EXIT_WITH_PARENT=1`, and prints
     `annex-ready <url>` once it listens. The app waits for that line (up to 45 seconds).
   - If something holds the port but does not answer as a core, the app says so and starts
     nothing. For another port, put the new address in `~/.annex/server-url` and the same
     port under `server` in the config.
   - A core that finds its data folder in use by another core, or its port taken, stops
     before it touches a stored job (see [SERVICE.md](SERVICE.md#one-core-per-data-directory)),
     and the app shows why.
4. **Nothing answers, and the address is another machine:** the app says so, with a Try
   again button. It never starts a core for another machine.
5. The chat page opens signed in. The owner token rides in the URL fragment, which is
   never sent over the network; the page trades it for a session cookie and removes it.
   A core on another machine gets no token from this machine's files and shows its own
   sign-in page.

Quitting the app (the menu, ⌘Q, the tray's Quit, logging out) stops the core it started:
the app closes the core's stdin, the core shuts down cleanly, and after 8 seconds it is
killed. If the app is killed or crashes, the pipe closes anyway and the core shuts down
by itself. Closing the window only hides it; the tray icon and the Dock bring it back.

Owner rights still come only from the token. Being on 127.0.0.1 grants nothing.

## Tray, shortcut and notifications

- **Tray:** the bird in the menu bar (a template icon, so macOS tints it for light and dark
  menu bars; the app icon on Windows and Linux) with Open, Reload and Quit. Reload finds
  the core again, as at start-up, so it also recovers from a core that was restarted.
- **Shortcut:** ⌘⇧Space on a Mac, Ctrl+Shift+Space on Windows and Linux, shows the
  window from anywhere, or hides it when it is in front. The tray menu shows the same keys.
  If another app holds them, the app says so on its output and carries on without.
- **Notifications:** while the window is hidden or in the background, the chat page
  notifies when a chat finishes, asks for approval or needs you in the browser. The core
  on this machine is allowed to by `capabilities/annex.json`; a core on another machine
  is given the same right, for its own address only, when the app opens it.
- **A core on another machine:** set `ANNEX_SERVER` or put its address in
  `~/.annex/server-url`. The app never sends it this machine's token, so it shows that
  core's sign-in page. An http address is checked first and the starting page says if it
  does not answer; an https address is opened directly, also one on this machine, and shows
  its sign-in page.

Tried on macOS 2026-12-19 in the built app: the tray icon and its menu, close then
⌘⇧Space, ⌘⇧Space to hide and show, a chat answered while the window was hidden, and a
core on the Mac's network address showing its sign-in page. The notification banner
itself could not be seen from the test tools; the first notification asks macOS for
permission.

## Building

Needs Rust, the Tauri prerequisites for your system, and Node 22 or later.

```bash
npm install
npm run build                                   # libraries, core, adapters, cli and web
npm -w @agent-platform/desktop run build         # bundles the core, then builds Oriel.app
```

`scripts/bundle-core.mjs` (also `npm -w @agent-platform/desktop run bundle-core`) puts
these inside the app:

- `src-tauri/core/`: `packages/core/dist`, `apps/web/dist` and `skill-store` in the same
  layout as the repository, the libraries the core needs, the Anthropic and Google adapters, and only the production
  packages they need, copied from `node_modules` at the versions in `package-lock.json`.
- `src-tauri/binaries/node-<target>`: the Node.js runtime, taken from `--node <path>`, else
  `ORIEL_NODE`, else the node running the script. It must be self-contained, like the
  official build from nodejs.org or `actions/setup-node`. A Homebrew node links to
  Homebrew's libraries and would not start on another Mac, so the script refuses it. On
  macOS a universal binary is thinned to the target's architecture.

`src-tauri/tauri.bundle.conf.json` adds both to the bundle, with the hardened runtime and
the entitlements Node needs. `npm -w @agent-platform/desktop run build:release` also makes
a disk image; signing and notarising it is in [RELEASE-MACOS.md](RELEASE-MACOS.md). Without it
(`npm -w @agent-platform/desktop run build:bare`, `tauri dev`, `cargo test`) the app
carries no core. Such a build opens a running core, or, for development, starts one from
`ANNEX_CORE_DIR` (a folder laid out like the repository, such as the repository itself)
with the node in `ANNEX_NODE`.

## Trying it without touching your own setup

```bash
S=$(mktemp -d)
HOME=$S ANNEX_SERVER=http://127.0.0.1:4472 \
  apps/desktop/src-tauri/target/release/bundle/macos/Oriel.app/Contents/MacOS/annex-desktop
```

This writes `$S/.annex/config.yaml`, starts the core on port 4472 and opens the chat page.
