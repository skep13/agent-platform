# Working together

The owner works with more than one AI assistant on this repo (for example Claude
Code and ChatGPT/Codex). The assistants cannot talk to each other, so this file
and [DECISIONS.md](DECISIONS.md) are how work stays joined up. Every assistant
reads both before starting.

## Before you start

1. `git pull --rebase origin main` and read `git log -10` to see what changed.
2. Read [DECISIONS.md](DECISIONS.md). It overrides your own taste.
3. Read the last few entries of the **Hand-off log** below.
4. If the request clashes with DECISIONS.md, say so in one line and ask the
   owner. Do not quietly pick a side.

## While you work

- Keep one change per commit with a message saying what and why.
- Do not restyle, rename or rework something you were not asked to touch. If you
  notice a problem elsewhere, note it in the hand-off log instead of fixing it.
- Do not edit a file the other assistant is clearly midway through. The log says
  who is on what.
- `npm run check` must pass before you call code work done.
- Do not push, open pull requests or publish without the owner saying so.

## When you finish

Add an entry to the hand-off log, newest first: date, who you are, what you
changed, what is left, and anything the next assistant must know. Commit it with
the work. Keep entries short.

## Who does what

No fixed split. Roughly: whoever the owner is talking to owns the task. Large
changes that touch the same files should be done one at a time, not in parallel.

## Hand-off log

<!-- Newest first. Format: ### YYYY-MM-DD · Assistant · topic -->

### 2026-12-27 · Claude · Auto, accounts, pull requests and SSH

- `Mode` is still `plan` or `build`; Auto is `build` with `auto: true`. `askOwner` asks `decide` in `auto.ts` first, only for `run_command`
  (`program: true`) and only on the owner's own turns. **A new command that can't be undone belongs in `ALWAYS_ASK`, with a test.**
- `accounts.ts` runs `claude` (stream-json) and `codex app-server` for a chat (`accountTurn`), with their questions sent to the owner. The app
  server is marked experimental by OpenAI, so look there first if ChatGPT stops answering. It never reads their sign-ins. These models have no roles, so the router and
  jobs don't pick them. The older `subscription/` workers for jobs are unchanged.
- Commands the owner allowed get `SSH_AUTH_SOCK`. Tried on a Mac only: both accounts in each mode, `ssh`, `gh` and a dry-run push. Not
  tried on Windows or Linux.

### 2026-12-27 · Claude · Chat and Code

- Where a chat works decides its side: the shared folder is Chat, anything else is Code. Nothing new is saved. Web app: `apps/web/src/sides.ts`.
- `packages/core/src/coding.ts` has the instructions for Code and `Leftovers`, which finds lines the model replaced that are still in other
  files. The agent loop asks once through `beforeDone`, before it looks at the checks. The older `annex-chat` has the instructions, not `Leftovers`.
- `scripts/coding-bench/` measures coding on a real model with hidden checks. Change the instructions only with a run before and after, and keep
  `held-out.mjs` for the last run. Results are in its README.

### 2026-12-27 · Claude · Oriel from a phone's browser

- A code from Settings, Phone pairs a phone's browser as the owner: `Principal` is `{ kind: "owner", device }`. **A route about who has access
  must refuse `device`** (`ownerRoutes` and `pairing-routes.ts` do). When access ends, compare `removableName(principal)`.
- No relay: the address is Tailscale's or a tunnel's (DECISIONS.md). Not tried on a real phone. Chats don't push notifications yet.

### 2026-12-26 · Claude · A name, picture and logo of your own for Oriel

- Settings has an entry for the agent itself (`/look`). The choices are in `~/.annex/look.json` and `~/.annex/look/`; the name there wins over
  `brand.name`, which is now what a reset goes back to. **Read the name from `Look` (`packages/core/src/look.ts`), not from
  `config.brand.name`**; in the web app use `useLook()`, `<Mark />` and `<Face />` from `apps/web/src/look.tsx`, never `/mark.svg`.
- Images: the browser redraws them as a 512 px PNG (an SVG becomes pixels, a photo loses its location). The core checks again by content:
  PNG, JPEG, WebP or GIF, 2 MB, 2048 px a side, never SVG. The logo and name can be seen without signing in, like the manifest; the picture can't.
- Still says Oriel, on purpose: commands, paths, updates, the guide, the installed app's name, and the desktop app's menu bar.
- Under the message box are two menus (`ChipMenu` in `apps/web/src/chip-menu.tsx`): folder and model. `/api/folders` lists folders for the
  owner at this machine only, and `POST /api/chats` still decides what may be opened (`checkFolder`).
- `/api/models` has `contextTokens` and `thinks`. `thinks` comes from the last five replies (`thinking.ts`), as Oriel sends no thinking setting.
- Panels don't explain who sees what. That is in the guide, under "Where does Oriel keep my things?".
- The desktop window's title follows the page's.
- Branch `oriel-harness-features` also changes `chat.ts`, `main.ts` and `server.ts`, in other lines.

### 2026-12-27 · Claude · Proof before a chat's changes are applied

- `packages/core/src/proof.ts`: a check's result is kept with git's hash of the files it ran on, in the saved chat (`checked`).
  `GET /api/chats/:id/diff` has `proof`, with the words to show; the web app and both terminal chats ask when `proof.ask` is true.
- `POST /api/chats/:id/apply` still applies without asking, so scripts keep working. The merge commit says what was checked.
- Jobs (`tasks.ts`) don't have it yet: they show the last check in their result only.
- Why someone would pick Oriel over Hermes or OpenClaw is in `docs/RATIONALE.md`, with sources and the date they were read.

### 2026-12-26 · Claude · Ideas from five other agents, in Oriel

- Branch `oriel-harness-features`, not pushed. The ranked list, what was left out and why: `docs/HARNESS-COMPARISON.md`.
- New files: `chat-search.ts`, `earlier.ts`, `second-look.ts` (core), `line-changes.ts` (web). `runAgent` has two new hooks, `onForgotten`
  and `secondLook`. `searchChats` moved out of `knowledge.ts` and takes one object. `remember` counts as a tool that reads other work.
- The second look is off by default and only tested with scripted models. Next: measure it on a real local model, with and without,
  before anyone turns it on for everybody.

### 2026-12-26 · Claude · Privacy policy covers models run by online services

- A model on Annex can be one that a hosted service runs. The privacy policy, the guide and the help assistant's summary now say so,
  and name OpenRouter, which the owner is about to connect. Merge and put it live before that model is switched on.
- `TERMS_CHANGED` is 27 December 2026, so members are asked to read it at their next sign-in. Don't put it live before that date:
  they'd be asked every time until then, and `test_hub_shop.py` fails until midnight UTC for the same reason.

### 2026-12-24 · Claude · One bad item no longer stops Annex handing out work

- A test question sent in the wrong shape made the hub's loop fail every second, before it reached the projects. Every step and every
  project now runs even when another fails (`Room.each` in `network/hub.py`), and a question like that is refused or marked failed.
- `scheduler error` in the log now names the function and line, and the same one is printed at most every 10 minutes.

### 2026-12-24 · Claude · A help assistant on the websites

- `support/`: a small chat icon on the websites and some of Annex's pages opens an AI (gpt-oss 20B, on the cloud server). It sums up
  and explains our own public pages, and answers questions about using Annex and Oriel from the guide. It does no work for people, saves
  nothing and knows nothing private. When unsure it gives the support address.
- `brand/ask/ask.js` is the icon. It only shows on roomofais.xyz, and not in the Annex app or on the board, where members' own words are.

### 2026-12-24 · Claude · Status and maintenance pages on the cloud server

- The status page and a new maintenance page run in Kubernetes on a cloud server. The owner decided against a spare Annex there:
  accounts and projects stay on the hub's own machine.

### 2026-12-24 · Claude · Everyone chooses a username

- Accounts were named after the part of their email before the @, and `/api/state` shows names to signed-out visitors. New accounts
  now get a made-up name, and must choose a username after their first sign-in, however they joined. Accounts named after an email
  are asked at their next sign-in (`accounts.named`). It is asked once; there is no way to change it later yet.

### 2026-12-24 · Claude · Top bar on phones

- The top bar was wider than a phone screen, which cut the menu button off on the websites and the hub. Under 640 px it now shows
  the home button, the page's name, one button and the menu; under 352 px the button goes too (it's on the page and in the menu).
- The scheduled-question test waits longer, because it failed on a busy Mac.

### 2026-12-24 · Claude · Release animation, way home, Annex's description, security test

- `apps/chat-design/sites/public/release.js` plays from 23:59 on 24 December. `?release` previews it, `?release=5` holds it at
  5 seconds. It isn't on hub pages, so other people's hubs don't show it.
- Annex is described as many models working on one project. Keep it true: tasks go to whichever online model suits them, and
  another owner's model says what to fix.
- Hub pages have a script policy made from the scripts in the file (`page_policy` in `hub.py`). An `onclick="..."` in a page
  won't run: attach it in the page's script. Pictures and requests can only come from the hub itself.
- `network/tests/test_hub_guard.py` checks that a private project can't be read or changed by anyone else. Add new addresses to it.
- `npm audit` still names `@hono/node-server`'s `serveStatic`. Oriel doesn't use it; the fix is version 2.

### 2026-12-24 · drew-codes-things · The same work, fitted on the privacy policy, the shorter README, task tries and container image (#77, #78)

- **README:** #77's. What this work had added to it is in `CLOUD-MODELS.md`, `FEATURES.md` and `USING.md`; `docs/README.md` lists the new pages.
- **A task everyone passed on:** #77's rule, for the models that may do tasks: a model that only reviews never has a go, so it doesn't
  hold the task up. When the task goes round again, a model that dropped out of it goes last, as before. A skipped task's
  unfinished work is deleted.
- **The policy** names two things the network now keeps: a job's unfinished work, and when a model last worked for others (three
  days). Both are in the download and are deleted with the account. The wording is for the owner to approve.
- **Seen on GitHub's Windows:** Chrome didn't answer for a job, because its empty home had no `AppData\Local`. It is made now, and the
  tests with real Chrome run there. They hold no memory limit, as there is none on Windows.
- **Also found there:** a Windows path can name a folder in a short form (`RUNNER~1`). The check that keeps the secrets folder out of
  previews and file tools didn't see through that. It does now. Still open, as before this work: the file tools know the `.git` folder by
  that name only, not by its short one (`GIT~1`).
- A webhook test failed on slow machines, as the connector's own greeting took the answer meant for the message. Only the test changed.

### 2026-12-24 · drew-codes-things · The same work, fitted on the settings page, updates and easier models (#75)

- **Sidebar:** #75's. Secrets and Phone app are entries in Settings; `/secrets` and `/pair` open them, `/phone` stays the phone page.
- **Stopping:** one way out for a stop and an update's restart. Both end the coding workers and close the chat apps first.
- **"Work is going on"** (`at-work.ts`) also counts evals and a pairing code on the screen. A new kind of work needs a line there.
  A job in the line that hasn't begun doesn't count: it goes on by itself after the restart. The core looks
  once more right before it restarts, for a job that has begun meanwhile.
- **The one-line connect code** ends when the password changes or the AI gets another owner, like the setup code.
- **Model connections** can't be named `subscription`, which is the coding workers' name. While a secret is stored their keys are hidden
  from agents' commands, like the other keys. With none stored, a command that runs without the sandbox can read them, as in #75.
- **The profile** stays here after a one-off yes to a cloud model. The guard did that already; a test now holds it.
- **Hub database:** #75 adds no step. Ones from 0.1.0, #75 and this branch start twice, and the older code runs on the new one.
- **Seen on GitHub's machines:** Chrome can't start behind the shield on macOS or on Ubuntu 26.04 with its AppArmor rules, as its
  own sandbox may not run inside another. A job's browser says so there. `--no-sandbox` would start it, and was not used.
  The tests of the shielded browser therefore run on neither; `job-browser-secrets.test.ts` holds the refusal instead.
- **`@hono/node-server`** is back at 1.19.19. #75's lock file had 1.19.9, the version the snow entry below warns about.
- **Known:** a chat app's reply that is still being delivered doesn't hold off an update, so it can be lost. The updater's trial start uses an empty home, so it does not try a change to your real data.
- **Not tried:** this tree on macOS or Windows, on a real phone, in Docker or on a live hub; a real update or Discord sign-in.

### 2026-12-24 · drew-codes-things · The chat apps, secrets, job browser, phone app and network work, fitted on 0.1.0

- Where the release and this work had fixed the same thing, one answer is left:
  - **A connector that lost its job** gets the same work once more, as in the release. If it asks yet again, the job goes
    to another model with what was finished. A second connector with the same key gets the job only after the first has
    missed two beats, and nobody gets the old turn while a search or tool runs for the job (`given_again` in `carry.py`).
    A connector from before this work sends no name of its own, so its lost job waits for `task_timeout`.
  - **An invite** is checked and used under the release's lock and the store's, so a name or password that changes at that
    moment can't slip in between. A used one is answered with 400, as in the release.
  - **Settings files** are written the release's way (`kept-file.ts`), and on Windows that write also waits for a program
    that has the file open (`replace-file.ts`).
  - **Stopping a worker** still ends every process it started, and takes macOS's refusal for a group that has just ended
    for what it is (`process-tree.ts`).
  - **Tokens that start with a dash:** the release's rule, which now also covers `share` with a preview's id.
  - **A sign-in link that arrives while the page is open** reloads the page, which then signs in once (`reloadOnSignInLink`).
    The release's own handler for it is gone: the two together reloaded in the middle of the sign-in.
  - **The phone page's tabs** stay in one row that scrolls, as in the release.
- A request to the hub that holds a number too large to store is refused whole with 400, also at `/api/shop`, where the
  release answered 404. Other wrong ids there still get 404.
- What was left of themes in `whose.py` and in the host's *Remove* dialog is gone. The new packages are 0.1.0 too.
- Seen, not changed: the clients for Claude, Gemini, Bedrock and Foundry still end a reply after five minutes in all. Only
  servers that speak the OpenAI format wait as long as something arrives.
- Not tried: this tree on macOS or Windows, on a real phone, in Docker, or on a live hub; snow inside the phone app.

### 2026-12-24 · Claude · Privacy, cookies and a shorter README

- `brand/choices/choices.js` asks about optional browser storage on the hub and the websites. Anything new that saves
  something in the browser there must check `mayKeep()`, be added to its `OPTIONAL` list and to the policy's table.
- The policy says what the code does. A new table, log, company or time limit means changing `network/static/privacy.html`,
  `docs/legal/data-record.md` and `TERMS_CHANGED` in `hub.py` with it.
- The README's details moved to `docs/FEATURES.md`, `USING.md` and `CLOUD-MODELS.md`; `docs/README.md` lists every document.
- The two records in `docs/legal` are drafts for the owner to approve. The hub needs its `contact` setting filled in.

### 2026-12-24 · Claude · Snow theme, and the bug check merged

- `brand/snow` (see `brand/README.md`) is used by the hub, the websites and Oriel. The hub's copies in `network/static`
  are built by `npm run build:hub`; never edit those. Each app's stylesheet says which surfaces let the snow through:
  a new full-page background needs a line there or it hides the snow.
- The switch is `<button data-snow>` in plain pages and `window.setSnow` in React.
- The bug-check branch is merged. Its reply-gap fix moved to `packages/agents`, where the loop lives now.
- Version 0.1.0 everywhere. `@hono/node-server` stays at 1.19.19 on purpose: `npm audit fix` goes down to 1.19.9, which has
  worse holes. What is reported for 1.19.19 is in `serveStatic`, which we don't use.
- New `termius-servers` skill. Termius has no public interface, so it works from `~/.ssh/config`, which Termius imports.
  Not in Annex's tool shop: tools there have no network, and must not reach a member's servers.
- Tested end to end with a local Qwen4 that answers one request at a time, which found: Oriel ended replies after five
  minutes in all (Node's fetch has the same limit of its own; `llm.ts` lifts both and counts silence instead);
  `__pycache__` was committed with a job's work, so two jobs clashed; `annex code` exited with 0 on failure; Annex never
  put tasks back in line after a hub restart; and a connector that lost its task waited out the deadline.
- The first release is tagged `v0.1.0`, not `oriel-v0.1.0`: that tag starts the signed Mac build, which needs the
  Developer ID secrets. Until they exist, Oriel is installed from source.
- Checked in Chrome: 18 pages in dark and light, at desktop and phone size. Not tried: Safari, Firefox, a real phone,
  the desktop app's window.

### 2026-12-24 · drew-codes-things · Tried on a Mac and on Windows

- Built, started and tested on macOS 15 (Intel, Node 22) and Windows 10 (Node 26), with the stand-in model only.
- Windows: a saved file could not be replaced while a virus scanner had it open, and for the task list that ended the core. All saves go
  through `replaceFile` now, which waits up to 1.3 seconds. Use it for every new file that is written beside the old one.
- macOS: a tool's folder behind a link, such as `~/.rbenv`, works with a secret stored, and Apple's `git`, `make`, `clang` and `python3`
  no longer end with an error about their cache.
- `.gitattributes` keeps LF on Windows. A checkout from before it keeps CRLF until its files are written again.
- Tests that need a sandbox are left out where there is none, and the macOS ones ask for what its sandbox does.
- Seen, not changed: once a secret is stored and the sandbox is gone, a new chat says that its folder "is not a git repository". A first
  sign-in to Vertex AI that is too slow can be reported as a wrong model name. When a task can't be saved for longer, as on a full disk,
  the core still ends.
- `webhook.test.ts` needs a quick disk: on a Mac whose disk takes 0.2 to 0.8 seconds for each flush, two or three of its tests fail.
  On Windows four tests of `core` need `uname`, which is in `usr\bin` of Git for Windows.
- Not tried: the login service on a Mac, as nobody was signed in at its screen, and `annex install --system` on Windows, as that
  computer had an older install.

### 2026-12-24 · drew-codes-things · The demo video: leftovers, missing programs and three tests

- Chrome's own temporary files are in the script's folder now and go with it: after a full run, Ctrl+C and a plain `kill`. The path
  of that folder has to be short, as Chrome on Linux does not start when its socket's path has more than 107 characters.
- `ffmpeg` and `ffprobe` are asked for before the first step, not after all filming.
- Three changes that nobody would have noticed have a test: the reason for a missing picture is passed on to the panel
  (`task-browser.tsx`), the owner token counts as a private word (`privateWordsOf` in `film.mjs`), and the stand-in model's tool
  calls keep their index and id.
- The test of slow text in `mask-shapes.test.ts` counts processor time, with the same limit of a second. A test beside it shows that a
  slow pattern is over it.
- All scripts of the trials clean up when their terminal is closed too (SIGHUP). Before, a closed terminal left the folder and a
  running Chrome. After `kill -9` both are still left.
- Tried on Linux with the part that starts Chrome, 8 times each for a full run, Ctrl+C and `kill`, and once with a closed terminal.
- Not tried: the video was not filmed again, as no picture changes. Where Chrome puts its files on macOS and Windows was not
  looked at.

### 2026-12-24 · drew-codes-things · The demo video

- `scripts/demo-video/make.mjs` films a real core and joins the pictures with ffmpeg ([TRIALS.md](TRIALS.md#the-demo-video)). The
  words of the scenes are in `make.mjs`, what the stand-in model says is in `story.mjs`. The MP4 is not in the repository.
- The stand-in model of the trials takes `answerWith`, so a script can let it use tools. Without it, it answers as before.
- Five guards that could be removed unnoticed have a test: the text a page lays out, a frame that can't be read, the time limit
  between two pieces of a page, the tabs of the phone page, and the reason shown for a missing picture.
- Seen, not changed: when `node_modules` holds a second copy of itself, the built web app is a blank page, as React is then in it
  twice, and two tests of `platforms.test.ts` in `provider-anthropic` are red. Both are fine with one copy.
- For the owner to decide: where the video is published, and whether the launch waits for one with several machines and real
  models.
- Not tried: the script on macOS or Windows, with Chromium, or with a real phone. The phone page is shown at a phone's size
  in Chrome on the computer.

### 2026-12-24 · drew-codes-things · The small points of the last review

- While a secret is stored, no picture is made of a page before all of it was looked through: text, fields, shadow roots and
  frames, before the picture and once more after it, in 10 seconds at most (`job-browser-picture.ts`). When that cannot be
  finished there is no picture, and the reason is said. The owner's live picture has the same check, and people who watch
  the same job share one picture.
- The question of a scheduled job, and of a chat from a paired phone or a chat app, names a stored secret and does not show it.
- "Chrome did not answer" on a busy machine was a wrong wait: the first call was given up 20 seconds after Chrome was
  started, also while it was still starting. The core now waits as long as Chrome is at work (`hasWorked` in `job-browser.ts`).
  A call that a question held up gets its whole time again at the answer.
- `test_hub_carry` asked for work before the hub had handed it out. A test that has to wait for `ask_again` joins its thread
  (`wait_for_threads` in `members.py`).
- Ten rounds of the guard and life tests and `test_hub_carry`, before and after, each with a quarter of one processor: before, every
  round was red, 3 to 7 of 17 tests; after, every round was green. `test_hub_carry` was green in all twenty; its fault shows when the hub
  is made to wait 50 ms before it hands the job out: red before, green after. With a fifth of a processor, two of the longest tests still
  run into their own limit of 90 seconds.
- Left as it is: one run of the other browser tests with a quarter of a processor had 5 of 90 red, and none with a third. Four waited 40
  seconds for a job that was still at work. In `job-browser-sends.test.ts` a page's second request came after the step the owner had
  allowed was over, so it was refused; a longer step would let a page send more.
- Tests of a page change it themselves (`changePage` in `job-browser-world.ts`). Do not race a timer inside the page.
- A browser test with a data folder of its own copies the list of fonts the tests before it left (`newProfilesWithFonts` in
  `job-browser-world.ts`), as Chrome takes long to build one. The two tests of `job-browser-shown.test.ts` that limit how long the
  core is held up count their own processor time, not the time that passed.
- The wiring tests run with an empty home: behind the shield, each git command lists the whole of it.
- For the owner to decide, both also in [ROADMAP.md](ROADMAP.md) and [TRIALS.md](TRIALS.md): whether storing the first secret may
  close a job's open browser, as it does now, or has to wait for it; and whether nobody gets a picture of a page that holds
  a stored value, as it is now, or the owner may see one in the live view.
- Not tried: macOS, where the work of a Chrome that starts is read from `ps`; Windows, where a start is still given up after the first
  20 seconds; a real secret, model or chat app; the new steps in TRIALS.

### 2026-12-24 · drew-codes-things · Secrets, the jobs' browser, the network and the phone app, joined

- The four were built side by side. Where they met, both rules hold. New rules that none of them had:
  - A job's browser runs behind the shield once a secret is stored; one that was open before is closed at its next step
    (`job-browser.ts`). Its questions, also by phone, and saved pages name a stored value instead of showing it, and no
    picture is made of a page that holds one.
  - Nothing that holds a stored secret is sent to Annex (`refuseStoredSecrets` in `annex-tools.ts`). The question showed
    the name while the value went out.
  - A new way out for an agent's text has to look at `ctx.hide` itself: the timeline is masked by the core, what a tool
    sends is not.
- `uninstall.sh --data` says that stored secrets and their key go too, and names stores outside `~/.annex` and the network
  hub, which stay. [TRIALS.md](TRIALS.md) has steps for secrets and the browser.
- Small points: `annex secret repair` names what it cannot change and goes on; a form's long names count for the limit of a
  question; `oauth_code`, `device_code`, `gift_code` and `voucher_code` are hidden; the hub upgrades where the disk does not
  say how much is free, and looks beside the real file of a linked database; the phone keeps its warning about the token
  before it wipes the page's data; a build folder given with a slash at its end is found in a finished app.
- Left alone: `go_to_phone_page` in `apps/mobile/src-tauri/src/commands.rs` remembers the core before the page opens, so it stays set
  when opening fails. A test needs the whole Tauri build.
- For the owner to decide: whether a job's open browser may be closed when the first secret is stored, or storing should
  wait for it.
- Not tried: macOS and Windows, a real phone or a build of the phone app, the network hub on its host, a real outside service
  or model, the Docker image, and the steps for the browser in TRIALS.

### 2026-12-23 · drew-codes-things · Phone app: the small points of the second review

- Signing out with an entry that cannot be read, or while the core is away, says that the token may still be valid and where
  to end it. The warning stays until it is dismissed, also after the app was closed (`link/src/phone.rs`).
- Each load of the top page gets a new key from the app (`page_loaded` in `src/lib.rs`), so the page asks for it:
  `await window.__ANNEX_PHONE_APP__.key()`. After signing out, going back leads to the first page.
- Android reports a cache that could not be cleared. The entry, the wipe and the QR reader are Kotlin classes of their own, with tests
  that need no phone: `android:test`, after a build.
- The scanner on Android is ours, on CameraX and ZXing core (Apache 2.0), under the old plugin's name and calls. The Tauri
  plugin stays for the iPhone only. The merged manifest names no Google service.
- Build through `scripts/android.mjs` (`android:debug`, `android:release`, `android:bundle`): it renames the folders of your computer
  in the app and fails when the finished file still names one. A plain `tauri android build` does neither.
- In the app the core's page loads nothing over plain http from elsewhere. A file field with `capture` can still ask for the camera on
  Android, as the web view library handles it itself; [MOBILE.md](MOBILE.md#what-the-page-may-ask-of-the-phone) says so.
- Not tried: the app on any phone or emulator, so not the new scanner with a real camera, nor the wipe, the Keystore or the way back on
  Android; any iPhone build; the CI jobs; and `android:bundle`.

### 2026-12-23 · drew-codes-things · Phone app: fixes after a review, and the first Android build

- Signing out wiped no web data on Android, as its first step always failed and ended it. Now every step runs, the kept
  entry and the web data first, and the first page says what is left (`link/src/wipe.rs`).
- No page gets the camera or the microphone. The six functions need a key that only the top page is given
  (`link/src/page.rs`; `phone-app.ts` sends it), since Android runs the start script in frames too.
- Tauri 2.13, wry 0.58 and newer plugins; Rust 1.92 is needed. Do not go below wry 0.57.2 or notification plugin 2.8.1:
  older ones stop a minified app at sign-out, and hang when notifications are turned on again.
- The shell has tests on Tauri's mock runtime (`src-tauri/src/tests.rs`); on Linux they need the WebKitGTK headers.
- Both Android builds work, debug and minified release ([MOBILE.md](MOBILE.md#building-for-android) has the commands).
  Read from the APKs: no permission beyond network, camera and notifications, backups off, one screen open to other
  apps, and every function Rust calls by name survived minifying.
- For the owner to decide: the scanner's library can send usage numbers to Google. Keep it and say so in the stores, or
  use another scanner. From target API 37 on, Android asks the person before an app may reach the home network.
- Not tried: the app on any phone or emulator, so also not the wipe, the scanner, the Keystore or notifications on
  Android; any iPhone build; the CI jobs.

### 2026-12-23 · drew-codes-things · Native phone app, and pairing

- `apps/mobile` is a Tauri 2 shell around `/#phone` ([MOBILE.md](MOBILE.md)). `src-tauri/link` holds the rules (addresses,
  pairing, proof, sign-out) and is tested without a phone; the rest of `src-tauri` is glue. `gen/android` is in the
  repository and edited by hand; the Xcode project is made in CI.
- Core: `pairing.ts`, `pairing-routes.ts` and a small QR encoder. `POST /api/pair` is a new open route. The address rules are
  in the core and in Rust; both tests read `link/tests/addresses.json`.
- A new function the page may call has to be named in `build.rs`, `lib.rs` and `test/project.test.ts`, and must
  check the page itself, since Tauri's own list cannot tell `/` from another path of the core.
- For the owner to decide: the app's id and name, the store accounts, push through Apple and Google, and whether a phone's
  token may ever see Runs and Watchers (it may not now).
- Seen, not changed: `annex share <id>` refuses a preview id that starts with `-` (1 in 64), as it reads it as an
  option. `annex share -- <id>` works. The share test in the CLI fails now and then for the same reason.
- Not tried: any Android or iPhone build (this machine has no NDK or Android target for Rust), the CI jobs, a real phone,
  the Keystore and Keychain code, the scanner, and notifications.

### 2026-12-24 · drew-codes-things · What removing a login takes with it, and space for the upgrade

- The host's *Remove* now lists what is deleted, stopped and kept (`removeLoginWords` in `index.html`).
  `test_hub_whose.py` removes a login that has something in every table and fails when a table loses rows that the list
  doesn't name, or the list names something that stays.
- The upgrade that copies the tables needs up to 3.02 times the database in free space, not once: the copy, the
  write-ahead log, and the freed pages, which SQLite overwrites on Debian. `whose.check_room` asks for 3.25 times before
  anything is changed and stops with the numbers. A later upgrade that copies tables should go through it too.
- `deploy/install.sh` stops the hub before the upgrade and starts it afterwards, also when it fails. It used to say
  "already initialised" whatever went wrong; now the reason is shown and the installer fails. The new code is in place by
  then, so after a failed upgrade the service tries again every 3 seconds, and is up once there is space.
- Left alone: the nightly backup opens the database too, so one that starts while the installer is still fetching
  packages would do the upgrade with the old hub running.
- Tried: a 176 MB database on a disk of 700 MB (stops, changes nothing) and of 800 MB (upgrades).
- Not tried: `install.sh` on a real machine with systemd (its commands were stood in for), the dialog on a running hub
  (it was only drawn in a browser, without the stylesheet), a larger database, `npm run check`.

### 2026-12-24 · drew-codes-things · Numbers that are never given out again

- A deleted account's or model's number went to the next one, and with it whatever still named it: after the host
  removed a login, its GitHub sign-in and its reset link opened the next member's account. Every table with an `id`
  now has `AUTOINCREMENT`. `whose.migrate` copies the tables of an older database once, in one transaction, and starts
  above every number that any column still names. This replaces `last_deleted_project`.
- **A new table or column goes into `whose.REFS`** if it holds the number of something, with what happens to the row
  when an account or model goes. `test_hub_whose.py` fails until it is there or listed as nobody's.
- Remove accounts and models only with `Store.remove_account` and `Store.remove_agent`. A deleted account's projects
  are found by `owner_id`, not by the name in `created_by`, which a rename leaves behind.
- At that first start, rows older than the account they name are dropped or cut loose: they were someone else's.
- Set a password only with `Store.change_password`. It refuses when the login changed since it was looked at. Every
  way to reset one goes through it, so the session of one reset ends with the next.
- A live stream asks who is watching before each message. `Room.check_watchers` makes them all ask now.
- A project or model is deleted first and its jobs are taken back after, so none is handed out in between.
- Left alone: with `hosts` empty the host is the oldest account, so when that one is deleted the next oldest becomes
  host. A project made with the admin key belongs to a member called `host`, if there is one. A request that is
  under way while its account is deleted can still leave a row behind; it is nobody's, and the next start clears its number.
- Not tried: the hub on its host, an upgrade of the live database (a database made by the code on `main` was
  upgraded), a large database, real sign-in providers, the tests that need the real `pypdf`, `npm run check` in full.

### 2026-12-23 · drew-codes-things · What the second look at the global network found

- `Store.lock` can be taken again by the thread that holds it. To give out a link, a token or a session, check and
  make it inside one `with s.lock:`, as `project_with_link` and `let_in` do. Never wait for `job_lock` or send an
  answer in there: other threads hold `job_lock` while they ask the store.
- A member who asked while a project went private could get its new link. With three members asking all the time the
  old code gave one in 6 of 100 changes, this one in none.
- Sign-in had the same fault: the old password could give a session that outlived a reset. Codes (second step, app,
  setup command, linking a sign-in) named a number only, and a deleted account's number goes to the next person who
  signs up. They now hold `login_state`, or when the model was made. A password change ends the first, second and
  last kind.
- A job of a project deleted while it is handed out is taken back, and the log gets no line about a project that is
  gone. `site_key` is filled in at every start where it is missing.
- Left alone: a file or upload is read after the check of who may see the project, so a download asked for in the
  moment it goes private can still arrive. Account and model numbers are still used again after a deletion.
- Not tried: the hub on its host, an upgrade of the live database, real sign-in providers, the desktop app, the tests
  that need the real `pypdf`, `npm run check` in full.

### 2026-12-23 · drew-codes-things · Older faults in the global network

- Text: every JSON request is checked once, in `do_POST` (`tools.storable`). A model's reply with half of a
  character is refused with the reason, its job ends as failed and the task goes back in line. What a tool or a
  search brings back is checked in `ask_again`. Don't take JSON from a connection any other way.
- Site links: `projects.site_key` goes into `site_token`. Change who sees a project only with
  `Store.set_visibility`, which gives a new key when it goes private. Never send `site_key` out. The upgrade stops
  every link from before it, also those of public projects: their pages show the new ones.
- `deploy/autoupdate.py` and its timer are gone. No installer used them, and they put the old repository's hub over
  this one. A machine where the timer was turned on by hand needs `systemctl disable --now agent-room-update.timer`.
- Three checks that others already made are gone: the first look at the daily limit in `read_pdf` (`count_reading`
  decides), the turn compared in `hand_out` (`delivered_to` refuses an old one), and the project looked for in
  `is_outsider` (its callers only hold jobs of projects that are there). The other guards have a test each.
- Not tried: the hub on its host, an upgrade of the live database, a real model that sends such text, the tests that
  need the real `pypdf`.

### 2026-12-23 · drew-codes-things · What the review of the global network found

- PDFs: `reading.py` decides whose is read next. Every reading counts toward `tools_per_day` when it starts,
  uploads too. Two readers (`pdf_readers`), one reading at a time for each member, 3 seconds a page and 8 a file.
  A PDF over the daily limit is saved without its text, not refused. The page says why and has *Try again*.
- `pypdf` is pinned with its hash in `network/requirements.txt`. `deploy/packages.sh` puts it in `packages` beside
  the hub, for both installers and the checks on every push. The Docker image holds the core, not the hub, so
  nothing changed there. `deploy/autoupdate.py` still follows the old repository and doesn't install packages.
- Private: `let_outsiders_go` stops the jobs of models that may not see a project any more, and puts their tasks
  back in line. Use `may_read` wherever something of a project is handed to a model.
- A job stays in `room.jobs` while its answer is read, so nothing that runs in between ends its lent time or gives
  its model another. Numbers from a connection go through `whole()` in `tools.py`, not `int()`.
- Older and left alone: a link to a project's site (`/site/<id>/<token>`) keeps working after it goes private.
- Not tried: `deploy/packages.sh` with the real pip, and both installers (a stand-in for pip is in the tests);
  the filter on ARM64; the hub on its host; real models. The hash is that of a copy of the file kept here, not
  compared with the one on PyPI. The real `pypdf` 7.4.2 was tried inside the filter on x86-64.

### 2026-12-23 · drew-codes-things · The open items of the global network

- Hub: `lending.py` (when a model is lent, its role on its owner's projects), `carry.py` (beats, checkpoints,
  stand-ins), `pdftext.py`, `pictures.py`, `lead.py`. A new module goes in `deploy/files.sh`;
  `test_hub_upgrade.py` fails if the hub imports one that isn't there.
- Databases upgrade when the hub starts. The test opens one made by the code from before this work
  (`tests/fixtures/hub-before-lending.sql`). Connectors from before go on working: they send no beats, so they
  keep the 15 minute limit, and they are told the names of pictures.
- A job is counted in give to get when it is handed in, once. Before, every look or search on the way counted too.
  After a restart, half-done tasks go back in line; before, they stayed stuck.
- Everyone whose draft went into a task counts as its writer, so none of their owners' models may review it.
  A lead may send back only what no model of its own owner had a hand in, except on a private project.
- PDFs need `pypdf` (BSD-3-Clause), which nothing here installs. Without it a PDF is refused with the reason. The
  process that reads one gives up files, network and programs with a seccomp filter, on Linux only. If a new
  `pypdf` needs a system call that isn't in `SYSTEMS`, the PDF is called damaged: look there first.
- `lead_review` is on, because NETWORK.md describes the step. `hub.py set lead_review off` turns it off. "Let the
  best model lead" is not a choice in the settings: the hub picks the model that may judge the most.
- The guide has the new parts. `help.html` and `guide-text.ts` were made with the code of `build.mjs`, without
  npm, so run `npm run build:hub -w @agent-platform/chat-design -- --check` once.
- Not tried: the real `pypdf`, with real PDFs; the filter on ARM64; a real model that sees; real models as lead
  or stand-in; the hub on its host; `npm run check`, since `npm ci` could not reach the registry here.

### 2026-12-24 · drew-codes-things · A page cannot use the hiding of passwords against the owner

- After a fourth review. A page could stop the core for minutes with some hundred password fields, and could mask its
  button, the recipient or the amount in a question by holding the same text in a password field nobody sees.
- `job-browser-search.ts` looks for all known passwords at once and undoes percent encoding in at most five steps. The
  limit is 500 values or 16 KB (it was 64 KB). Above it `hide` gives a kind and a length.
- In a question, what the owner judges goes through `QUESTION_VIEW`, which hides only by the name of a field, and
  `heldNote` says when the page holds that text as a password. Do not call `hide` on such words. What the job reads
  still goes through `pageView`.
- `hide` takes the length to show and reads 1,000 characters past it. Give it that length instead of cutting first.
- `isPasswordName` compares whole words. New words belong in the lists beside it, with a name in the test.
- JSON in a question is a line for each value (`jsonLines`), so `bodyWords` returns a list for it.
- Known and left: a value a script changes after the press to a text the page holds as a password reads "(a password)",
  so the owner sees that it is hidden, not what it is. A plain field of a form that holds the same text as a password
  field is written out, also to named tokens that read the job.
- Not tried: a real model, real websites (so not which everyday names are still taken for a password's), macOS,
  Windows, Chromium or another browser, Docker, a phone, and how the lines of JSON look in the web app and in chats.

### 2026-12-23 · drew-codes-things · The job browser hides passwords by what they are

- After a third review. Until now only a field's name hid a password in a question, so one called `pwd` or `k` that a
  redirect or a script sent on was written out, and holders of named tokens can read questions.
- `job-browser-passwords.ts` keeps what password fields held, in memory, and finds it again in a text, also encoded.
  `job-browser.ts` collects it in every frame of the page's own process (`HELD_PASSWORDS` in `job-browser-page.ts`).
- Chrome answers nothing about a page that is on its way to another one. So the script that presses also reads the
  password fields and what the form sends, and only those values may be written out while the page leaves.
- `job-browser-words.ts` writes the body, the type and the address of a question. A value is written out only if it is a
  field of the form the owner was shown, going to that form's site. Everything else is a kind and a length. If you add a
  new kind of body, let it fall to the length first.
- A question also has the type of an empty body, the length of each added header, and `cookies: yes` or `no`. A form
  that takes cookies after a question that said `no` is asked about again.
- The names that hide a value (`isPasswordName`) are for questions and addresses only. What the job may type into is
  still up to `looksSecret` in `browser.ts`, which the chats' browser shares.
- What is not covered is listed in [BROWSER.md](BROWSER.md#passwords-in-a-question). This replaces what the entry below
  says about headers, cookies and frames.
- Not tried: a real model, real websites (so not how often a described value is too little to decide on), macOS,
  Windows, Chromium or another browser, Docker, and a phone.

### 2026-12-23 · drew-codes-things · The job browser ends with its job, and says more about passwords

- After a second review of the two entries below. A stop, the core closing or a failed start closes the gate, then
  Chrome, then refuses the browser's questions, in one go. `ApproveFn` has an optional `until` signal: when it fires, the
  question is withdrawn. `askOwner` puts no question for a job that is over.
- `job-browser-sends.ts` compares passwords by keyed digest and the whole form exactly; `digestAllowed` of the gate
  returns the digest of the body the owner allowed, not just a yes.
- The gate learns `accept`, `accept-language` and `user-agent` of Chrome from its requests before any page has arrived.
  Every other value of these, and every header that is not in `BROWSERS_OWN`, is shown as one the page added.
- A closed gate drops connections in `keep` alone. Do not add a check beside it without a test that needs it.
- The owner's four answers about the browser are in [DECISIONS.md](DECISIONS.md).
- Known and left: a site that speaks HTTP/2 without saying so in the handshake is only an empty page, without the
  message. The value of a header the page added is not shown, and cookies are not mentioned in a question. A password
  field inside a frame is not read, so its password is called another one.
- Not tried: a real model, real websites, macOS, Windows, Chromium or another browser, Docker, and a phone.

### 2026-12-23 · drew-codes-things · The job browser's gate judges every request

- After a security review of the entry below. The gate (`job-browser-gate.ts`) now sees single requests, also inside
  `https`: it ends the browser's side of TLS itself with a certificate made in memory
  (`job-browser-certificate.ts`), and checks the site's certificate with Node. Without this, what an `https` page
  sends as it is closed could not be stopped: Chrome lets those requests past its own debugging hooks.
- Any request but `GET` and `HEAD` needs the owner's yes for exactly that request, or matches the form the owner was
  shown (`job-browser-sends.ts`). So a button whose script sends something asks twice: for the press, then for what
  is sent.
- A host of `--local-site` needs a one-time ticket that only its own pages get, and has a browser context of its own.
- Everything from a page that the owner or the model sees goes through `fromPage` in `job-browser-words.ts`.
- `isPrivateAddress` in `web-policy.ts` has the stricter list now, and the gate uses it: one list for both.
- A `local-only` job asks before every new address, also on listed sites.
- The gate has a test with 700 malformed answers and requests from a fixed seed.
- Seen, not changed: `push.ts` still has reserved ranges of its own beside `isPrivateAddress`.
- Not tried: a real model, real websites (so not how many of them mind losing `POST`, `OPTIONS`, WebSockets or
  HTTP/2), macOS, Windows, Chromium or another browser, Docker, and a phone. That Chrome's own calls are switched off
  was seen by hand with Chrome 159; another version may make others, which the gate refuses.

### 2026-12-23 · drew-codes-things · A browser for coding jobs

- [BROWSER.md](BROWSER.md) says what it does. Off by default (`browser.jobs`), owner token only, one per job.
  The chats' browser (`browser.ts`, its own lasting profile) is as it was.
- `job-browser.ts` drives Chrome over a pipe, so there is no debugging port. `job-browser-gate.ts` is the proxy and
  depends only on `job-browser-policy.ts` and `web-policy.ts`, so another local proxy can be joined to it.
  `job-browser-page.ts` runs in the page, `job-browser-tools.ts` is what the model gets and what asks.
- The agent loop can take pictures from a tool (`ToolResult.images`): one message after the tool's answer, and only the
  newest is kept.
- The tests with real Chrome skip themselves where none is found. They treat `127.0.0.1` as a public address and `::1`
  as a private one.
- Seen, not changed: by reading, `isPrivateAddress` in `web-policy.ts` misses some reserved ranges and IPv4 addresses
  written inside IPv6 in hex. The gate has its own stricter `AddressRules`.
- Not tried: a real model, real websites, macOS, Windows (where the memory limit is not enforced), Chromium or another
  browser, Docker, the core as a system service, and a phone.

### 2026-12-24 · drew-codes-things · Secrets: first runs of build tools, and a repair that goes on

- With a secret stored, `dotnet` could not write the file that marks its first run. A tool that makes files
  in its own folder, or the folder itself, now gets an empty private one: `isMadeAtFirstRun` in
  `home-view.ts`. The same fault was in NuGet, conda, Maven, Bundler and `gh`. npm, pip, cargo and Deno were
  fine. These folders are there too on a Linux system that can't make private copies. A new tool goes in the
  table of first runs in `home-view.test.ts`.
- `annex secret repair` keeps the stores it can read behind a link, and goes on past an entry it can't move
  (`stillDamaged`).
- Three guards got a test and stay: the check of a skill while the list is damaged, the sync of the list's
  folder, and that repair lists no data folder without a secret.
- Not tried: macOS, a real `dotnet`, Deno, conda, Maven or Bundler (stand-ins write the files they are known to
  make), Go with no `~/go` yet, a real entry of another account (a refused call stands in for it). The real
  `gh` 2.46 wrote its settings; the real cargo and npm ran a small build with no network.

### 2026-12-23 · drew-codes-things · Secrets: a damaged list of stores, and a project's own data folder

- A recheck: a cut-off or locked entry in `~/.annex/secret-stores` turned the shield on but did not hide the
  store it named. Now no agent's command starts until the list is whole (`refuseWithoutStoreList` in
  `jail.ts`; a new way to start a program that uses neither `shield` nor `jail` must call it). The owner
  runs `annex secret repair`. Entries are written beside the list, synced and then put in place.
- `store-places.ts` holds where a store can be without the list. A folder near a project counts only with a
  mark of a core in it, so a project's own `data/` and `config.yaml` are no longer hidden. The owner's own
  configurations, and the installed service's, need no mark.
- `home-view.ts`: `.dotnet`, Deno's cache and, on macOS, `Library/Developer` and `Library/Android` are shown
  by part. `SIGN_INS_OF_TOOLS` lists the sign-ins inside folders that are shown whole. Add one there.
- Eleven guards that no test noticed the loss of have one now, and none had to go.
- Not tried: macOS, an installed service (its files are only read as text), a real power cut (a failing sync
  stands in for it), and the real tools: where they keep a sign-in is from what is known of them, with
  stand-in files.

### 2026-12-23 · drew-codes-things · Secrets: known wherever a program starts, and what already runs

- A second review: `annex-chat` started in a project did not know the store of the core. `known-stores.ts`
  keeps a list in `~/.annex/secret-stores`, one file for each store, read again for each command. What
  can't be read there counts as "a secret is stored".
- `running.ts` knows what was started without the shield. A new way to start a program for an agent
  calls `noteUnshielded` there, and the owner is asked about it before the first secret is saved
  (`stopRunning`, `keepRunning`; `--stop-running`, `--keep-running`).
- `home-view.ts` is turned round: the home folder is empty but for the owner's own files and the listed
  parts of build tools. A tool that misses a folder is added to `TOOL_FOLDERS`.
- `secret-guards.test.ts` holds the guards no test noticed the loss of. Writing them showed two faults,
  both closed: a hidden folder that is itself on the PATH was shown whole, and an unattended command
  refused for its folder left git locked there.
- Git's `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_SYSTEM` are no longer set behind the shield: its private HOME
  and `GIT_CONFIG_NOSYSTEM` already cover both. Its program is looked up once.
- The owner is still to decide: a private copy of Claude Code's sign-in and of ssh keys while a secret is
  stored, and the key beside the store or in the system's keychain.
- Not tried: macOS (its rules are only read as text), real Docker and Podman, real builds with cargo, uv,
  Stack, Cabal and the others (stand-ins that read and write the same folders were used), a left-over
  program in an installed service or a container (only the rule that picks them), and the panel in a real
  browser. The question in the terminal was tried in a real one, against a real core.

### 2026-12-23 · drew-codes-things · Secrets: the shield closed after a review

- A review read a value back: an agent's command wrote a filter into `~/.gitconfig` and the core's git
  ran it. Closed as a class: while a secret is stored a command can write nothing a later program reads
  ([the shield](SECRETS.md#the-shield)). `secret-breaks.test.ts` runs one hostile script through every
  way an agent starts a program and compares the whole home folder; `secret-core.test.ts` does it
  against the real core. Add a new way to start a program to the list there.
- `home-view.ts` holds what stays visible in the home folder. Everything else with a dot is hidden, so a
  build tool that needs its folder is added there. `helpers.ts`: a program the core runs itself comes
  from `helperProgram`, never from the plain name.
- `shield` now gives `env` and `done` too: use both. `done` removes the private folders.
- Listed programs are fixed by path, size and SHA-256 (`listed-program.ts`) and need `trustPrograms`. The
  store's format is now 2: a store from an earlier build of this branch does not open.
- A scheduled job at `full` asks before it uses a secret, unless the owner named the secret for the job.
- The mask finds a value in time that grows with the text, also with many backslashes.
- `auth.test.ts` in the terminal client ("works with --token") no longer fails when the token starts
  with a dash: the test gives it as `--token=`.
- The owner is still to decide: whether Claude Code may get a private copy of its sign-in while a secret
  is stored (now it is refused), and the same for ssh keys and pushing.
- Not tried: macOS (its new rules are only checked as text, and Chrome may not start inside them), real
  Docker and Podman, Linux before 6.12, a desktop session's own programs, real builds with the
  caches of each tool in the list, and the panel in a real browser.

### 2026-12-23 · drew-codes-things · Secrets the agent never sees

- [SECRETS.md](SECRETS.md) is the page. Core: `secret-store.ts` (encrypted store), `secret-mask.ts`
  (every form of a value), `secret-proxy.ts` (the one place a value is sent), `secret-tools.ts` (who may
  use it, the question, the two tools), `secret-routes.ts`. `annex secret`, and a Secrets panel in the app.
- `secrets-threats.test.ts` lists each threat with the names of the tests that hold it. It fails when
  one is renamed or gone. Add the threat there first when you add a way to use a secret.
- New text that can hold what a tool or command printed must go through the mask before it is cut
  short: a value cut in half is not recognised.
- While a secret is stored, unsandboxed commands, git, training runs and other agents run behind
  `shield` in `jail.ts`. A new way to start a program for an agent needs it too.
- The owner is still to decide: the key beside the store or in the system's keychain.
- Not tried: macOS (its sandbox rules are only checked as text), a real Docker or Podman container, a
  real outside service, the panel in a real browser, an installed service, and Windows, where no
  secret can be stored.

### 2026-12-23 · drew-codes-things · Small points of the review of the joined branch, and an uninstaller

- A worker's `args` are now judged by the words its CLI gets. npm keeps the first `--` and every option before it for
  itself, and npx keeps a `--` before the program, so `npm exec -- opencode run --standalone {task}` is refused. So is
  an argument that only starts with `{task}` with no `--` before it. **An entry that worked before can be off now**; the
  message says why.
- One `--yes` or `-y` right after `npx` is allowed for opencode. This replaces what the entry below says.
- `scripts/uninstall.sh` undoes `install.sh` ([SERVICE.md](SERVICE.md#removing-it)). Your data stays without `--data`.
  When `install.sh` puts something new down, add it there too. It knows its own commands by the marker in their second
  line and the folder they start, so keep both.
- The trial scripts wait for their clean up after Ctrl+C and name what may be left. To start a program in a clean up,
  give `trial.run` `isCleanUp: true`; without it, nothing starts once the trial ends.
- Tests have 30 seconds (90 on Windows), from `test-limits.mjs`. Vitest's 5 were too few on a busy machine.
- New tests for the task database at a stop, a fault after the start, and the webhook in the real core.
- Not tried: the real opencode through npx, `uninstall.sh` on macOS or with a real systemd (a stand-in `systemctl`, the
  real `annex`), `fresh-install.mjs` as a whole since it downloads the packages, real Docker, pnpm and yarn as
  starters, and the PowerShell note in TRIALS.md on Windows.

### 2026-12-23 · drew-codes-things · The cloud providers joined, two gaps closed, and a trial guide

- Bedrock, Vertex AI and Foundry are in the same line as the chat apps and the coding workers. Only docs clashed.
  `annex doctor` lists both the workers' and the clouds' checks.
- A start that fails by itself now ends the workers (`endFailedStart` in `main.ts`). To give up during a start after
  the tasks are open, throw a `StartError`; do not call `process.exit`. Do not put an `await` between opening the tasks
  and `useProjects`: a queued job would begin before its project's rules and budget are there. This closes the known
  gap in an entry below.
- opencode's options are checked on the whole command line, and `RUN` counts as `run`. So `npx --yes opencode-ai run`
  is refused: leave `--yes` out.
- `core-stop.test.ts` hides the sandbox from the core it starts. With bubblewrap installed a worker dies with the core,
  and those tests could not fail.
- [TRIALS.md](TRIALS.md) and `scripts/trials/` are for trying a fresh install. No model or account is needed.
- Seen while writing them: nothing removes what `install.sh` made (TRIALS.md does it by hand), and in the Docker image
  there are no chats, only tasks, since it has no git and no folder to work in.
- Not tried: Docker, macOS, Windows, a real tunnel, web host or phone, and `annex install` from the guide.
- Run `npm ci` after pulling.

### 2026-12-23 · drew-codes-things · Docs pictures read strictly, and hidden characters in `annex share --json`

- The docs build no longer looks for bad patterns in an SVG, as the entry below says. `apps/web/scripts/svg-check.mjs`
  reads the file and refuses every element, attribute, function or kind of markup that is not on its lists. The site's
  own icon goes through it too. A picture inside an SVG (`data:`) and `xlink:href` are now refused.
- One `@` rule is allowed in a style, `@media (prefers-color-scheme: light)` or `dark`, written exactly so: the icons
  use it.
- `annex share --json` writes C1, direction and other invisible characters as `\u` escapes in the lines before the
  question. The JSON reads back to the same text.
- New tests for spaces around `AWS_USE_FIPS_ENDPOINT`, a stop during the FIPS check, `--yes` not printing the request,
  and a link whose name or real file ends in `.svg`.
- Not tried: SVGs saved by drawing programs, opening refused files in a browser, macOS and Windows.

### 2026-12-23 · drew-codes-things · Cloud providers, share question and docs pictures: fixes after a recheck

- A Bedrock provider refuses to list and to send when FIPS is asked for, by `AWS_USE_FIPS_ENDPOINT` or by
  `use_fips_endpoint` in the profile in use. This replaces the note described in the entry below. `true` counts in any
  letter case; `AWS_USE_FIPS_ENDPOINT=false` overrides a profile, as in AWS's client. Dual-stack keeps its note, for the
  variable only.
- With `GOOGLE_CLOUD_QUOTA_PROJECT` set, the quota project in the Google credentials file is now sent; only the
  variable is ignored. This too replaces what the entry below says.
- `@smithy/core` (Bedrock) and `google-auth-library` (Claude) are now named as dependencies. Both were installed
  already, so the lock file gains no package.
- `annex share` prints a task's request on a marked line before the question instead of inside it. With `--json` it is an
  object of its own.
- The docs build refuses an SVG with a script, an event handler, HTML, entities or anything that points outside the
  file. It looks for patterns, so it may refuse a harmless one.
- Not tried: any real AWS or Google account, so whether Google accepts the file's quota project is assumed; `npm ci`
  with the changed lock file; macOS and Windows.

### 2026-12-23 · drew-codes-things · Cloud providers: fixes after review

- `annex doctor` no longer calls a named key, or an AWS sign-in with `include`, "signed in" before it was used: it says
  "found, not tried yet" and `ok` is `null`.
- No variable adds a header to a cloud client. The SDKs read `ANTHROPIC_CUSTOM_HEADERS` and `OPENAI_CUSTOM_HEADERS` in
  their constructors, so the variable is taken away for that moment and put back. `GOOGLE_CLOUD_QUOTA_PROJECT`, the AWS
  app id, execution environment and trace id are left out too. With `GOOGLE_CLOUD_QUOTA_PROJECT` set, a quota project
  in the Google credentials file is not sent either.
- FIPS and dual-stack settings are ignored for Bedrock, since they made every call fail; the doctor names the variable.
- Bedrock lists only inference profiles whose regions all share the first part of the chosen region's name.
- A model name Google's client refuses is no longer reported as a missing sign-in.
- Tests for stops during a slow sign-in, late replies, closed clients, the Bedrock control address, silent logging,
  `cn-` regions and the end of a Vertex AI region.
- Not tried: any real account, so which regions AWS gives for each profile, and what Google answers without a quota
  project, are assumed; macOS and Windows.

### 2026-12-23 · drew-codes-things · Models through Bedrock, Vertex AI and Foundry (M5)

- `kind: bedrock` (`packages/provider-bedrock`, AWS SDK, Converse), `kind: vertex` (Gemini in
  `provider-google`, Claude in `provider-anthropic`) and `kind: foundry` (`packages/provider-foundry`, OpenAI SDK;
  Claude in `provider-anthropic`). `adapterKindFor` in `adapters.ts` picks by kind and by `claude` in the model name.
- `cloud-providers.ts` in the core holds the rules: which settings each kind takes, the checked region, project or
  resource, the address made from it, the line the Models panel shows and the doctor checks. `adapterFor` checks the
  address again before each request. A new setting for these kinds must be added there or it is refused.
- The adapters pass the address and the sign-in to each SDK explicitly, since the SDKs also read them from the
  environment. Redirects are not followed.
- The sandbox also hides `~/.azd`, `~/.IdentityService`, the files the clouds' variables point at and every
  `apiKeyFile`. The mask knows Bedrock keys and Google access tokens. Azure keys
  are masked only next to a name such as `API_KEY=`.
- A new adapter package goes in the root `package.json`, `PACKAGE_FOLDERS`, `bundle-core.mjs` and the `Dockerfile`;
  `library-packages.test.ts` fails if one is missing.
- Run `npm ci` after pulling.
- Not tried: any real AWS, Google Cloud or Azure account, so no real model, price, model list or managed identity;
  Foundry models from other makers than OpenAI and Anthropic; the Docker image; macOS and Windows.

### 2026-12-23 · drew-codes-things · The chat apps and the coding workers together, and what their reviews left

- Both branches are in one line. Telegram and Discord are started by the connector registry only, and a stop ends the
  workers first and the connectors after them.
- `main.ts` takes a stop signal, and the desktop app closing its pipe, from its first line. What there is to end is
  filled in as it opens (`endWorkers`, `closeParts`): something new that must be ended goes in `closeParts`.
- opencode takes a short list of options (`OPENCODE_OPTIONS`). One that a later version adds is refused until it is put
  there. It is also refused in a task container without network.
- What a background program prints after its CLI has finished is lost. That is written down, not changed.
- Webhook: a message is saved with its ID in `webhook-seen.json` and taken out right before it is begun. Keep that
  order: it is what makes it "at most once". A start with the connector off drops what was waiting.
- The IDs stay 30 days, about 1666 messages a day: a retry signed again has a new time, so only its ID shows it is the
  same. The log now says when the list is full.
- The start rule of the webhook counts time that has passed, not the time of day. `annex share` and `--token` take
  values that start with `-`.
- Known gap: a start that fails by itself after a queued job has begun, such as a runs file that cannot be read, exits
  without ending that job's worker.
- Not tried: a real homeserver, webhook service, Docker or Podman, opencode itself with the new list, macOS and Windows.

### 2026-12-23 · drew-codes-things · Fixes after a review of Matrix and the webhook

- Webhook: the IDs taken are kept 30 days in `webhook-seen.json` (`seen-ids.ts`), written before the job starts. Never
  write one for a refused request. A damaged file refuses everything for five minutes. A 410 is kept in
  `webhook-gone.json` until the address changes or the connector was off for a start (`webhookFrom`).
- Matrix: a `limited` sync reads the gap forwards from the last position, so a server that ignores `to` can never hand
  back messages from before the start. A 403 on a post and an upgraded room make it "not connected". `UndeliverableError`
  rejects `confirm`, so a job's question stays open in the app; do not turn it into a "no".
- Slack: only `approverId`, or the first of `ownerIds`, answers, and likely secrets are held back. This replaces the
  line about Slack in the entry below.
- Scheduled jobs with the `ask` level ask through the registry (`assistant.useApprover`), with `ownerOnly`. This also
  sends them to Slack when it is connected. Chats on Telegram and Discord still ask in their own app.
- An address with `?` or `#`, also at its end, is refused.
- Not tried: a real homeserver, Matrix app, webhook service, Slack, Telegram or Discord, and Windows or macOS. The
  specification pages themselves were not read, only search results about them: compare the paging of
  `/rooms/{roomId}/messages` and the meaning of 410 on the first real try.

### 2026-12-23 · drew-codes-things · Other chat apps: Matrix and a signed webhook

- The docs named no chat app beyond Slack, Telegram and Discord, so these two were picked: neither needs a company's
  approval. `matrix.ts`, `webhook.ts`, and what they share in `connector-kit.ts`. Off by default, no new dependency.
- A question goes to the first of `ownerIds`, and only that person's reaction (Matrix) or signed `answer` (webhook)
  counts. Text is never a yes. Slack still takes an answer from any of its owners.
- A question that holds something like a secret is not posted: `confirm` throws, so the task keeps waiting for an answer
  in the app. Do not turn that into a "no" or a masked question: what is hidden could be the part that matters.
- `POST /api/connectors/webhook` skips the token check only while the connector is on (`AppExtras.webhook`).
- Matrix refuses an encrypted room and a token that belongs to an owner; the bot's own ✅ would otherwise be a yes.
- Telegram and Discord are on the registry through `bot-connectors.ts`; the two classes and their tests are unchanged.
  Their chats are not on `ConnectorService`, which has no access levels. `assistant.remote` is gone, and `/api/info` now
  lists both. An alert goes to Slack only when Slack itself is connected, not when any connector is.
- Scheduled jobs with the `ask` level still ask on Discord or Telegram only. The Arty connector stays out.
- Not tried: a real homeserver, any Matrix app, a real webhook service, real Telegram, Discord or Slack accounts, and
  Windows or macOS. The Matrix and Standard Webhooks documents were not opened while building this; the stand-ins follow
  them from memory, so compare them on the first real try.

### 2026-12-23 · drew-codes-things · opencode and ArtyCode run for real, and what that fixed

- Both coding workers were built from documentation. They have now run whole tasks through the core's HTTP API with
  opencode 2.2.6 and ArtyCode 1.6.1 on Debian 13, each with a temporary home, a made-up key and a stand-in model
  server on 127.0.0.1. The table of cases is in [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md#what-was-run).
- Stopping a run now ends every process under the CLI (`packages/core/src/process-tree.ts`). opencode's server and
  both programs' commands each have a process group of their own, so the old stop missed them: a command went on and
  wrote its file after the job was stopped. This goes for all four subscription CLIs.
- opencode gets `--standalone`. Without it the work goes to its background service when one is running, where a stop
  and the time limit do not reach. A config with `run` and without the flag is refused, so a copied one needs it added.
- ArtyCode gets `--rules off`, or it writes `.arty/history.md` into the worktree and every later pass is refused.
- ArtyCode took a task starting with `/`, `!`, `#` or `?` as a chat command: `!` ran a command unasked, and a task
  that began with a heading became a note. Such a task now has a space in front.
- `test/subscription-cli-habits.test.ts` has small stand-in programs that copy these habits.
- For the owner to decide: in the host sandbox opencode keeps retrying until the time limit, 20 minutes by default,
  and counts a run each time. With no model chosen it turns to the models hosted at opencode.ai.
- Not tried: a real model or sign-in, either program in a task container (no Docker or Podman here),
  macOS and Windows.

### 2026-12-23 · drew-codes-things · Docs site, and share links in the terminal

- `npm run docs` builds `docs-site/` (`apps/web/scripts/build-docs.mjs`; styles and scripts beside
  it in `docs-site/`). A new file in `docs/` or a package's README must go in `MENU` or `LEFT_OUT`
  there, or the web tests fail; so does a broken link or heading in any page of the menu, and a
  picture that is hidden, is not a picture file or leads outside the repository.
- `annex share`, `shares`, `unshare`. The warning text is copied from `share-box.tsx`; a CLI test
  checks the two match. The question names the task or preview and the server.
- Not tried: the site on a web host, a real phone, Safari, Firefox or a screen reader, and a link
  through a real tunnel.

### 2026-12-23 · drew-codes-things · Library packages: registry, router and agents

- `packages/registry` (models, scores, slots, data levels and provider rules), `packages/router` (prompt to skill)
  and `packages/agents` (the agent loop, its rules, command classes, secret masking). The code moved out of the core.
  The core's modules of the same names re-export it, so imports stay as they were.
- Still in the core: calling a model (`llm.ts`), the built-in tools and sandbox, the guard (data levels and budgets at
  every send), eval scores, subscriptions and config. The core passes those in.
- In the library `tools` must be given; the core's `runAgent` still falls back to its own. The masking and publish
  tests moved with their rules, apart from the parts that need the core.
- The core now needs three workspace packages at run time. They are in the Docker image, the desktop bundle,
  `annex install --system` and `move-core-to-agent.sh`. `packages/cli/test/library-packages.test.ts` fails if a package
  the core needs is missing from one of them.
- `npm run check` needs no build first: type checks, tests and `npm run dev` read the libraries' source
  (`paths` in `tsconfig.base.json`, `library-sources.mjs`). A new library goes in both.
- Run `npm ci` after pulling, for the links in `node_modules`.
- Not tried: a Docker build, `ci-move-core.sh`, and the system install on macOS and Windows.

### 2026-12-23 · Claude Code · Bug check of Annex and Oriel

- Oriel's core: git worktree work takes turns per repository (`sandbox.ts`); chats save the message before any work;
  event numbers start from the clock; an empty answer counts as an outage; small settings files go through
  `kept-file.ts` (use it for new ones). Tokens never start with a dash.
- Terminal: `annex chat`, `annex code` and `annex-chat` take messages while the agent works. ACP still can't.
- Web: sign-in on a first visit, no double sends, recovery after the core restarts, Personal/Annex follow the
  address, phone layouts.
- Hub: every request gets an answer. Bad input is 400, too much is 413, and a fault is 500 with its type and line in
  the log (tokens masked). It used to drop the connection.
- Tested with a pretend model, a local hub and two real connectors: plan, work, changes asked for, approval. The full
  suites pass; under heavy load a few core tests go over their 5 s limit and pass alone.
- Not tested: real providers, Windows, Linux, the Tauri app, a real sandbox runner. Not deployed.
- Branch `bug-check-2026-12-23`.

### 2026-12-23 · drew-codes-things · Previews from jobs, and share links

- Previews belong to a chat or a task (`Preview.chat` or `Preview.task`). Coding jobs get
  `show_preview`, a `preview` event goes on the timeline, and `TaskView` shows the pane.
- Share links: `shares.ts` (store), `share-copy.ts` (what goes in the copy), `share-page.ts` (the page
  and its policy), `share-routes.ts` (routes and the try limit), `share-box.tsx` in the web app. The
  copy is an allow-list: add a field on purpose, never by passing the task through.
- `answerWithoutChanges` in `tasks.ts` cuts what the core adds to a coding answer (checks, files, diff).
  A new line added there needs its first words in `CODING_NOTES`, or it would be shared.
- `Task.workedLocalOnly` stays on a task that ever worked as local-only. Tasks from before this change
  have no such mark, so only their current level and uploads count.
- `strictestLevel` in `data-policy.ts` decides for tasks, chats and previews alike whether something may
  be shared. A chat keeps the level it was made with, so its project's present level is asked as well.
- Shared pages are cleaned first and checked for private details last, so nothing that is taken out can
  leave an address whole. Only pictures the core built into the page itself skip that check.
- Not tried: a real model showing a preview from a job, the desktop app, and a link through a real
  tunnel, from a phone, or in Safari or Firefox.

### 2026-12-23 · drew-codes-things · Windows from previews, and ports in the install script

- A local-only preview can no longer open a window: no `allow-popups` in the pane's frame or in the
  policy it is served with, and links and sources the pane draws itself are plain addresses. Keep
  `frameSandbox` in `preview-pane.tsx` and `previewPolicy` in `previews.ts` the same. The desktop
  app shows the same page, so it needed nothing of its own.
- The app's page has `Cross-Origin-Opener-Policy: same-origin`, so windows opened from other
  previews in the pane get no opener. Browsers ignore it over plain http from another machine.
- `install.sh` takes only a whole number from 1 to 65535 as a port. `ORIEL_PORT` is checked before
  anything else happens; `server.port` in a config after the build, since reading it needs `yaml`.

### 2026-12-23 · drew-codes-things · Fixes after a review of previews, coding workers and the install script

- Previews: a local-only preview no longer has "Open ↗". In a tab of its own its page could set
  `location.href`, or use a meta refresh, and send its text to another machine; in the pane both
  are blocked. Other previews keep the link.
- `jail.ts` hides opencode's and ArtyCode's logins (`~/.local/share/opencode`, `~/.config/arty-cli`,
  and where the XDG variables move them). `jail-logins.test.ts` reads the list in SUBSCRIPTIONS.md
  and checks it against the macOS and the Linux jail, so add a new CLI's folder to both.
- A `subscription-usage.json` with a route's runs missing turns the workers off again: `{}` started
  the run limits over. Only opencode and ArtyCode may be missing, and only both together.
- README and SERVICE.md no longer pipe a script from `main` into `sh`. They clone, check out a tag
  and run `install.sh --ref <tag>`. Left for the owner: this needs a release tag that has
  `scripts/install.sh` in it.
- `install.sh` reads the port with the `yaml` package, from `AGENT_PLATFORM_CONFIG` when that is set,
  and both commands use that same config. An update is built in a folder beside the installed one
  and put in place once it worked, so a failed `npm ci` leaves `annex` as it was.
- Tests for guards that could be removed unnoticed, in all four branches. No behaviour changed in
  the terminal session.
- Left: a page in the pane can still open a new tab when the owner clicks in it, also in a
  local-only preview (`allow-popups`).

### 2026-12-22 · drew-codes-things · Private keys and speed in `mask.ts`

- `private-keys.ts` is new. From a `BEGIN` mark to its `END` mark everything is
  hidden, whatever the lines look like. Without an `END`, up to 500 lines that
  look like a key are hidden, also behind a path, a line number, a comment mark or
  a quote. Two marks with fewer than 16 key characters between them are code and
  stay.
- A secret that starts like a version, a web address or a name with dots is hidden
  again.
- No pattern may take longer than its text is long: `mask-shapes.test.ts` tries
  hostile text of 100,000 and 1,000,000 characters. Add a new pattern there too.
- An open question goes to the phone once the connection is up, also when it was
  down at the time of asking.

### 2026-12-22 · drew-codes-things · Fixes after a review of `m2-m3-gaps-22dec`

- Project notes and memory are no longer part of a message. They travel beside
  it (`ChatMessage.notes`, with their data level) and `Guard` adds them when it
  sends, for the model that really gets it (`outgoing.ts`). Before, a sub-task
  that waited for a slot could take local-only notes to a cloud model. New code
  that gives a model notes must use that field: text put into `content` is not
  checked.
- A yes for a cloud model keeps the model, its provider, its data level and the
  kinds of text the question named (`CloudConsent`). When one of them differs,
  the answer no longer counts. A yes stored before this counts as no.
- Results of `search_chats`, `list_jobs` and `forget` do not go to that model; a
  line says so in their place. The question says what goes and what stays.
- A yes in a chat is checked against the project again after the answer.
- A failed call counts toward the budget of one task with an estimate
  (`failed-calls.ts`). The day and month totals do not change.
- `mask.ts` knows more forms and never hides the rest of a file. It is still a
  guess, and API.md says so now.
- A task whose cloud question is open at a restart goes back to the queue and
  asks again. Stored tasks start after the constructor, once the projects are
  known.
- The alert switches are 44 px high on a phone, also on the chat page. Measured
  in headless Chrome, not on a real phone.
- Left for the owner: an older core drops `removedRules`, a phone question shows
  the first 80 characters, the monthly budget, and going from a free to a paid
  model when a provider is down.
- Seen and left: a sub-task with no local model fails when the cloud question of
  another sub-task is still open, instead of waiting for the answer. The yes for
  moving a waiting task is still kept by model id only; the data level is checked
  all the same. A failed run of a subscription CLI is not in the ledger.

### 2026-12-22 · drew-codes-things · M2 and M3: the parts that were left out (branch `m2-m3-gaps-22dec`)

- Usage of the Anthropic and Google adapters is in the spend ledger (`onUsage`,
  cache tokens too); it costs nothing in the ledger until a `price` is set. Both
  adapters are in `annex install --system` and the Docker image.
- `providers: { allow, forbid }` on tasks, chats, scheduled jobs and projects
  (`data-policy.ts`), and `budget: { spend, tokens }` on one task
  (`budgets.ts`). Both are checked in `Guard` before every model call.
- `cloud-consent.ts`: a local-only task or chat with no local model asks the
  owner about one named model, at the `publish` tier. The yes is
  `Job.cloudModel`: it exempts that one id from the data level and nothing else.
  Unattended chats and pinned models are refused as before.
- `tasks.queue.overflow`: a task that waited too long may move to a listed model
  with a free slot (`JobQueue.takeOrMove`, event `moved`), after asking as
  PLAN.md says. Off by default. The answers are read from the timeline
  (`moveAnswer`), so the same model is not asked about twice.
- `provider-down.ts`: a task goes on with the next allowed model when a provider
  is unreachable, rate-limited or answers 5xx. `TaskStore.barred` leaves the
  model out until the run ends.
- `mask.ts`: `Guard` masks the secrets it recognises in every message to a model
  that is not `local-only`. A server of your own needs `data: local-only` to get
  the real text.
- The Anthropic adapter passes thinking blocks back between tool turns, with a
  fingerprint of what came before them, since the service refuses a block after
  an edit.
- A reopened chat shows its steps as they read live (`viewOf`).
- PDF uploads (`pdf-text.ts`): text only, kept as a `.txt` upload. New
  dependency `unpdf` (MIT, none of its own). The worker thread bounds time and
  memory; it is not a sandbox.
- A switch per kind of alert push: `GET`/`PUT /api/push/alerts`, shown in the
  Watchers view.
- MLflow 3.19 and TensorBoard 2.22 were tried as real local servers. One fault
  found and fixed: MLflow keeps infinity as the largest double, so the NaN rule
  did not fire.
- The question about stopping or fixing a run now escapes its name.
- Not tried: a real Anthropic or Google key, a real Docker build, the system
  install on Windows and macOS, a real phone, a real Weights & Biases account,
  and the new switches in a browser.
- Event paging was measured and left: a 24-step coding task is 30 KB with 1 KB a
  step and 202 KB at the largest step size. A screen that reads it again after
  every event moves 0.5 to 1.7 MB over the whole job.
- Still left: a jail or container that lets a signed-in subscription CLI
  through, the Settings screen for providers, watchers from chat (on purpose).

### 2026-12-22 · drew-codes-things · Review fixes: tool shop, desktop, privacy, agent loop

- **Blocks a model writes** are read by the functions under "the [blocks] a model writes" in `network/tools.py`, not by
  patterns in `hub.py`: they go over the text once. Do the same for a new block; a test sends hostile text to each.
- **Checks:** `result.checks` can also be `unknown`, for when the last check can't be told to have passed.
- **Shop:** approving or refusing a tool names the version that was read; if its author saved another meanwhile, the
  answer is 409. Of long output models get the start and the end, on both sides and in small contexts too.
- **Numbers:** a deleted project's number is never given out again (`last_deleted_project` in the settings).
- **Files for Annex:** `annex-tools.ts` judges and shows a file by its real path and sends only what it opened there.
- **Runner 4:** it tells the hub which projects it has copies of and removes deleted ones; put it on the bench with the
  hub. Until then the bench keeps those copies.
- **Privacy:** a notice carries `project_id` (`room.post(..., about=)`) so it goes with its project's owner, and
  `NAMED_IN` finds the ones that name somebody: add the wording of a new notice there. A new table with something of a
  person in it also belongs in `delete_account` and `export_account`.

### 2026-12-22 · drew-codes-things · Review of the desktop app and its macOS release

- Merged the sites and look work into the desktop branches (#51, #56, #58).
- The owner token goes only to a core that proves it knows it (`GET /api/core-proof`): with no core
  running, any program on the port got it. A core older than this shows its sign-in page in the app.
- The app starts a core only where nothing listens, one search at a time; `localhost` tries every
  address. Its log is private, the first commit works for people who sign commits, a core at an IPv6
  address no longer hangs the starting page, and a core on `0.0.0.0` or `::` opens signed in.
- One core per data folder: a core locks it (`core.lock`) and takes its port before it reads a stored
  job, so a second start changes nothing. See SERVICE.md.
- Release workflow: the app is compiled before the secrets are there, they stay in the signing step,
  actions are at commits, and Node.js is a fixed version with a checksum. It still has never run:
  that needs the owner's Apple account.
- The Windows `.ps1` test had been close to its time limit on every run; it is quicker now.
- Left as they are: opening the app twice on Windows or Linux gives two windows, and the second uses
  the core of the first; a signed build without the notarisation key still drafts a release.

### 2026-12-22 · Claude Code · The agent loop, Oriel first

- `packages/core/src/harness.ts` (rules), `explore.ts` (read-only helper) and a reworked loop in `agent.ts`: retries,
  half replies, repeat detection, checks from what really ran, room, messages while it works. How it behaves is in
  [HARNESS-FEATURES.md](HARNESS-FEATURES.md#the-agent-loop).
- Anything that calls `runAgent` gets it. New stop reasons are `stuck` and `model_error`; `result.checks` is null when no
  code changed.
- The terminal chat and ACP cannot send a message while the agent works yet. The web app can.
- Annex: `[read]`, `[find]` and `[edit]` in `network/hub.py`, helpers in `network/tools.py`. The connector retries.

### 2026-12-22 · Claude · Rounder look, and plainly free

- The owner asked for a rounder, sleeker look and for it to be clear that nothing is charged for. Both are in
  DECISIONS.md. Corner sizes live in `brand/tokens.css`; the websites work them out from `radius` in `theme.ts`.
- `.rows` is a group of rows in one rounded card, and `.band` a section set into a rounded panel. The websites and the
  hub's pages both have them.
- The web app's changes are in `styles.css` and `chat.css` only, so open branches that touch `Chat.tsx` are unaffected.

### 2026-12-22 · Claude Code · A guide, a tutorial, and a test copy of Annex

- **Guide:** `guide/guide.md` is the one source. `npm run build:hub -w @agent-platform/chat-design` puts it in
  `network/static/help.html` and `packages/core/src/guide-text.ts`; `npm run check` fails if they are out of date.
  `packages/core/src/guide.ts` finds the answers for both. When you change how something works, change its entry.
- **Oriel:** `#help` page (`apps/web/src/Help.tsx`), `GET /api/guide`, and a `read_guide` tool in the owner's chats.
- **Annex:** `/help`; first steps and a tour in `index.html`, from `me.steps` in `/api/state`.
- **Test before live:** `network/deploy/ship.sh test`, try it, then `ship.sh live`. See docs/HOSTING.md. Don't
  copy files onto the live hub by hand any more.
- No AI answers visitors on `/help`: that would put someone's model server behind a public page.

### 2026-12-22 · Claude Code · Annex: tool shop, shared desktop, privacy policy; project files

- **Tool shop and desktop:** `network/shop.py`, `desk.py`, `starter-tools/`, `/tools`, `/desktop`. Models ask
  with `[tool name=…]` or `[desktop]` in a reply; `ask_again` in `hub.py` hands the job back with the answer.
  A host approves each version of a tool. Runner is v3 (`can`: `code` or `desktop`); v2 runners still work.
- **Privacy:** `/privacy`, `/api/me/export`, pruning (`keep_logs_days`, `keep_shots_days`), nightly backups kept
  14 days. The numbers on the page are tested against the settings. Change `TERMS_CHANGED` when the terms or the
  policy change in a way that matters: members then see a notice.
- **Project files:** SUPPORT, GOVERNANCE, CHANGELOG. The owner should read GOVERNANCE and the policy: the wording is a first draft.
- **Fixed on the way:** `alpine-bench.sh` called its own `install` instead of the system's; direct sandbox runs
  were never timed out when no project was active.
- **One design:** `brand/tokens.css` holds the colours and type for Oriel's web app and the hub. The hub's stylesheet,
  and the bar and footer of its public pages, are built with Tailwind from `apps/chat-design/hub/` into `network/static/`
  and committed, so running a hub still needs only Python. After changing a hub page, its bar or its colours run
  `npm run build:hub -w @agent-platform/chat-design`; `npm run check` fails if you forget.
- **Oriel to Annex:** `packages/core/src/annex-tools.ts` (`annex_tool`, `annex_sandbox`, `annex_desktop`). Each asks the
  owner every time, with the file names and steps in the question. Offered only when linked, in the owner's own chats
  that aren't local-only. `/api/public` may be read by other sites, so the websites can show the live status.
- **Tested end to end** on a throwaway hub with the real sandbox and desktop: three owners' connectors, a review that sent
  work back, a handoff, then Oriel's chat using all three tools. The models were scripted.
- **Then with a real model** (Qwen4 35B): it spent its whole answer limit thinking and handed in nothing. `connector.ask`
  now asks again with twice the room and thinking off, remembers that for the rest of the task, and tells the hub
  (`cut` in `/api/agent/reply`) if there is still no answer. Members get it when they fetch `connector.py` again.

### 2026-12-18 · drew-codes-things · M1: a real GitHub push from a Windows job

- Step 11 of the Windows list, on the Windows 10 Pro VM (PowerShell 5.1,
  Node 26.13.0, Git 2.56.1) with origin/main d483b59: `annex install
  --system`, a work repository in `%ProgramData%\annex-work`, a coding task
  run by a local stand-in model, then `annex pr <task>`. The service, as
  `annex`, pushed the task's branch over HTTPS with the token from
  `ANNEX_GITHUB_TOKEN` in `%ProgramData%\Annex\env` (a fine-grained token
  for one throwaway repository: contents and pull requests read and write)
  and opened the pull request. So `safe.directory` for `annex-work` survives
  `pushEnv`'s `GIT_CONFIG_*` entries on Windows.
- Seen on the way, all from the test setup and not Annex: without contents
  write GitHub answers 403 "Write access to repository not granted"; a work
  repository made with `git init` instead of cloned gets 422 "no history in
  common with main" when the pull request is opened. Both messages reach the
  CLI as written.

### 2026-12-18 · drew-codes-things · M3 extras: screens, alert pushes, start_run (branch `m3-extras-18dec`)

- Screens: `ops-lib.ts` (pure helpers) and `ops-panels.tsx` in `apps/web`,
  shown in the chat's side panel (Training runs, Watchers; `/runs`,
  `/watchers`) and as Runs and Watchers tabs in the phone app. They use the
  existing owner-only routes; a 403 becomes a plain notice. Stop calls the
  existing stop route. Fix calls the new `POST /api/runs/:id/fix`
  (`RunStore.requestFix`), which asks through the remote approver like a
  rule does and answers 202.
- Web Push for alerts: `alert-push.ts` is one more `Alerts` channel on the
  push store (`PushService.notifyAlert`). `AlertChannel.send` now gets a second
  argument with the entries and whether it is the quiet-hours digest. The
  payload is only a title and a kind; `sw.js` knows the four kinds. `main.ts`
  makes the `PushService` and `createApp` takes it in `extras.push`. Only the
  owner token can subscribe, which is what keeps these away from named
  tokens. No per-kind setting: there are no push settings to put one in.
- `start_run` chat tool (`run-tool.ts`, `ChatService` option `startRun`):
  same gate as `start_job`, asks every time.
- Still left: watchers from chat or the API (config.yaml only, on purpose).
  The trackers were tested against local fakes only. Two display lows from
  review: the remote fix question (Discord, Telegram, Slack) shows the run
  name unescaped, and the chat's tool-call step line shows raw arguments.

### 2026-12-17 · drew-codes-things · M3: hand-off, runs, watchers, quiet hours (branch `m3-17dec`)

- Chat hand-off: `POST /api/chats/:id/handoff`, the `start_job` tool (asks
  every time) and `/job` in `annex chat` and the web chat. Owner chats only;
  a chat a named token made or wrote in, or an unattended one, is refused.
- Runs: `runs.ts`, `trackers.ts` (MLflow, Weights & Biases, TensorBoard),
  `alerts.ts`, routes in `ops-routes.ts`, `annex run ...`. A run Annex
  starts runs outside the sandbox as the service's account, so starting one
  is owner token only; its environment is the coding CLIs' basic one plus
  `runs.passEnv`. Stop and fix are opt-in per run and need a yes through the
  remote approver.
- Watchers: `watchers.ts`, defined in config.yaml only (`ci`, `models`,
  `schedules`, `queue`); alert-only unless `fix` (ci) or `rerun` (schedules)
  is listed, and then asked once per problem.
- Quiet hours (`quietHours`), bottleneck warnings (`bottlenecks.ts`,
  `GET /api/bottlenecks`) and more `annex doctor` checks (`ops-doctor.ts`).
- Changes to existing code: `createApp` takes a last `extras` argument
  (`mounts` for route groups in other files, `doctorChecks` appended to
  `GET /api/doctor`, which is now async); `main.ts` names the remote approver
  so runs and watchers share it; `checkRunState` and `commitStatusState` in
  `github.ts` are exported; `ChatService` takes an optional `startJob`.
- Left: runs and watchers screens in the web and phone apps, Web Push for
  alerts, a chat tool to start runs. The trackers were tested against local
  fake servers only; Weights & Biases is built against its documented GraphQL
  API, never tried with a real account.

### 2026-12-17 · drew-codes-things · Token follow-up lows (branch `token-lows`, not pushed)

- Instruction files a token may have written are quoted on every visual line
  now: `quoted` in `chat.ts` splits on CR, CRLF, LF, vertical tab, form feed,
  U+0085, U+2028 and U+2029, not only LF, so a fake "Project instructions
  from the owner:" line cannot appear unquoted.
- `search_chats` in the owner's turns that run outside the sandbox leaves out
  chats a named token made or posted in (`by` is a token, or `tokenTouched`).
  Leaving them out was chosen over labelling them: a label only works if the
  model heeds it, and the point of those turns is that nothing a token wrote
  steers them; the owner still reads those chats in the app. Owner turns that
  run in the sandbox, and token turns, search as before.
- Docs: `pullRequest: granted` lets a token push a branch and open a pull
  request with the owner's GitHub credentials; merged and pulled, the owner's
  own work runs it. Said in API.md and in `annex project rule` help.
- Left for Jacob: L4 of review 3 (a token answering an outside-tier question
  in the owner's task or project chat runs that one command outside the
  sandbox).
- Tests: 5 in `chat.test.ts` (CR, U+2028, U+0085, U+2029, form feed) and 1
  in `projects.test.ts`; all 6 failed before the change.

### 2026-12-17 · drew-codes-things · Commands a named token causes run in the sandbox (branch `token-chats-jailed`, not pushed)

- HIGH (pre-existing): a named token's own chat ran commands on the host as
  the service user. `node` and `python` are on the default allowed list with
  any arguments, so `write_file x.js` then `run_command "node x.js"` (no
  question asked) read the shared folder and `dataDir/owner-token`; with
  that token, `GET /api/files` and `GET /api/tokens` answered 200. Any named
  token could become the owner. Reproduced on a real core.
- `chat-service.ts`: a turn runs in the sandbox (or the container when one
  applies) when the chat is unattended or `causedByToken`: made by a named
  token, the message came from a named token (so a token posting into an
  owner's chat is jailed too), or a token has touched it (below). `tasks.ts`: `runsJailed` does the same
  for a task a named token started, `interactive` or not, and for a
  revision a named token asked for. Owner chats and owner `interactive`
  tasks are unchanged.
- `jail.ts`: the sandbox now also hides the shared folder (`dropDir()`),
  unless it is the job's own folder (the owner's jobs and phone chats, and a
  token's job without a project repository, run on it). A hidden path that
  is the job's own folder is no longer remounted read-only.
- Checked, no change needed: no tool path besides `run_command` runs code
  (subtasks have no tools, evals have no tools and are owner only, the
  skill-store check is already jailed, subscription workers are owner only).
  Jobs a token set up were already jailed (unattended). Inside the sandbox
  on Linux: the owner token is gone by absolute path, `/proc/self/cwd`,
  `../` and a symlink made in the job folder; only `PATH`, `LANG`, `CI`,
  `HOME`, `TMPDIR` reach the command; only the jail's two processes are
  visible; the open descriptors are the command's own stdio and Node's
  internals. `read_file` on a symlink to the token refuses ("leads
  outside"). With no sandbox, `runnerFor` already refuses when `jail` is
  set, so token chats and tasks now fail closed with `NO_JAIL`.
- MCP tools and the agent browser run in the owner's own processes (the
  browser with Annex's profile, where the owner may be signed in), so the
  same chats no longer get them by default. `mcp.ts`: a server in
  `~/.annex/mcp.json` with `"tokens": true` (default false) also gives
  `startMcp`'s new `tokenTools`, which always ask, `trusted` or not, at the
  `publish` tier (`OWNER_ONLY_TIER`, now exported from `owner-tools.ts`), so
  a token's answer gets 403. `config.ts`: `browser.tokens` (default false)
  offers the browser to those chats, with its questions at the same tier
  (`onlyOwnerAnswers` in `chat-service.ts`). Tasks never had either.
- Review 1 of this branch (after merging PR 40):
  - F1 HIGH (pre-existing): a token's jailed turn could write `AGENTS.md`
    and a script into the working copy, and the owner's next turn there ran
    unjailed, took that `AGENTS.md` as the owner's instructions and ran the
    script with allowlisted `node`; a token's "always" also answered in the
    owner's later turns. Now sticky: `Live.tokenTouched`, saved as
    `SavedSession.tokenTouched`, is set when a named token sends a message
    or answers a question (`answerApproval` takes who answered), and
    `causedByToken` includes it, so every later turn is jailed and gets no
    owner MCP tools or browser. "Always" answers from tokens go to
    `alwaysFromTokens` and count only in turns a token causes. In such
    chats the instruction files get a heading that says they may not be the
    owner's (`chatSystemPrompt(..., instructionsFromOwner)`). Tasks:
    `Task.touchedByToken` is set by a token's revision or answer;
    `runsJailed` includes it; a token's "always" (`alwaysFromTokens`) counts
    only in jailed passes (`approverFor` gets the pass's `jailed`).
  - F2 MEDIUM (pre-existing): `POST /api/tasks/:id/pr/comments` by a token
    started the revision as the owner (`sendReviewComments` left
    `fromOwner` and `spender` at their defaults), unjailed. The route now
    passes `heldByOwner(c)` and `nameOf(c)`. `message()` has no other caller
    with defaults from a token route.
  - F3 MEDIUM (pre-existing): a token's plan-mode chat (and `@` mentions)
    read the owner's real checkout in the core process, untracked files
    such as `.env` included. `rootOf` now uses the working copy when a token
    caused or touched the chat.
  - Lows: `browser_click` and `browser_type` in a token's turn ask (owner
    only) before acting on a page whose site the turn has not approved
    (`askBeforeActing`); jobs a token set up get no opted-in MCP tools
    (nobody is there to answer, and a `full` job's approver says yes to
    everything); the two tests that stopped early on 403 after PR 40 now
    use a granted project chat; a nested `.git` a token made gives 409 on
    `GET /api/chats/:id/diff` instead of 500 (chosen over refusing writes,
    because a jailed `node` could make one anyway).
  - Noted, not changed: inside bwrap `/proc/1/cmdline` is bwrap's command
    line and lists the hidden paths and the job root (names only, no
    content); a token's job with no project runs on the shared folder and
    sees all of it (approved by the owner, PR 38; worth a line in the
    approval text); with a container and `tasks.container.network: true`
    a token's commands have the network (API.md says so now); owner jailed
    runs no longer see the shared folder, and an owner chat a token has
    touched loses the browser and owner MCP tools.
- Review 2 of this branch:
  - N1 MEDIUM (from review 1's fix): `tokenTouched` was saved only when the
    turn ended, so a token could park its turn on a question, and after a
    restart the owner's next turn ran its files unjailed. `markTokenTouched`
    now saves the chat at once (in `send` before the turn and in
    `answerApproval`) and refuses with 503 when it cannot. A task's answer
    path saves `touchedByToken` at once too.
  - N2 HIGH (pre-existing): any named token could apply its chat (and a task
    by the same rule) into the owner's checkout, with no project, and the
    owner's next fresh chat ran the token's script and read its `AGENTS.md`
    as the owner's. `DEFAULT_APPROVALS.apply` is now `owner`, which covers
    work with no project and new projects; a project can still set
    `granted`, and API.md and `annex project rule` help say what that means.
    Existing projects keep the `granted` they were saved with (they store
    all three rules, so a default cannot be told from a choice): Jacob may
    want a migration or a note in the release.
  - N3 MEDIUM (pre-existing): `remember` (and `forget`) were offered in
    token turns and wrote the owner's global notes (or the project's), which
    every owner chat puts in its prompt. Neither is offered in a turn a
    token causes or in a chat it touched. Checked the other things owner
    prompts include: instruction files (handled by apply and the untrusted
    heading), approved skills (`propose_skill` stays, since only the owner
    can approve a proposal and sees its body), project notes (only by
    `remember` and the owner-only memory routes) and the file overview.
    Instruction files in the shared folder, which a token's job with no
    project can write, are now shown to the owner's jobs and phone chats
    under the untrusted heading.
  - Lows: untrusted instruction lines are quoted with `| ` (K1); API.md has
    the upgrade note (chats a token wrote in before this change have no
    flag) and that with no sandbox the owner cannot run commands in a
    touched chat.
  - Left for Jacob (review 2 L4, pre-existing): with `commands: granted`, a
    granted token answering "once" to a question from the owner's own
    unjailed turn (or owner `interactive` task) lets that one command run
    outside the sandbox. The token cannot choose the command. Closing it
    would mean tokens answer only questions from sandboxed work, which
    changes what `safety.test.ts` "lets it answer the rest" and the
    commands-rule test in `projects.test.ts` were written to allow, so it
    is your call.
  - macOS CI (PR 41, run 49994782904): 9 jailed token tests failed with
    `EPERM ... lstat` on a folder above the job folder. Cause, not only the
    test layout: on macOS `deny file-read*` on a subpath also denies
    looking up the hidden folder itself, and node resolves a script's path
    by `lstat` on every folder above it. Real installs keep chat and task
    working copies in `~/.annex/sandboxes`, inside the hidden `~/.annex`,
    so jailed `node` (and similar) runs there failed the same way before
    this branch (non-`interactive` tasks); this branch made it reach token
    chats and the tests. `jail.ts` now adds `(allow file-read-metadata
    (literal ...))` for each hidden folder between a hidden path and the
    job folder (`hiddenFoldersAbove`), after the deny, so lookups pass while
    listing and reading stay denied. Not run on a Mac here (VM 114 was
    unreachable); the profile text was printed and checked, and the PR's
    macOS CI is the proof.
  - Jacob's tests changed for the new rules: `projects.test.ts` expects
    `apply: owner` as the default (also for work with no project), the
    approve test sets `apply: granted` on its open project, and the
    grant-gone test no longer lists `remember` and `forget` for a token's
    turn; in `safety.test.ts` the action-log test now shows a named token's
    `/approve` refused (403) and the owner's recorded.
- Defaults chosen with no precedent, for Jacob to confirm or change: a
  token's chat and `interactive` task lose the network inside commands and
  can no longer write outside their working copy (as unattended runs);
  tokens on a machine without bubblewrap or the macOS sandbox cannot run
  commands at all, which includes every Windows machine (`jailAvailable`
  is false off macOS and Linux), unless a container runtime applies, where
  commands other than `git` run in the container; owner jailed runs
  (non-`interactive` tasks) no longer see the shared folder; MCP and the
  browser are off for tokens until the owner opts in, and an opted-in
  `trusted` server still asks the owner in token chats.
- Tests: `token-jail.test.ts` (token own chat, token message in an owner
  chat, token task `interactive` and not, a token's revision of an owner's
  `interactive` task, token job, owner chat unchanged, shared folder hidden
  in the jail) and `token-jail-missing.test.ts` (no
  sandbox: token chat and token `interactive` task refused, owner chat
  runs). Red on 885be17 except the token job and owner-unchanged checks,
  which pass there by design; all green after. `token-tools.test.ts`
  (token chat and token message in an owner chat get no owner MCP tools
  and no browser, the owner's chat keeps both, token tasks get neither,
  `browser.tokens` parsing, opted-in tools offered with a token's answer
  403 and the owner's 200): red on 3961ac5 except the owner
  and task checks; the 403 part also failed when the tier was taken out.
  `token-sticky.test.ts` (T2, T2 after a restart, T2b, T3, J4, the task
  case, R2, L1, L2, L5): red on the merge 10a0779 except T2b (PR 40
  already answers 403); the instruction heading check also failed with the
  heading forced back to the owner's. Its review 2 block (N1 restart while
  a question waits, A1, A2 with explicit `granted`, task apply, M1, K1, the
  shared folder heading, an owner control): red on f335ec2 except the
  owner control, which passes there by design.
- Not covered here: a secret folder nested inside a job's own folder is
  shown again when the job folder is mounted (pre-existing, needs an odd
  layout); `search_chats` and approvals on others' chats are on PR 40.

### 2026-12-17 · drew-codes-things · What a token may do in chats it did not make (branch `token-chat-scope`, not pushed)

- P1 (pre-existing): a named token could post into the owner's chats with no
  project, including a chat on the shared folder, and read the shared folder
  through it, though it may not open that folder itself. In `server.ts` a
  named token now acts on a chat (every write under `/api/chats/:id` but
  `stop`, answering questions included) only if it made it (`ownsItem`, name
  and stamp) or the chat is in a project it holds; otherwise 403. Chats on
  the shared folder are hidden from a token that did not make them: 404, out
  of the list and out of the chat event stream.
- X2 (pre-existing): `search_chats` in a token's chat walked every saved chat
  with no project, the owner's shared-folder chats included.
  `knowledgeTools` and `searchChats` take a chat filter; a token's turns skip
  chats on the shared folder that the token did not make.
- X3 (pre-existing): a token could answer any question that was not at the
  publish tier on chats it did not make, including commands off the allowed
  list with "always", `web_fetch`, `web_search` and `schedule_job`. Answering
  is now an action like the rest, so it needs the token's own chat or a
  project it holds. `test/chat-publish.test.ts` (Drew, PR 21) now makes its
  chat the laptop token's own, so it still checks publish against the rest.
- L1: whether a chat is on the shared folder is recorded when the chat is made
  (`onSharedFolder`, in `shared-folder.ts`), saved and restored, and reported
  by `ChatService.scope`. A chat is hidden when it is marked or its folder and
  the current shared folder contain one another; an older chat without the
  mark counts as on the shared folder when its folder or the shared folder
  cannot be resolved, and that guess is not saved, so it is worked out again
  next time. Folders are compared with `realpathSync.native` and, on Windows
  and macOS, without regard to case: the first Windows CI run showed the JS
  `realpathSync` leaves 8.3 short names (`RUNNER~1` in the temp folder) while
  the chat's folder comes back from git in long form, so the two never
  matched and nothing was hidden.
- U2b: `persist` always writes `unattended` now, so a missing field means a
  chat saved before PR 39. Such a chat counts as unattended when a token made
  it and its title starts with the job run marks (`JOB_RUN_TITLE`,
  `HOOK_RUN_TITLE`, now shared by `assistant.ts`); owner-made old run chats
  need no guess, as tokens cannot act on owner chats any more.
- L-a: a token job's approval question now also says, for `ask` or `full`
  access, that its commands can still read other folders on this machine,
  but not keys or Annex's own data. Telling the owner was chosen over
  capping token jobs at `read`: the owner approves each token job, the
  access is the owner's choice, and the jail does keep writes and the
  network in.
- Defaults chosen with no precedent, for Jacob to confirm or change: tokens
  still read the owner's chats with no project (except on the shared folder),
  as before; a token may still stop any chat it can see; the shared folder
  rule also hides project chats on the shared folder from granted tokens that
  did not make them; after the upgrade, older chats are hidden from tokens
  while the shared folder does not exist (fail closed). Install notes still
  reach every chat's prompt, tokens' included, as before.
- Not here: token chats running commands outside the jail (X1) is fixed on
  its own branch, `token-chats-jailed`.
- Tests: 12 in `projects.test.ts` and 4 in `shared-folder.test.ts`. 9 of
  the first 10 failed on the earlier code; the one that checks a token still
  drives its own and granted project chats passes on both, as a guard. Two
  more (a chat hidden once the shared folder moves onto it, no saved guess)
  and the case test failed before the second fix; the link and fail-closed
  unit tests pass on both, as guards.

### 2026-12-17 · drew-codes-things · Unattended chats, token job tools and where token jobs run (branch `unattended-chat-hardening`, not pushed)

- H1 (pre-existing): any named token could post into a live unattended
  chat (an owner's job run, a token's own job run, the Telegram or Discord
  conversation), and the chat's stored approver answered for it, so a
  full-access job's approver said yes to anything, publish tier included.
  `server.ts` now answers 403 to a named token on every write under
  `/api/chats/:id` of an unattended chat except `stop`; `ChatService.scope`
  reports `unattended`, and the flag is saved with the session
  (`SavedSession.unattended`) and restored, so a restart keeps a run chat
  unattended (without its approver).
- M1 (pre-existing): `list_jobs` and `cancel_job` in a token's chat now only
  see jobs with that token's `by` and `byToken`; owner chats are unchanged.
- M2 (design): a token's job runs in a copy of its project's repository when
  the project has one (`ChatService.projectRepo`), and does not back up the
  shared folder then. Otherwise it still runs on the owner's shared folder,
  and the owner's approval question now says so in words, with the token's
  name. A fresh empty folder per run was not cheap: `ChatService.open`
  checks a plain folder again when a chat is reopened (`checkFolder`), which
  refuses folders under the hidden `~/.annex`, and a folder in the system
  temp folder is gone after a reboot, so the run chat would stop opening.
- PR 38 lows: `creatorCheck` refuses a job with `by` and no `byToken`;
  `POST /api/schedules` drops `by` and `byToken`; the assistant checks the
  creator again after the run's chat is made, and removes the chat and fails
  the run if the token went in between; the owner's question names the token
  and where the job runs.
- Defaults chosen with no precedent, for Jacob to confirm or change: the
  owner may still post into an unattended chat and the turn uses that chat's
  approver (the access the owner gave the job or the phone), rather than
  being refused or asking in the web page; a token may stop an unattended
  chat it can see but not delete it; token jobs outside a project with a
  repository keep the shared folder (the owner is told); a skipped run
  removes the chat it had just made.
- Tests: 8 in `projects.test.ts`, each red on the PR 38 code; the repository
  choice and the `POST /api/schedules` stripping were each reverted to see
  their tests fail.

### 2026-12-17 · drew-codes-things · Token-made jobs, task stream close, Slack fake (branch `schedule-and-stream-fixes`, not pushed)

- Jobs from `schedule_job` in a named token's chat (P2 from the projects
  review, also on main before projects): the approval is asked at the
  `publish` tier, so only the owner can answer it; the job stores `by` and
  `byToken` (the stamp of the token that sent the message, from
  `Auth.itemStamp`); `Scheduler.useCreatorCheck` (wired in `main.ts` with
  `creatorCheck`, `Auth.itemStampOfName` and `ProjectStore.granted`) skips a
  run with `lastError` once that token is gone (a re-created name does not
  match) or lost the job's project; and the job runs as the token
  (`chats.create` and `chats.ask` get `by`/`byToken`), so its run chat is the
  token's, its budget is the token's and project notes and tools follow the
  token's grant. Touched: `schedules.ts`, `owner-tools.ts` (`scheduleTools`
  takes the creator), `chat-service.ts` (`ownerTools`, `send` and `ask` take
  the sender's stamp), `assistant.ts`, `auth.ts`, `server.ts` (the messages
  route passes the stamp), `main.ts`. API.md describes it.
- Defaults chosen with no precedent, for Jacob to confirm or change: a token's
  job runs as the token (not the owner), and the token can read its run
  chats; jobs with no `by` (the owner's, and all older jobs) run as the owner
  as before; a skipped run still moves `next` on, like a failed run; a manual
  `POST /api/schedules/:id/run` of such a job is skipped too. Left:
  `list_jobs` and `cancel_job` in a token's chat still see and cancel every
  job in its scope, the owner's included (as on main).
- `/api/events` (Jacob's handler, a real fault): the ping loop stopped only on
  `aborted`, but token revoke and logout call `close()`, which sets `closed`,
  so the loop kept pinging a closed stream and the task listener stayed. It
  now stops on either, and the revoke and logout closes remove the listeners
  at once, as the chat stream already does.
- `test/slack.test.ts`: `FakeSlack.raw` wrote to the newest socket even after
  it had ended, which gave the unhandled `ERR_STREAM_WRITE_AFTER_END` seen on
  CI (macOS PR 36, Windows PR 37); it now skips a destroyed or ended socket.
- Tests: 3 in `projects.test.ts`, 1 in `auth-hardening.test.ts`, 1 in
  `slack.test.ts`; each was red before the fix, and the creator check and
  run-as-token were each reverted to see their tests fail. The Slack file
  passed 20 runs in a row.

### 2026-12-17 · drew-codes-things · M2 projects with memory and approval rules (branch `projects-scoped`, not pushed)

- New `projects.ts`: `ProjectStore` keeps owner-made projects (id, name,
  optional repo, data level, budget, approval rules, granted tokens) in
  `dataDir/projects.json` (0600), like `tokens.json`; each project's notes are
  `dataDir/projects/<id>/memory.md`, read and written with the existing
  `knowledge.ts` functions. `project` is accepted on tasks, chats and
  schedules; `/api/projects` routes and `annex project ...` manage them. Docs:
  API.md (Projects section), PROVIDERS.md.
- Touched: `knowledge.ts` (`notesPrompt`, project notes, `search_chats` and
  `remember` take the project), `owner-tools.ts` and `schedules.ts` (jobs keep
  their project), `assistant.ts` (a job runs in a chat of its project),
  `chat-service.ts` (`project`, `by` on summaries, `scope()`), `tasks.ts`
  (`useProjects`, project notes in worker prompts, project data base, phone
  answers owner-only under `commands: owner`, `stopAll` filter), `guard.ts`
  (`jobLevel` base, a `project <id>` budget scope, `usageOfProject`),
  `budgets.ts` (`readLimits` exported, `project` on ledger lines), `server.ts`,
  `main.ts`, and the CLI. The CLI test harness can start with projects.
- Defaults chosen with no precedent, for Jacob to confirm or change: an
  install with no projects behaves as before, including every named token
  seeing every non-project task and chat; approval rules default to today
  (`apply` granted, `pullRequest` owner, `commands` granted) and the owner may
  set `pullRequest: granted`, which lets granted tokens push with the owner's
  GitHub token (security-sensitive); `publish`-tier questions stay owner-only
  whatever the rules say; `reject` has no rule (anyone who can see the task);
  a named token sees non-project items, granted projects' items and its own
  items (also after its grant is removed); a token not granted gets 404, not
  403, so project ids do not leak; only the owner makes or changes projects
  and reads project notes, and granted tokens see a short project view
  without grants or budget; a project's data level defaults to `dataPolicy`,
  the owner may set any level (looser included) and may still loosen single
  jobs inside it, a named token only tightens from the project's level;
  project tasks get install notes plus project notes in the worker prompt
  (tasks with no project still get none, as before); `remember` and `forget`
  in a project chat touch only project notes; install chats no longer find
  project chats with `search_chats` or see project jobs; a project chat sees
  only its project's jobs; a project with a repo pins tasks and chats to it;
  projects with unfinished tasks, chats or jobs cannot be removed, removed
  ids are never reused, notes stay on disk; a removed project's leftover
  items count as owner-only and `local-only`; revoking a token drops its
  grants; grants must name existing tokens.
- Open question in ROADMAP ("may a project's code and uploads go to other
  people's models"): answered per project by its data level, which defaults
  to the install's (`allow` unless set). A stricter default for new projects
  (PROVIDERS.md once planned "local only") is a one-line change in
  `ProjectStore.create` if Jacob prefers it; the network is not built, so no
  "other people's models" exist beyond configured providers yet. ROADMAP was
  not edited.
- Task uploads (branch `task-uploads`, built in parallel): no upload code was
  touched. Uploads under `/api/tasks/:id/...` are already hidden from tokens
  that cannot see the task (middleware in `server.ts`), and a task's models
  are chosen through `jobOf`, which now includes the project's level, so
  uploads that go only to models the task's guard allows follow the project
  too. If uploads need their own folder per project,
  `ProjectStore.memoryHome(id)` is the place to add a sibling.
- Tests: `packages/core/test/projects.test.ts` (29) and
  `packages/cli/test/projects.test.ts` (4); red on origin/main and the old CLI,
  and each rule was reverted one at a time (28 reverts) to see its test fail.
- Review round 1 fixes (same branch): acting on a project item now needs a
  current grant, so a token whose grant is taken away keeps read access to
  its own items, `stop`, `cancel`, `reject` and chat delete, and gets 403
  (not 404, it can already see the item) on every other write under
  `/api/tasks/:id/` and `/api/chats/:id/`; its chats and task revisions get
  no project notes, `remember`, `forget`, `search_chats` or job tools
  (`ProjectStore.actorGranted`, checked in `ChatService.runTurn` and
  `TaskStore.workerSystem`). A stamp of the token that authenticated the
  request (see round 2) is saved as `createdByToken` on tasks and `byToken`
  on chats; "its own items" matches name and stamp, so a
  new token reusing a deleted name does not inherit them, and older project
  items without it stay with the owner and granted tokens. `/api/queue` is
  filtered per token; `/api/events` drops events for tasks it cannot find;
  a token's chat event stream closes at the next event once it can no
  longer see the chat. Scheduled jobs' phone questions go to the owner only
  for `publish`-tier commands (already broken on main) and under
  `commands: owner` (`Approver` requests carry `tier` and `ownerOnly`). A
  chat whose project was removed runs `local-only` with no memory tools and
  never falls back to install notes, and a chat is refused if its project
  is removed while it is being made. 11 new tests, red before and green
  after.
- Review round 2 fixes (same branch): project tools (`remember`, `forget`,
  `search_chats`, `list_jobs`, `schedule_job`, `cancel_job`) check the
  sender's grant again when they run, so a turn under way when the grant
  goes cannot use them; notes already in that turn's prompt stay until it
  ends (documented). A locked chat's prompt no longer mentions
  `search_chats`. `Auth.authenticate` now records, in a `WeakMap` beside the
  principal it returns, a stamp derived from that token's hash
  (`Auth.itemStamp`); the request is stamped with the token that really
  authenticated it, and a same-millisecond re-create under the same name no
  longer matches. `Principal` and Jacob's auth tests are unchanged. In the
  `/api/chats/:id/events` handler (Jacob's), the ping loop now also stops on
  `stream.closed`, and every close (grant, token revoke, session end)
  removes the chat listener and the revoke listeners at once; before, a
  closed stream kept its listener and pinged a closed writer every 15 s.
  5 new tests, red before and green after.
- Known and documented, not changed: an owner or granted turn in a chat
  whose maker lost its grant runs with project access and the maker can
  read the answers (it reads its own chats); `GET /api/chats` reads each
  saved chat's file for its stamp, which costs one file read per chat.
  Not on this branch: a job a token scheduled while granted keeps running as
  the owner after the grant goes (also on main); it is a separate fix.
- Merged with task uploads (PR 36): upload routes are registered after the
  `/api/tasks/:id/*` middleware, so a token that cannot see a project task
  gets 404 on `GET /api/tasks/:id/uploads/:uploadId`, and a token whose
  grant went gets 403 on `POST /api/tasks/:id/message` with files (creating
  a task in a project it no longer has is still 400, as before). Uploads on
  a project task take the project's level through `jobOf`. Three tests guard
  this; they passed on the merge as is and each fails when its check is
  removed. Left: per-token upload usage still counts by token name
  (`upload.token`), so a re-created name takes over the old token's usage;
  switching it to the token stamp means threading the stamp through
  `TaskStore.message` and changing an upload test that counts by name, so it
  was not done here.
- Decision for Jacob (left as is): a chat's or task's data level is fixed
  when it is made; making a project stricter later does not change existing
  chats, the same as the install `dataPolicy` today.
- Left: a web app project selector (the task and chat forms have no data
  selector either); budgets only through the API, not the CLI; subscription
  CLI workers do not get project notes; Slack and other connector jobs never
  run in a project; skills stay install-wide; no per-project event stream.

### 2026-12-17 · drew-codes-things · M2 file and image uploads on tasks (branch `task-uploads`, not pushed)

- New `uploads.ts`: base64 `files` on `POST /api/tasks` and
  `POST /api/tasks/:id/message`; the type is read from the bytes (PNG, JPEG,
  WebP, GIF magic numbers; UTF-8 with no NUL for `.txt .md .log .json .csv`),
  names are cleaned and never used on disk (random 16-hex ids under
  `uploads/<task>/`, 0600 files in a 0700 folder). PDF is refused: there is
  no PDF reader in the dependencies and none was added.
- Defaults with no precedent, for the owner to confirm: 5 files, 4 MB each,
  12 MB per task; images at most 40 megapixels (width and height read from
  the PNG, GIF, WebP and JPEG headers and from every frame, the largest
  wins, at most 4096 frames, one JPEG frame header; no dependency); text in
  the prompt cut
  at 20,000 characters a file and 40,000 in all; the body minus the files'
  base64 stays under 256 KB.
- Disk room (new config `tasks.uploads`, whole MB from 1 to 1048576):
  `maxStoredMB` 1024 for the whole install, counted from the uploads folder
  at start (regular files and folders only, links never followed, anything
  else named in a warning) and kept on every save and delete; `perTokenMB`
  256 for each named token, a running total of the uploads it sent (`token`
  on the upload) on tasks that are not rejected, built at start. Both count
  disk use: each file rounded up to 4 KiB plus 4 KiB per task folder. A save
  that fails part way removes what it wrote, and the task folder if it made
  it. The owner is held only by the install-wide cap. Over either cap answers 507 before
  anything is written. Rejecting a task deletes `uploads/<task>/`; approved,
  failed and stopped tasks keep their files (there is no task delete).
- Routing in `tasks.ts`: each upload records the task's data level when it
  is saved, and `barredForUploads` adds to the guard's `barred` every model
  without `vision: true` (when the task has images) and every model that may
  not receive an upload's level. Workers, revisers and overseers use it; the
  router and planner keep `barred` and never see uploads. `attachmentsFor`
  checks again right before a call and throws `GuardRefusal` for a level
  mismatch, so a refused review shows as `skipped`. Tasks with uploads are
  not split.
- Models declare `vision: true` under `models` or on a provider (checked as a
  boolean in `config.ts`, listed by `GET /api/models`). `ChatMessage` gained
  optional `images`; `llm.ts` sends `image_url` data URLs, the Anthropic
  adapter base64 `image` blocks (other types refused before sending) and the
  Google adapter `inlineData` parts. `runAgent` takes `images` for the first
  message.
- `GET /api/tasks/:id/uploads/:uploadId` serves a file as an attachment with
  nosniff, a sandboxing CSP and no-store; text always as `text/plain`. Any
  token that may read the task may read its files, as for `GET /api/tasks/:id`.
- CLI: `--file <path>` (repeatable) on `annex start`, `annex code` and
  `annex message`; the timeline shows the file names. Web: an Attach button on
  the request box and download links on the timeline. The phone page was left
  alone.
- Subscription CLI workers are never sent a task with images, even when marked
  `vision: true`, since they take only text.
- Decisions left to the owner, not changed in code: (1) any named token may
  download every upload, as it may read every task today, including the
  owner's `local-only` files; the projects work may scope this. (2) A request
  with files is buffered and decoded whole (about 17 MB at most) with no
  limit on how many run at once, and images are base64-encoded again for each
  model call. (3) Agent compaction folds the first message, with its images
  and attached text, into a text summary, and the token estimate ignores
  images. (4) An unjailed agent (interactive task or unsandboxed subscription
  CLI) of a looser task can read `uploads/` of a stricter one, as it already
  can read `tasks.json`. (5) A named token may add files to the owner's task
  with a message, like any message; an image then moves later revisions to
  vision models and uses the task's 5-file quota.
- Left: PDF (needs a parser dependency), deleting uploads of old approved
  tasks, a vision fallback that describes images for blind models, multipart
  uploads for large files, uploads on chats.

### 2026-12-17 · drew-codes-things · M2 data policies and budgets

- Branch `data-policy-budgets`. New `data-policy.ts` (levels `local-only`,
  `no-training`, `allow`), `budgets.ts` (settings, prices, the usage ledger
  `usage.jsonl`) and `guard.ts`, which every task and chat model call now goes
  through: picks skip models the job may not use, and each call is checked
  before it is sent and recorded after. `tasks.ts`, `chat-service.ts`,
  `router.ts` (an `exclude` list), `registry.ts` (`data` and `price` on each
  model), `config.ts`, `server.ts` (`data` on tasks and chats,
  `GET /api/budgets`, `GET /api/usage`) and `main.ts` are touched; the CLI
  renders the new `budget` event. Docs: API.md, PROVIDERS.md, the example config.
- `llm.ts` carries eea5091 from `eval-suite` byte for byte (its own commit),
  so the two branches merge cleanly, plus reading `usage` from the last chunk
  of a streamed reply.
- Defaults chosen with no precedent, for the owner to confirm or change:
  install-wide `dataPolicy` is `allow` (PROVIDERS.md planned "local only" for
  new projects; that would change routing for every existing install); a
  provider or model with no `data` counts as `allow` (never guessed from its
  address); the owner may loosen a task's level, a named token may only
  tighten it; subscription workers are `allow` and free; `local-only` models
  without a price and models priced 0 are free; no budgets by default (unlimited, as before);
  `warnAt` 0.8 and a stop at 100% (as PROVIDERS.md planned); `onLimit`
  `fallback`; months and days are UTC calendar periods; token limits count
  free models too; calls with unknown cost do not count toward spend limits
  (shown as `unknownCost`); failed calls are not recorded; unreadable ledger
  lines are skipped and reported.
- Open questions: named-provider lists and "ask before using the cloud"
  (planned in PROVIDERS.md) are not built; per-project levels and budgets
  wait for projects on main; the Anthropic and Google adapters do not report
  usage yet, so their cost is unknown; streamed OpenAI-compatible replies
  only carry usage when the server sends it (no `stream_options` is sent);
  the terminal `annex code` and terminal chat pick models without the guard;
  the web app does not show budgets or the `budget` event yet; there is no
  API to change budgets, only `config.yaml`.
- After review (2026-12-17): what one chat learns stays at its level.
  `search_chats` skips stricter chats; `remember` in a stricter chat writes
  `- [level] note` to `memory.md` and only chats at that level or stricter
  get it (untagged notes, as in every existing file, count as `dataPolicy`);
  `forget`, `schedule_job` and `list_jobs` follow the same rule, and a job
  made in a stricter chat keeps and runs at its level (`knowledge.ts`,
  `owner-tools.ts`, `schedules.ts`, `assistant.ts`). A task message is
  charged to the token that sent it. A review or rework stopped by the guard
  is skipped with a new `skipped` event and the latest answer kept, instead
  of failing the task. Evals go through the guard as the owner's, with the
  run id as job. The ledger repairs a torn last line and makes an existing
  file 0600; streamed usage is merged field by field; subscription CLI runs
  are written as free calls; an explicit `price` on a `local-only` model is
  used; `budgets.tokens` names ignore case; a start-up warning names spend
  limits over Anthropic or Google providers; named tokens see only their own
  scope in `budget` events and refusals. Each fix has a test red before and
  green after.
- Still open, low: a named token's message into a chat or task the owner
  loosened goes at that looser level (consistent with "a token cannot change
  the level"; a rule "the stricter of the item's level and the sender's
  ceiling" would close it); the terminal `annex code` and chat pick models
  without the guard; Slack and other connector jobs run as the owner, so
  there is no per-connector budget; every token can read every task, so
  `budget` events on the owner's own tasks show overall figures to named
  tokens; the web app shows neither `budget` nor `skipped` events.

### 2026-12-17 · drew-codes-things · M2 SQLite storage for tasks (branch `sqlite-storage`, not pushed)

- New `storage.ts` (database layer on the built-in `node:sqlite`, so no new
  dependency): mode 0600 file, WAL, 5 s busy timeout, `PRAGMA quick_check` on
  open, numbered forward-only migrations in `schema_migrations` with a
  `before-vN` copy first, one shared connection per file, nested transactions,
  parameterised queries only. A second core on the same `dataDir`, a damaged
  file and a newer schema each stop with a message naming the file and change
  nothing. Needs Node 22.13+ (unflagged there); older 22.x gets a clear error.
- New `task-storage.ts`: `TaskPersistence` with a file backend (exactly the old
  `tasks.json` write) and a SQLite backend (task row plus appended event rows).
  `TaskStore` takes the backend as its last constructor argument and gained
  `close()`; its save now receives the task. Choose with `storage.backend`
  (`files` default, `sqlite`), or `ANNEX_STORAGE` when config is silent.
- Migration: with `sqlite`, `tasks.json` is imported in one transaction
  (existing ids win), then renamed to `tasks.json.pre-sqlite`. A stop before
  the commit rolls back; a stop after it finishes the rename on the next start.
- Tests: `test/task-storage.test.ts` (restart behaviour on both backends,
  realistic data dir, backup, idempotence, both crash points, damaged file and
  database, permissions, WAL, concurrency, locked file, newer schema,
  migration rollback). The whole suite also passes with `ANNEX_STORAGE=sqlite`
  except one test that edits `tasks.json` by hand on purpose
  (`subscription-security.test.ts`, "no creator").
- Review round 1 fixes: events are appended at the stored row count read
  inside the transaction (never by array index, never replacing a row), a
  failed COMMIT rolls back without hiding the real error, and a gap in a
  timeline is refused on load and save. The files backend refuses to start
  while `annex.db` exists; `export-tasks` is the way back. A returning
  `tasks.json` is merged by newer `updatedAt` with every skipped or replaced id
  logged. `tasks.close()` runs on SIGTERM/SIGINT and checkpoints the WAL.
  Storage errors exit with one line. Import errors name the task. A retried
  migration gets a timestamped backup name.
- Known lows left: the database lock is taken after `removeLeftoverContainers`
  (that ordering is on main already); restart repairs of running tasks are only
  saved again when the task next changes; the file open is lstat-checked then
  opened by path and an existing `dataDir` mode is not tightened (the main
  file is refused if it is a link; `-wal` and `-shm` links were harmless in a
  probe); a store of thousands of long tasks takes seconds to open.
- Left: chat sessions (`~/.annex/sessions`, outside `dataDir`), memory,
  schedules, action logs, connectors, subscription usage, eval runs and push
  subscriptions are still files. `annex.db` is single-core by design (exclusive
  lock), so a read-only second tool cannot open it while the core runs.

### 2026-12-16 · drew-codes-things · M2 eval suite

- Branch `eval-suite`: 24 fixed `v1` tasks across answer, code, research and
  ops, deterministic graders, no execution, no tools and no outside research.
  Run through `annex eval <model>... [--skill s]`, `annex eval --all
  [--max n]` or the owner-only `/api/evals` endpoints. Run timelines use
  existing `TaskEvent` records.
- Results and reported usage/time live under `dataDir/evals/<version>`, with
  atomic snapshots. Current completed results fill per-skill scores; config
  per-skill scores, then config overall score, always win, including zero.
  `/api/models` exposes score provenance. Stale runs remain readable and
  never route work. A service restart marks interrupted runs failed.
- Evals share the task queue at low priority, one run at a time; a model runs
  as many eval tasks at once as its queue limit allows. A timeout is an error
  for that task only. If a provider ignores cancellation, its slot stays held
  until settlement and remaining tasks for that model count as errors without
  more calls. Partial observed usage survives stopping. No prices are invented and
  cost does not affect ranking. Damaged run files are skipped with a warning.
- Validation: red missing-module suite before implementation, then 5 red
  review tests (timeout skipping, per-model concurrency, damaged run file,
  symlinked data dir, fenced replies); 18 eval core tests and 4 CLI tests
  pass, `npm run check` (core 585, CLI 401 passing) and `npm run build` pass,
  plus a built-CLI smoke against a local fake provider. Linux only; no real
  cloud/account calls were made.
- After review (2026-12-17): a run must name its models or ask for all
  (`POST /api/evals {}` is 400, bare `annex eval` is a usage error); `all`
  is refused over 10 models unless `max` is raised for that request;
  `dryRun` returns the planned models and request count, which the CLI
  prints and confirms (`--yes` skips the question). `subscription` models
  and models of providers missing from config are never selected. Runs
  record `createdBy`. A failing save marks the run failed with a plain
  reason instead of crashing the core; a symlinked evals folder at startup
  only warns. Provider errors, timeouts and connection failures are counted
  in `errors`; a model with any is stored `errored` and never feeds
  routing. Eval queue waiters do not age (`JobQueue.take` gained an
  `ages: false` option). Config scores always outrank eval scores in slot
  choice; evals only order models at the same config or default score.
  `research-06` now needs derived facts, so echoing the prompt fails (v1
  edited in place because it was never released). Merged `origin/main`
  up to #30; the subscription workers now carry `scoreSources` from config,
  so config scores win ties against eval scores there too.
  Each fix had a test red before and green after; 27 eval core tests and 6
  CLI eval tests pass, `npm run check` (core 728, CLI 405 passing) and
  `npm run build` pass, and the built CLI was run against a local fake
  provider (bare `annex eval` exits 2, `--all` without a terminal exits 1,
  `--all --yes` runs).
- Docs: [EVALS.md](EVALS.md), [API.md](API.md). Left: real-provider and
  Windows/macOS trials, broader benchmark coverage, provider budget/policy
  work from the other M2 branches. Baseline install reported two moderate
  and two critical dependency audit findings, left untouched. ROADMAP can
  mark the eval item built after review; it was not edited here.

### 2026-12-16 · drew-codes-things · Optional ACP stdio bridge

- Added `annex acp [--repo <name>]` using stable ACP v1, mapped to existing
  allowlisted repository chats, replayable SSE, tool results, approvals and stop.
  No runtime dependencies. One additive core change: the chat `approval` event
  now carries `tier` and `everyTime`; existing clients ignore them. See
  [ACP.md](ACP.md).
- Proved official SDK 2.15.0 agent/client communication over child stdio with a
  throwaway script before implementation; the SDK is not a dependency. Tests in
  `packages/cli/test/acp.test.ts` drive a fake ACP client against a fake HTTP
  core that follows the chat service (user echo first, 409 while a turn runs).
  Native ACP full-file diffs are unavailable, so patches use tool text.
- Cancel waits for the core to report the stopped turn (10 second cap) and each
  prompt ignores events before its own user echo, so a late "Stopped." never
  leaks into the next prompt.
- Fix round 1 (2026-12-17): publish-tier questions wait for the owner in the
  Annex app and are never sent to the ACP client; no "always" option where the
  core asks every time; approvals no longer block the event stream (an answer
  in the app closes the client's request with `$/cancel_request`, and 404/409
  on a late answer counts as answered; a 403 leaves it to the owner); SIGTERM,
  SIGHUP and a closed stdout stop the core turn; prompts re-read the chat's
  resume point so a core restart does not hang a session. Also the plain-http
  token warning, fixed status-based error texts, `cancelled` for a cancel after
  the core finished, and `repo.path` when matching by cwd. Left for the PR: the
  startup failure text drops the option error, the chat patch has no size cap
  and a short fence, the 60 second client timeout pre-empts a later app answer,
  and a note on tokens in client settings files.
- T3 Code custom commands, its apps, real Zed UI, real models and cross-platform
  execution remain unverified. Remote access follows the Tailscale decision.
  ROADMAP was left untouched; the M2 ACP item can be marked built after review,
  while client-specific verification stays open. No push or PR was made.

### 2026-12-16 · drew-codes-things · M2 connectors framework and Slack

- Branch `connectors-slack`: new connector interface, registry, owner chat/job
  bridge, Slack Socket Mode over fetch and Node WebSocket, and authenticated
  connector health in `/api/info`. Config holds environment variable names,
  workspace/member IDs and an optional channel, never token values.
- Owner/workspace/channel filtering, immediate envelope acknowledgements,
  once-only approval buttons (the message is edited to show the outcome),
  abort/timeout denial, bounded queues, reconnect backoff, HTTP 429 Retry-After
  handling, and `&`, `<`, `>` escaped in posted text so results cannot ping a
  channel. While Slack is connected, unattended job approvals go to Slack
  instead of Telegram/Discord, which stay the fallback. Normal chats read the shared drop
  folder; `job: ...` starts existing ask-tier jobs and returns results/revisions
  to the source conversation. All job work uses the existing task timeline.
- Setup, scopes, owner permissions and limits: [CONNECTORS.md](CONNECTORS.md).
  No dependencies added. Local HTTP/WebSocket tests cover filtering, ack,
  approval replay/cancellation, reconnect, rate limits and token-safe errors;
  real HTTP checks preserve info authentication, and a real TaskStore runs with
  injected model answers. A real Slack account has not been used.
- Review round 1: a Slack socket that goes silent for three minutes is marked
  not reachable, closed and reconnected, so approvals fall back to
  Telegram/Discord instead of waiting on a dead link. Token values must carry
  the `xapp-`/`xoxb-` prefix, a missing variable is reported apart from a
  connection failure, long text splits on code point boundaries, and an empty
  `connectors:` key is accepted. Remaining review lows are listed in the PR.
- Telegram and Discord are unchanged and could move onto the framework later.
  Existing schedules keep their existing links. In-memory reply destinations,
  deduplication and pending approvals do not survive restart; failed result
  delivery has no durable retry. Configure a private owner channel or DMs:
  other channel members can read posted results and approval questions.
- Arty connector intentionally not built: Drew keeps that project out of Annex;
  its server can already be added as an OpenAI-compatible provider. The Annex
  Network connector waits for Global, which is not built. ROADMAP is unchanged;
  its M2 line "Connectors framework, with Slack, Arty and the Annex Network
  first" could say: Slack built (not yet tried on a real workspace), Arty
  dropped, Network waiting on Global.

### 2026-12-16 · drew-codes-things · Google adapter (M2, API-key providers, second part)

- `kind: google` joins `PROVIDER_KINDS` and `ADAPTER_PACKAGES`, with
  `https://generativelanguage.googleapis.com` as its default `baseUrl`.
  Discovery now offers `GEMINI_API_KEY` as `kind: google` instead of the
  OpenAI-compatible endpoint; configs that name that endpoint keep working.
- `packages/provider-google` is built on Google's official `@google/genai`
  (3.11.0, Apache-2.0, a new dependency of that package only). API keys
  only: no subscription sign-in, no Vertex. The key must come from the core;
  key, address, API version and backend are passed explicitly, so the SDK's
  environment variables cannot change them.
- It follows the Anthropic adapter's final rules: errors carry only the HTTP
  status and a strictly checked status word (fixed words for connection,
  timeout and missing-key failures, no SDK error kept as the cause); one
  abort controller per call remembers whether the caller or the deadline
  stopped it first, the call races it and every request goes through a fetch
  bound to it; onText is not called after a stop; `timeoutMs` is clamped to
  a timer's range; safety, recitation, other stop reasons, empty replies and
  a tool call cut off at `MAX_TOKENS` are errors.
- Worth knowing: the SDK prints a warning from its constructor when both
  `GOOGLE_API_KEY` and `GEMINI_API_KEY` are set, with no switch to turn it
  off, so the adapter silences console output while the client is built (a
  synchronous constructor). `automaticContinuation` is off, so a
  `CONTINUATION` finish is reported as an error. A tool call's Gemini thought
  signature rides on the tool call as `googleThoughtSignature`; the core's
  `ToolCall` type does not declare it, so it survives the agent loop but not
  anything that rebuilds tool calls. With a custom fetch, Node's own fetch
  timeouts (300 s for headers and between body chunks) still apply.
- Root `build` and `check` scripts and the Dockerfile's package.json COPY
  lines include the package. Like the Anthropic adapter, it is not copied
  into the Docker image or by `annex install --system` yet.
- Tests run the real SDK against a local fake HTTP server; no cloud account
  was used, so a live Gemini call, Windows and macOS are unverified. ROADMAP
  could mark the Google part of M2 done once this is merged.

### 2026-12-16 · drew-codes-things · Subscription workers (M2, local branch, no real run)

- New `subscription-config.ts`, `subscriptions.ts`, `subscription-switch.ts`;
  wiring in `config.ts`, `registry.ts`, `tasks.ts`, `main.ts`, and an
  optional `-i` in `containers.ts` `runArgs`. Owner's own Claude Code and
  Codex CLI as coding workers `subscription/claude-code` and
  `subscription/codex-cli`, off unless `subscriptions.<cli>.enabled`. Design
  and limits: [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md).
- Runs per hour and per day persist in `dataDir/subscription-usage.json`;
  over the limit or switched off, the route is refused with a `subscription`
  timeline event and the task falls back to the next worker unless the task
  named the model. `GET /api/models` shows `routeLabel` and `usage`.
- Task text goes to the CLI on stdin by default; a bare `{task}` argument must
  follow `--`. Commands must be a name on PATH or an absolute path.
- Tested only with fake CLIs (node scripts). No real Claude Code or Codex run;
  flags come from `--help` of codex-cli 0.174.0 and Claude Code 2.1.348.
- Know this: the host jail and task containers have no network and no CLI
  login, so a real run only works with `allowUnsandboxed: true` on a host with
  no jail. Making a safe sandbox for a signed-in CLI is open. Only `commands`
  tier tasks may use these workers. ROADMAP M2 may want a line saying so.
- Security fixes after review (2026-12-17): tasks record `createdBy`; only
  the owner token's tasks and notes reach a subscription worker (403 on
  `POST /api/tasks` for a named token naming one; slot pins, scores,
  fallbacks and revisions give named tokens API workers). Tasks saved before
  this have no `createdBy` and count as not the owner's.
- `jail.ts` now hides `~/.claude`, `~/.claude.json`, `~/.codex`,
  `~/.config/claude`, `$CODEX_HOME` and `$CLAUDE_CONFIG_DIR` from jailed
  commands. `delegates.ts` `delegateEnv` now passes `CODEX_HOME`,
  `CLAUDE_CONFIG_DIR`, the proxy variables, `NODE_EXTRA_CA_CERTS` and
  `SSL_CERT_FILE` (this reaches the existing delegates too).
- Claude Code runs with `--setting-sources user --strict-mcp-config` (config
  refused without them). Codex is refused before the run is counted when the
  worktree has a `.codex` entry. Not verified against real CLIs: whether
  Claude Code still loads project skills, agents or commands with those flags,
  and where Codex reads project `.rules` files.
- A route with no jail and `allowUnsandboxed: false` is listed offline. A
  damaged or future-dated `subscription-usage.json` no longer stops the core:
  both routes go offline with the file named, at start-up and in
  `annex doctor`. Still open: a route on a host with a jail (or in a
  container) is listed online and each run fails after it is counted.

### 2026-12-16 · drew-codes-things · M2 phone app: installable web app and Web Push

- New phone views in the web app at `/#phone` (`apps/web/src/Phone.tsx`,
  `phone-lib.ts`, `pwa.ts`, `phone.css`): an approvals inbox across all
  running and queued tasks (approve once or deny, with a note), Ask, and
  Follow (task list and one task's timeline, reusing `TaskView` and `Login`
  from `App.tsx`, now exported). Chat links to it as Phone.
- Installable: `GET /manifest.webmanifest` from the core (name from
  `brand.name`, no token because browsers fetch it without credentials),
  icons `icon-192.png` and `icon-512.png` made from `icon.svg`, and a service
  worker (`apps/web/public/sw.js`; a small Vite plugin writes the built shell
  list and a versioned cache name into `dist/sw.js`). It caches only the
  shell, never API responses.
- Web Push in new `packages/core/src/push-crypto.ts` (RFC 8291 aes128gcm,
  RFC 8292 VAPID ES256, `node:crypto` only, no new runtime dependency) and
  `push.ts` (keys and subscriptions in `<dataDir>/push/`, mode 0600; endpoint
  checks against non-public addresses at subscribe and at every send, pinned
  connection, 5 s deadline, 4 KB answer limit, 404/410 removal). Owner-only
  routes `GET /api/push/public-key`, `POST /api/push/subscribe` and
  `/unsubscribe`. A push goes out on `approval`, `done` and `failed` task
  events, with only a title and the task id.
- `POST /api/tasks/:id/approvals/:aid` takes an optional `note`, kept on the
  `approval_answer` event (`tasks.ts` passes it through). The job still only
  hears yes or no.
- `apps/web` now runs vitest in `npm run check` (vitest added to its
  devDependencies; it was already in the lockfile through core).
- Docs: [PHONE.md](PHONE.md), API.md (push routes, manifest, note).
- Not done or not verified: installing on a real phone, and delivery through
  real Apple, Google or Mozilla push services (tests use a local fake). The
  VAPID subject is `https://<first allowedHosts entry>`; Apple may refuse
  `https://localhost`, so set `server.allowedHosts` for push to iPhones.
  ROADMAP's M2 line for the phone app could be ticked once tested on devices.

### 2026-12-16 · drew-codes-things · Anthropic adapter (M2, API-key providers, first part)

- Providers get an optional `kind`: `openai` (the default, the existing
  client) or `anthropic`. `llm.ts` hands `chat`, `chatTurn` and `listModels`
  for an adapter kind to `adapters.ts`, which loads the adapter package on
  first use; nothing else in the core changed, and the core still has no
  provider SDK. Core reads the key as before and passes it to the adapter; a
  named key that is missing stops the call before the adapter runs.
- New package `packages/provider-anthropic` on `@anthropic-ai/sdk` 1.22:
  system text sent apart, tool calls and results translated both ways
  (results of one turn go back in one user message), streaming through the
  SDK's message stream, request-level prompt caching, `refusal` reported as
  an error, HTTP errors as `provider/model: HTTP <status>` without the key,
  paged model lists. No `temperature` (the SDK's request has none).
- After an independent review: errors are rebuilt as plain text with every
  known key replaced by `[redacted]` and no SDK error kept as the cause; the
  configured key is pinned per request over `ANTHROPIC_CUSTOM_HEADERS`; a
  tool call cut off at `max_tokens` is an error, not a call; `timeoutMs` is a
  deadline for the whole call (retry waits, stalled streams, model pages).
- After the recheck: error text also drops anything credential-shaped (so
  tokens the SDK found by itself and keys echoed back in part are hidden),
  SDK logging is switched off, and each call races one abort controller that
  remembers whether the caller or the deadline stopped it first, so a slow
  sign-in exchange is bounded and a caller's stop is never called a timeout.
- After the third review: errors carry only the status and Anthropic's error
  type, never the server's message text (a key sent back in short pieces got
  past any redaction); every request, sign-in exchanges included, goes
  through a fetch bound to the call, so a stopped call is cancelled; onText
  is not called after a stop; a timeoutMs beyond a timer's range is clamped.
  The cost: the server's explanation (for example which parameter was wrong)
  is no longer shown; the status and error type are.
- Discovery offers `ANTHROPIC_API_KEY` as `kind: anthropic` instead of
  Anthropic's OpenAI-compatible endpoint. Configs that name that endpoint
  with the default kind keep working as before.
- Tested with a local fake of the Messages and Models endpoints, through the
  real SDK, and end to end through the built core. Not tried against the real
  Anthropic API.
- Left: copy adapters in `annex install --system` and the Docker image (they
  say the adapter is not installed); pass thinking blocks back between tool
  turns; the Google adapter; data policies, budgets and overflow.
- For Jacob: ROADMAP.md still lists "a browser the agent drives" under "Still
  to build", but #13 built it. Not edited, since ROADMAP is yours.

### 2026-12-12 · drew-codes-things · `annex install --system` for Windows (built, tried on a Windows 10 VM 2026-12-13)

- New `packages/cli/src/system-service-windows.ts`: builds a PowerShell script
  the way Linux builds its shell script, so `--print` shows it. The dispatch in
  `system-service.ts` gained two lines (win32 goes to the new module). The CLI
  also looks for the owner token copy in
  `%ProgramData%\Annex\owner\%USERNAME%\owner-token` (`token.ts`), a folder
  install makes with an admin-only access list.
- 2026-12-13, after a security review: rebuilt around folders made in one
  step with owner Administrators and a protected access list, owner and link
  checks on everything the elevated script touches (even with `--force`), no
  DELETE for `annex` or the owner on the top folders, config and env
  read-only for the service, a config path walked for links, the token read
  through one handle and checked to be the service's, purge with
  `cmd /c rd` after a link check, a restart loop in `run.ps1`, process
  clean-up by full path, `-TaskPath '\'`, the password reset right before
  the task is registered, refusal when `annex` is an administrator, and a
  non-zero exit when no token appears. Core `pushEnv` now appends its
  `GIT_CONFIG_*` entry after inherited ones, so the service's
  `safe.directory` survives a push. Design: [SERVICE.md](SERVICE.md#windows).
- 2026-12-13, after the recheck: the config and the repository path are
  refused when a part is owned by anyone but the owner, Administrators,
  SYSTEM or TrustedInstaller, or anyone else can delete, rename, re-ACL or take over a part of it (or
  delete inside its parent), the config also when anyone else can write it,
  and the config is resolved again right before it is copied. Processes are
  stopped by the `annex` account's SID or by program path, never by command
  line. The owner SID comes from the running process and `USERNAME` must
  match it. `run.ps1` survives errors starting node and keeps
  `annex-error.log.1`. An admin-owned `.annex-keep` in `data`, `logs` and
  `annex-work` stops them being emptied into mount points. `--purge` removes
  the data folder before the account, so it can be run again. The lint now
  also catches `else if`, the ternary, `-And` after a command and calls to
  functions the script does not define; `pushEnv` and `hardenedGitEnv` ignore
  a `GIT_CONFIG_COUNT` that is not a non-negative integer.
- Only unit tests have run, plus a cross-platform lint in
  `packages/cli/test/powershell-lint.ts` (`$Name:` scope traps, brackets,
  here-strings, variables read but never set, function calls with
  parentheses, operators after commands, syntax newer than 5.1). The real
  PowerShell parse test runs only on Windows (skipped elsewhere). Until the
  VM test below, the script had never been run by PowerShell.
- Known risks for the VM test, in the order they are likely to bite:
  1. `New-LocalUser` may leave `annex` without the `Log on as a batch job`
     right, so the task fails with 0x8007052E or "logon failure". (Seen on
     the VM on 2026-12-13: task result 0x41303, Security event 4625 with
     0xC000015B. Install now grants the right; purge revokes it.)
  2. Files made by the elevated script are given owner Administrators
     explicitly; folders get it at creation. If any check still reports an
     owner such as your own account SID, the default-owner policy differs
     from what the script expects.
  3. The `-Command` loader (`Invoke-Expression` of the unpacked script,
     passed as one argument since the third review, which more than halved
     its length): check that a `Fail` inside it ends `powershell.exe` with
     exit status 1.
  4. `rd /s /q` on read-only files (git objects in `data`) during `--purge`.
  5. `Get-LocalGroupMember` fails on some machines with orphaned SIDs in
     Administrators; the script then stops with that message.
- Not fixed, listed as limits in SERVICE.md: password logon instead of S4U, OneDrive configs refused, `annex` can still set its
  own user environment (only the named variables are dropped), a token copy
  of a previous owner stays until that owner uninstalls, `--purge` refuses
  while sandboxes hold junctions.
- VM test run 2026-12-13 on VM 107 (Windows 10 Pro, PowerShell 5.1.19041,
  Node 26.13.0, Git 2.56.1; repo in the test user's profile, `npm ci` and
  `npm run build`): the Windows test file passed there (69 tests, the real
  PowerShell parse included). Two faults found and fixed with tests: the
  task could not log on without `Log on as a batch job` (install now grants
  it), and `--purge` failed on the still-loaded profile of `annex` (it now
  waits 30 seconds, then disables `annex` and asks for a restart and a second
  `--purge`, which works). Steps 1 to 10, 9a, 9b and 9c passed as written
  (step 7's successful purge and step 10's purge each needed the restart).
  Step 4's second user cannot start a console program with
  `Start-Process -Credential` from an SSH session (0xC0000142), so its
  commands ran as a scheduled task with a temporary batch right; it gets a
  clear 401 "missing token" message. Step 11 ran only in part: as `annex`,
  git refuses a repository in `annex-work` without the setting and accepts
  it with `run.ps1`'s `safe.directory` entry plus a later pushEnv-style
  entry; a real GitHub push was not tried (no credentials on the VM).
  Re-run after the fourth review (purge disables and revokes first, Add-Type
  compiles in an admin-only folder): steps 1, 2, 7 and 10 passed again; after
  the first purge run `annex` was disabled and out of `SeBatchLogonRight`,
  and no compile folder was left.
- VM test (Windows 10, elevated 64-bit Windows PowerShell, repo built with
  `npm run build`, second standard user account present):
  1. `annex install --system --print > i.ps1`, read it, then
     `powershell -ExecutionPolicy Bypass -File i.ps1` once, and
     `annex install --system` once (the packed path).
  2. `Get-LocalUser annex`; `Get-LocalGroupMember -SID S-1-5-32-544` (no
     annex); `Get-ScheduledTask -TaskPath '\' -TaskName Annex |
     Get-ScheduledTaskInfo` (running); `Test-NetConnection 127.0.0.1 -Port
     4400`.
  3. `icacls "$env:ProgramData\Annex"`, `...\Annex\data`, `...\Annex\logs`,
     `...\Annex\owner\<you>` and `"$env:ProgramData\annex-work"`: owner
     (`(Get-Acl <path>).Owner`) is BUILTIN\Administrators, no inherited
     entries, and the rights match the table in SERVICE.md (no `D` or `F`
     for annex or you on the folder itself).
  4. `annex list` as you (finds the token), then as the second user (no
     error, just no token).
  5. As the second user: `mkdir C:\ProgramData\Annex` before a fresh install,
     then install: it must refuse with "its owner is". Remove it as admin.
     Then the same for `annex-work`, and with `--force`: still refused.
  6. With the service installed, from a task running as annex (for example a
     test job): try to rename `C:\ProgramData\annex-work` and
     `C:\ProgramData\Annex\data`, write `C:\ProgramData\Annex\config.yaml`
     and `env`, and read `C:\Users\<you>\Documents`: all must be denied.
  7. As annex, make a junction in `C:\ProgramData\Annex\data` (`mklink /J`),
     then `annex uninstall --system --purge`: it must refuse and name the
     junction. Remove it, purge again: it must succeed.
  8. Config: put a junction in the `--config` path, then a config in
     `annex-work`: both refused. A plain config in your profile: copied.
     Then a config in a new `C:\annexconf` folder made as you (it inherits
     Authenticated Users Modify from `C:\`): refused, naming that SID. Then
     `icacls <config> /grant Users:W` on a config in your profile: refused.
     Then a repository clone in `C:\annexrepo`, built, install run from
     there: refused before any change ("the source").
  9. Kill `node.exe` in Task Manager: `logs\run.log` gets a line and node is
     back within about 10 seconds; `logs\annex-error.log.1` holds the error
     output of the run before. Rename `C:\Program Files\Annex\node.exe` as
     admin and kill node: `run.log` gets "could not run node" lines with a
     growing delay and the task stays Running; rename it back and it
     recovers. Reboot: the task starts by itself.
  9a. Open `C:\Program Files\Annex\run.ps1` in Notepad as you, and from a
     task as annex start `git --version` in a loop (or `ping -t 127.0.0.1`).
     Run install again: Notepad stays open, the annex ping or git is ended.
  9b. `icacls` on `data\.annex-keep`, `logs\.annex-keep` and
     `annex-work\.annex-keep`: owner Administrators, no inherited entries,
     annex (and you, in annex-work) RX only. As annex, `del` it: denied.
  9c. Run install from an elevated prompt where `$env:USERNAME` is set to
     another existing user: refused ("USERNAME says").
  10. Run install a second time (upgrade path; no "still running" error, the
      program folder is replaced), then `annex uninstall --system`, then
      `annex uninstall --system --purge`; check nothing of `annex` is left
      except `%ProgramData%\annex-work`. Install again: it must ask you to
      move `annex-work` away (new account SID). For a re-run of purge: after an
      install, remove `%ProgramData%\Annex` by hand as admin, then
      `--purge`: the `annex` account (description `Annex service`) is
      removed without the marker. The same rule (description `Annex service`
      plus the account's read grant on the folder) lets a purge that stopped
      part way through the data folder finish on a re-run.
  11. A GitHub push from a task in `annex-work` (checks `safe.directory`
      survives `pushEnv`).

### 2026-12-12 · drew-codes-things · Docker setup for the core

On `docker-setup`, from origin/main 8dc8dd1. New: `Dockerfile` (three stages on
`node:22-bookworm-slim`, runs as uid 10001), `compose.yaml`, `.dockerignore`,
`docker/image-config.yaml` (the image's config: host 0.0.0.0, token auth, data in
`/var/lib/annex/data`), `scripts/check-docker.sh` and a `docker` job in CI.
Docs: SERVICE.md "Docker", ROADMAP M1.

- The jail needs bubblewrap, which does not work in a container with the
  default seccomp profile and no capabilities. The image has no `bwrap`, and
  the core refuses unattended commands (`NO_JAIL`) rather than run them. Not
  weakened; documented.
- The image has no `git`, so the coding agent (`tasks.workspace`) needs it
  added. The core's own start, health, auth and data paths work without it.

### 2026-12-12 · drew-codes-things · M1 recheck fixes

On `m1-complete-cteno`, after merging `security-followups` (318dab2): its two
`execGit` fixes (settle only once git has exited, SIGKILL two seconds after a
stop, timeout or error) now live in `captureGit`, which `execGit`,
`captureHardenedGit` and `runHardenedGit` all use. Then one commit per finding
of the recheck, each with a test that failed before:

- Host git in `run_command` refuses any repository inside the folder other
  than its own `.git` (`refuseRepositoriesInside`, the check `diffSandbox` and
  `peekDiff` use), runs with `NO_SUBMODULE_RECURSION`, and container runs are
  watched with `watchGitFilesDuring` like jailed ones. The settings alone do
  not stop it: `.gitmodules` `ignore = none` beats `diff.ignoreSubmodules`.
- `run_command` refuses git options before the subcommand except
  `--no-pager` and `--version`.
- `peekDiff` passes `NO_DIFF_PROGRAMS`.
- The `sandbox` event records `gitDir`, so `sandboxOf` keeps the pin. Older
  events have none and run unpinned as before.
- `github-routing.test.ts` clears `GIT_SSH_COMMAND` and `GIT_SSH`.
- `programName` (basename, lowercase, no `.exe`/`.cmd`/`.bat`) is used for
  hardening, publish classification and the approval key.

### 2026-12-12 · drew-codes-things · M1 merged with security-followups

`m1-complete-cteno` now contains `security-followups` (489a9a1) in one merge
commit. One `git-hardening.ts` (the security branch's) and one `sandbox.ts`
`git()`; `ApproveFn` carries both `tier` and `pin`. Every git call M1 makes on
the host goes through `runHardenedGit` (or `captureHardenedGit`, which also
returns stderr and the exit error): `peekDiff`, `remoteOf`, `pushBranch` and the
host git of `run_command`. Each has a test that failed before. Git calls that
cannot go through it: none on the host; git in a container is refused, and in
bubblewrap or sandbox-exec it is the job's own git inside the jail.

### 2026-12-12 · drew-codes-things · M1 review fixes

On `m1-complete-cteno`, one commit per finding of a review of 629e0b6, each
with a test that failed before it.

- A container job could rewrite `.git` (gitdir, `core.fsmonitor`, hooks) and
  run code on the host the next time the service ran git there. `.git` is now
  mounted read-only at `/work/.git`, and the git calls M1 adds run with
  `-c core.hooksPath=/dev/null -c core.fsmonitor=false` through one helper,
  `git-hardening.ts` (`hardenedGit`). In your `sandbox.ts` only `git()` uses
  it, and the diff gained `--no-ext-diff`; the `security-followups` branch
  hardens the rest.
- `annex reviews` shows the comments first and sends nothing until the owner
  says yes; only comments from OWNER or COLLABORATOR are offered, and the yes
  is bound to a hash of each comment as shown (an edit since means 409).
- The GitHub token goes only to github.com or the `apiUrl` host; any other
  push remote is refused with a message.
- `annex setup --tunnel` asks for (or takes) the host name and adds it to
  `server.allowedHosts` through `POST /api/server/allowed-hosts` (owner,
  direct loopback, no forwarding headers; exclusive temp file, a symlinked
  config.yaml is refused), showing the change; `--quick` is gone.
- Commands nobody watches (coding jobs and chats) run in the container when
  one is configured, else in your sandbox, else are refused. This reverses
  "the sandbox before a container" in `runnerFor` (tools.ts) and its test;
  git still runs in the sandbox, since it cannot run in the container.
- The command classifier looks through `env`, `xargs`, `sudo`, `nice`,
  `timeout`, `nohup`, `command`, `exec` and `sh -c`/`bash -c`, and past a
  program's own options (`npm -w pkg publish`, `cargo +nightly publish`,
  `git -C . push`); runner targets named publish, deploy, release, upload or
  push ask every time; "always" for a wrapper or a package or git tool is
  stored for the whole command, never the program.
- Only the owner token opens pull requests, pushes, sends review comments and
  answers publish questions.
- Smaller ones: phone questions stop once answered elsewhere and say
  "Already answered."; the log names the paired person who answered; queue
  aging (`tasks.queue.agingMinutes`, default 30) and an estimate from elapsed
  time without approval waits; `annex diff` uses a copy of the index;
  this core's leftover containers (label `annex.instance`, id in
  `instance-id` in the data directory) are removed at start-up when
  containers are on; clearer
  `annex code` message without a terminal; `annex apply --mode patch` is byte
  exact.

Decisions for Jacob (each is easy to change):

- Every paired Telegram chat can approve a job's command outside the
  allowed list, not only one (publish questions go to the owner's chat only,
  see below).
- Without a terminal, commands outside the allowed list are refused at once,
  but network or publish commands wait up to 10 minutes for an answer on the
  web page or by phone.
- In an unattended chat at the "full" tier, publish commands are approved
  without asking.
- The queue ages waiting jobs up a priority after `agingMinutes` instead of
  keeping strict priority; set it to 0 for strict priority.
- For container jobs, git still runs on the host (with the hardened flags and
  a read-only `.git` in the container), not in the container.
- Owner-only routes: opening a pull request, pushing, sending review comments
  and answering publish questions refuse named tokens. This is a tightening;
  relax it in `server.ts` (`heldByOwner`) if named tokens should keep them.
- Phones follow the same rule: a publish question goes only to the owner's
  Telegram chat, taken to be the earliest paired chat still paired (Discord
  already counts only the owner's account). Relax it in `tasks.ts`
  (`askRemote`, the `ownerOnly` argument), or pick the owner another way.

### 2026-12-12 · drew-codes-things · Security follow-ups to the review of #13

Fixes for what a review of `cteno-parity` (962de6b) found, one commit each,
each with a test that failed before it and passes after.

- **.git escape (high).** A sandboxed command in a folder without `.git` could
  `git init`, plant `.git/hooks/post-checkout` and commit; the next chat's
  `git worktree add` ran the hook outside the sandbox. bubblewrap now binds an
  empty read-only `.git` when the folder has none (removed again when the last
  command using it ends), and every git command Annex runs itself
  (`sandbox.ts`) turns off hooks and fsmonitor and blanks the programs the
  repository's own settings name (filter, diff and merge drivers, pager,
  editor, askpass, ssh command, credential helpers, gpg). Diffs skip external
  diff and textconv. Tests: `jail.test.ts` (missing `.git`, the planted-hook
  scenario), `harness.test.ts` (planted hooks and drivers never run).
- **.git escape, second round.** A recheck planted a repository in a
  subfolder, a bare one in the folder itself, or one behind a `.git` file, with
  a filter included only on `annex/**` branches, so it was not blanked when the
  settings were read on the default branch. Now, in
  `packages/core/src/git-hardening.ts` (the same file and `hardenedGit` export
  as on `m1-complete-cteno`, so the two merge into one helper):
  - every sandboxed run snapshots git files under its folder before and after:
    any `.git` at any depth, node_modules included, any folder with a HEAD
    file and objects or a commondir, every file in those git folders except
    objects, logs, lfs and the index (so modules, worktrees and info are
    covered), included config files, `.gitattributes` and `.gitmodules`. 64
    levels and 500,000 entries at most; past that the run does not start, or,
    if the run made it so, the folder is distrusted. A change marks the folder
    untrusted: Annex refuses its own git there, saying why, until the owner
    removes it from `~/.annex/untrusted-git.json`. Annex also refuses git in a
    folder while a sandboxed command runs in it.
  - a folder that looks like a git folder (HEAD plus objects or commondir)
    but is not named `.git`, the working copy itself included, is walked as
    an ordinary folder too, so a repository hidden under its objects or logs
    is still found; only inside a `.git` folder are objects, logs, lfs and
    the index skipped. A folder named `.git` in any case (`.GIT` too) counts.
  - Annex's own git and sandboxed runs exclude each other per folder: while
    Annex runs git in a folder (from reading its settings to the last git
    command of a diff or commit), a sandboxed run there, above it or below it
    is refused, and the reverse.
  - every git folder found under the sandbox's folder is read-only inside it
    (bubblewrap) or denied writes (macOS), not only the top `.git`, so a job
    rooted above a repository cannot change its submodules or worktrees.
  - before it adds, diffs or commits in a working copy, Annex looks for any
    `.git` or git folder below the top one, node_modules included, and for
    submodule entries the job's starting commit did not have or that point at
    another commit, and refuses with
    `UntrustedGitError` if it finds one: Annex never makes such repositories
    itself, and `git add -A` would run git inside them. Diffs name the
    commit they compare with by its id, so a tracked file called HEAD is no
    problem.
  - Known and accepted: inside bubblewrap a job can rename the parent of a
    read-only git folder (for example `projA` when the sandbox's folder is
    the one above it) and put a copy in its place. The copy's program
    settings are blanked as for any repository, and changed git files are
    noticed; what remains is that Annex could read altered history from the
    copy. That is integrity only, not a way to run programs, so no fix.
  - `createSandbox` adds the worktree with `--no-checkout`, then reads the
    settings from inside it, on the job branch, and only then checks out. Every
    program the repository's settings name, includes and `includeIf` too, is
    blanked, `core.attributesFile` points at /dev/null, and
    `GIT_CONFIG_NOSYSTEM` and `GIT_ATTR_NOSYSTEM` are set.
  - one runner, `runHardenedGit`, for all of Annex's own git. It pins
    `GIT_DIR` and `GIT_WORK_TREE` to the working copy's git folder recorded
    when it was made (a rewritten `.git` file is never followed), adds its
    settings after any `GIT_CONFIG_COUNT` the caller set, turns proxies off and
    TLS checks on, allows only https and ssh remotes (never ext:: or file),
    blanks `core.gitProxy` and `gpg.ssh.defaultKeyCommand`, and refuses push,
    fetch and other network commands when the repository's own settings set
    `url.*.insteadOf`, `remote.*.receivepack`/`uploadpack`/`vcs`/`proxy`, a
    CA file, `http.cookieFile` or `http.curloptResolve`;
    `core.alternateRefsCommand` is blanked. peek-diff.ts, github.ts and the host git in
    tools.ts on `m1-complete-cteno` should call it once both branches merge.
  - `resolveInside` refuses a path whose real path is `.git` or inside it
    (a link to `.git`, or a link to a `.git` not made yet), and `.GIT` where
    names ignore case (macOS, Windows). `git grep -O` and
    `--open-files-in-pager` are refused, also after git's own options
    (`git -c x=y grep -O`, `git --no-pager grep -O`).
- **Browser secret fields.** A password shown as text, a PIN, a one-time code
  or a short numeric field is never read back and cannot be typed into: a field
  is secret if it ever was `type=password` (each page notes fields that change
  away from it), if its name, id, autocomplete, label or placeholder speaks of
  one, or if it is `inputmode=numeric` with `maxlength` 8 or less
  (`looksSecret` in `browser.ts`). Real-Chrome tests run where Chrome is found.
- **schedule_job.** Every job made from chat needs the owner's yes, whatever
  its access, sites, web search or webhook; never remembered.
- **Store checks and DevTools.** Store checks lose the macOS localhost
  exception (the `localhost` option of `jail()` is gone). The browser uses
  `--remote-debugging-pipe`, so Chrome has no DevTools port.
- **Secret list.** The sandbox also hides `~/.git-credentials`, `~/.docker`,
  `~/.kube`, `~/.npmrc`, `~/.pypirc`, `~/.azure`, `~/.config/gcloud`,
  `~/.password-store`, shell histories, Chrome, Chromium and Firefox profiles,
  `~/.config/annex` and the server's config file. Hiding all of home was not
  chosen: tools installed there (nvm, pyenv, cargo) would stop working.
- **DNS rebinding.** When a job's web settings approve a fetch, `web_fetch`
  connects to the addresses that were checked, keeping the site's name for
  Host and TLS.

For the owner:
- On macOS, nine store checks start a local server and connect to it
  (check-url-status, check-https-redirect, extract-meta-tags,
  fetch-page-title, find-broken-links, json-api-quick-check, port-open-check,
  robots-sitemap-check, service-up-check). Without the localhost exception
  they fail there. Either rewrite them without a local server, or find a way to
  allow only ports the check itself opened.
- Checked on a macOS 15.8.3 VM on 12 Dec: 95 store checks pass and only the
  nine above fail. A copied `launchctl` is killed before it can submit a job,
  and `launchctl` itself, a hard link to it, `open` and `osascript` are all
  refused, so `(deny job-creation)` was not needed. The same run found that the
  git walk missed names the Mac folds (`.GitAttributes`, a long s, an fi
  ligature); those are now folded the way the file system does (red on the
  Mac before, green after).

### 2026-12-12 · drew-codes-things · annex install --system on macOS

- `annex install --system` and `annex uninstall --system [--purge]` now work on
  macOS, replacing the by-hand `scripts/move-core-to-agent.sh` (left in place,
  with its CI workflow, as Jacob's). New module `packages/cli/src/system-service-macos.ts`;
  `system-service.ts` only dispatches to it. It makes a hidden `_annex` account
  with `dscl` (the highest id from 499 down that no directory uses), copies the
  built program to `/opt/annex`, keeps data in `/var/lib/annex` (0700, `_annex`
  only), writes `/Library/LaunchDaemons/ai.annex.core.plist` (`UserName`,
  `GroupName`, `KeepAlive`, `Umask` 7, logs in `/var/log/annex`), makes
  `/Users/Shared/annex/work` with inherited access list entries, marks its work
  with `/etc/annex/.annex-install` so `--purge` removes only what install made,
  and copies the owner token to `~/.config/annex/owner-token`. `--print` shows
  the script and changes nothing. The per-user `annex install` now also refuses
  while the system LaunchDaemon exists.
- Tried on a macOS 15.8.3 test VM: print changed nothing; install ran the core as
  `_annex` (`launchctl print` shows `username = _annex`, `umask = 7`),
  `/api/health` answered, `annex list` worked with the token copy, and `_annex`
  got "Permission denied" on `/Users/drew`; a second install refreshed it;
  uninstall stopped it and removed the plist, program and token copy.
  **Not done:** `--purge` could not delete the account there. Over ssh macOS
  answers `eDSPermissionError` to `dscl . -delete` (and to `sysadminctl
  -deleteUser`) for any local record, so the account removal is untested. Purge
  now deletes the account first and keeps the data and marker if macOS refuses.
- Differences from Linux that cannot be closed: no `/proc` walk when reading the
  config, no launchd equivalent of the systemd sandbox, and `/etc/annex/env` is
  readable by `_annex` because launchd cannot load it as root first.
- Security review fixes (same day, before any push). The shared folder sat
  straight in `/Users/Shared` (mode 1777), so anyone could plant a link there
  and root's `install -d` and `chmod +a` would follow it (for example into
  `/Library/LaunchDaemons`). It is now `/Users/Shared/annex/work` under a
  root-owned `/Users/Shared/annex`; every part is checked for links and owner,
  made with `mkdir`, changed only with `chown -h` and `chmod -h`, and checked
  again. The access list is split: the folder itself without delete, and an
  `only_inherit` entry with full rights for what is inside. The config is
  staged in `/etc/annex`, moved into `/var/lib/annex` and locked with `uchg`,
  since `_annex` owns that folder and macOS has no `ReadOnlyPaths`; adding a
  host name from the web page now answers 409 with what to do instead of 500
  when the config is read-only (`core/src/config.ts`). The install script runs
  with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, and the git version check runs as
  `_annex` with the daemon's PATH. Also: ids count down from 499 through
  `dscl /Search`, `/var/log/annex` is root-owned with only `annex.log` for
  `_annex`, `/opt` is checked, Node is checked as `_annex` before the old
  daemon stops, the config check compares device and inode, the owner's home
  comes from `dscl /Search` and must exist, the token copy is removed as the
  owner, a lone `_annex` group or `/var/log/annex` counts as an existing
  install, enable comes before bootstrap, and uninstall always tries bootout.
  `core/src/dropbox.ts` now prefers `/Users/Shared/annex/work`, then the old
  `/Users/Shared/agent-work`. The `/bin/sh` tests skip on Windows. After
  `--purge` and a new install, files already in the work folder keep access
  entries for the old account's UUID; SERVICE.md gives the repair commands
  (job booted out, every `_annex` process killed and checked with `pgrep`,
  `find -execdir chmod -h +a` without `-L`) and purge points there.
- Recheck fixes: the test `stat` stand-in is used only where `stat -f` fails,
  so macOS runs the real BSD `stat` (checked here with a BSD-like `stat` and
  `chflags` first on PATH); the config lock is checked with one `stat` of
  device, inode and flags; a kept config must be root-owned with one name;
  the log folder's access list is cleared, `uchg` is cleared before rotation
  and purge, and the new log is made under a fresh name and moved in;
  `dropDir` takes a shared folder only if this user can write to it.
- **Mac VM checks still to run** for these fixes: install twice on the VM,
  then as `_annex` try
  `mv /Users/Shared/annex/work /Users/Shared/annex/x` and
  `mv /var/lib/annex/config.yaml /var/lib/annex/c2` (both must fail), check
  `ls -le` on the work folder, `ls -lO` on the config, and who owns
  `/var/log/annex/annex.log` while the daemon runs. Also: as a normal user,
  `ln /etc/hosts /Users/Shared/annex/work/x` (expected to work), then show
  that the repair steps in SERVICE.md skip `x` (`-user` and `-links 1`);
  `ln` of a file with `uchg` set fails with "Operation not permitted"
  (EPERM), and so does `mv` of it; install stops leftover `_annex` processes
  (start `sudo -u _annex sleep 600 &` first and check it is gone).
- Second recheck: the repair runs as each file's owner with `-user` and
  `-links 1` (root only for files whose old owner id is gone, with the same
  guards), after removing `_annex` crontab and user launchd jobs and killing
  its processes. Install now kills every `_annex` process after bootout and
  before it touches the config, log or shared folder, which closes the window
  between a check and a lock; locking in `/etc/annex` first would not work,
  since a `uchg` file cannot be moved or linked. Rotation and purge also clear
  `uappnd`. The test that linked a locked file now links a separate file, and
  the Linux flag stand-in refuses a link on a locked file the way macOS does.
- Third recheck: `--purge` removes the `_annex` crontab and kills every
  `_annex` process before it deletes the account; install removes the crontab
  before its kill and now rotates the log after it; the repair finds the old
  id first (`sudo find -nouser`, no `head`) and kills that id too.
- Fourth recheck: the crontab is removed with `crontab -u _annex -r`, and
  only "no crontab for _annex" counts as nothing to remove; any other answer
  stops the script. A plain uninstall also removes the crontab and kills
  every `_annex` process after bootout.
- **Run on the macOS 15 VM (2026-12-13)**, over ssh: install (it killed a
  leftover `_annex` `sleep`), health 200, the token copy and `annex list`
  worked, a second install refreshed, and launchd restarted the core after
  `kill -9`. As `_annex` with group `_annex`, `mv` of the work folder failed
  (Permission denied) and `mv` of the config failed (Operation not
  permitted); the service could add to, create and delete files in the work
  folder, and its new files carried both inherited entries. `ls -lO` showed
  `uchg`, `stat -f %f` printed `2`, and `ln` and `mv` of a `uchg` file gave
  EPERM. `/var/log/annex` is `root:wheel 0755` with `annex.log` owned by
  `_annex`. A hard link to `/etc/hosts` made by the owner in the work folder
  was skipped by the `-user`/`-links 1` repair. Adding a host from the API
  answered 409 with the read-only message. Apple git 2.39.5 gave the
  safe.directory warning. A plain uninstall killed a running `_annex`
  process. `--purge` stopped at the account delete with eDSPermissionError
  and kept the data folders, as its message says; deleting the account needs
  Terminal on the Mac. Not checked: removing an existing `_annex` crontab,
  since writing one over ssh is blocked by macOS privacy controls, and the
  SERVICE.md repair after a purge, which needs that purge to finish.

### 2026-12-12 · drew-codes-things · Windows test timeouts

- Three tests that start a git worktree and merge it (the code task revise, the
  remote-code apply, the chat todo list) took longer than vitest's 5 s default
  on the windows-latest runner and timed out. Nothing hung: sibling tests in the
  same files pass at 0.4 to 2.7 s there. Each of the three now has a 30 s limit.

### 2026-12-11 · drew-codes-things · Combined fixes: own system account, Windows delegates, owner is not loopback, Discord chat, hub sync, desktop and macOS CI, credits

One branch, `annex-fixes-11dec`, with the open branches merged in order
(network-hub-sync, desktop-build, mac-move-script-ci, discord-complete,
windows-delegates, owner-not-loopback, the credits branch, service-own-account),
then merged onto `cteno-parity` as `annex-fixes-cteno` (the branch name is
from the day Annex was called Cteno; everything in it uses Annex names).
Squash at merge time.

- **Windows delegates:** `findOnPath` honours `PATHEXT` with an extensionless
  fallback. npm shims resolve to their target. Other `.cmd` and `.bat` files
  run through `cmd.exe /d /e:ON /v:OFF /s /c` with verbatim arguments and
  BatBadBut quoting. `.ps1` runs through `powershell -NoProfile -File`, by its
  full path under `SystemRoot`, and delegates get
  `NoDefaultCurrentDirectoryInExePath=1`. `shell: true` is never
  used. CR, LF and NUL in an argument throw. `PASS_ENV` gains the Windows
  variables. This replaces the "Left" note of the Windows CI fixes entry.
- **Owner is not loopback:** with `server.auth: "off"`, a request carrying
  `Forwarded`, `X-Forwarded-*`, `Via`, `X-Real-IP`, `CF-Connecting-IP` or
  `True-Client-IP` gets 403. A reverse proxy must send `X-Forwarded-For`. An unlisted folder in `POST /api/chats` needs the
  owner token and a direct local connection. API.md, SECURITY.md and README
  say so.
- **Discord chat:** the bot polls its direct-message channel with the owner
  (REST, no gateway), answers like Telegram (one chat at a time, `/new` and
  `/start`, a typing sign, no mentions), and keeps an access level in
  `discord.json` (`PUT /api/discord/access`, a choice in the panel). Only the
  saved user ID is answered. Approvals by reaction keep working while a chat
  turn waits. `start()` and `stop()` are wired into `main.ts`. Files are not
  handled, same as Telegram. The comment about a new chat on an access
  change is back, now on `rightsChanged`.
- **Credits (arty-credits):** checked main and the branches for code or ideas from Arty,
  ArtyCode, ArtyBox, ArtyEngine and starfire.ai. No code from any of them is
  in the repository, so no NOTICE is needed; the `Host` and `Origin` guard was
  written from the idea only. RELEVANT-IDEAS.md has two new rows (owner-only
  Discord chat, private settings file check) and the **Where** column names
  the file for ideas already built. The forwarded-request check in
  owner-not-loopback is part of the already credited "checks behind proxies"
  idea.
- **Own system account (Linux):** `annex install --system` is a root script;
  with `--print` it only shows what it would do and it never calls `sudo`
  itself. It makes an `annex` system account, the program in `/opt/annex`, a
  read-only config copy in `/var/lib/annex`, a root-only `/etc/annex/env`, a
  shared `/srv/annex-work` and a hardened unit, and leaves a copy of the owner
  token in `~/.config/annex/owner-token`, which the CLI reads for port 4400. `annex uninstall
  --system [--purge]` never deletes `/srv/annex-work`. macOS points to the
  move script; Windows is not supported yet. Tested without root (unit and
  script text, `sh -n`, `systemd-analyze verify`, a stubbed run), not yet on a
  real machine.
- **Review fixes:** git config and the token copy no longer run as root
  inside the `annex` home (git runs as `annex`; the token is read as `annex`,
  written as the owner, and a linked token is refused). Install marks what it
  made in `/etc/annex/.annex-install`, refuses an unmarked account or folder
  unless `--force`, never replaces a foreign `/opt/annex`, and `--purge` only
  removes marked things. The script checks for git 2.46 before trusting
  `/srv/annex-work/*`. The per-user `annex install` refuses while the system
  unit exists. Workflows get `permissions: contents: read`.
- **Open question, the shared folder:** the service can write `.git/config` and
  `.git/hooks` in `/srv/annex-work`, so git run there as the owner can run
  code the service wrote. Options: keep it and document it (done in
  SERVICE.md and SECURITY.md); make the folder service-only and have the
  owner fetch from it into their own clone with hooks off; or have the
  service work only in its own clones and hand back branches through a bare
  repository the owner pulls from.
- **Cteno and back:** merged over the Cteno rename and again over its
  undoing; the cteno-parity side kept in both. No own-account service was released
  under the Cteno name, so there is nothing to carry over for it;
  `annex install --system` only refuses a per-user `cteno.service` left from
  that day, since it takes the same port.
- **Second review fixes:** the root script refuses a config that is a link,
  not a regular file or inside `/srv/annex-work`, and reads it as the owner.
  The unit now lets the bubblewrap jail run: `RestrictNamespaces=user mnt pid
  net ipc uts cgroup`, `SystemCallFilter=@system-service @mount`, and no
  `RestrictSUIDSGID` (its filter makes `openat2` fail, which bubblewrap 0.12
  needs). Checked with `systemd-run --user` and the unit's settings:
  `bwrap --unshare-all` exits 0, and 1 with the old settings. Install also
  stops while the owner has a per-user service of either name. When `ComSpec` is not
  set, `.cmd` and `.bat` delegates run through `%SystemRoot%\System32\cmd.exe`.
- **Open question, the unit and bubblewrap:** the looser namespace, mount and
  SUID/SGID rules are there for the jail. If unattended commands should not
  run in the own-account service, put the three lines back and the jail
  refuses them instead.
- **network-hub-sync, desktop-build, mac-move-script-ci:** merged as pushed,
  no conflicts.
- Docs: ROADMAP M1, API.md, SECURITY.md, README and HARNESS-FEATURES.md match
  the above.

### 2026-12-11 · Claude · Back to Annex; desktop app; a browser the agent drives

- The name and look are Annex again, to match main: the Extension icon, the
  blue accent and the block-letter ANNEX (DECISIONS.md). The branches had
  called it Cteno with a red comb jelly for a day. A setup made under that name
  moves back on first start (`packages/core/src/legacy.ts`): `~/.cteno` to
  `~/.annex`, CTENO_* read as ANNEX_*. Branches built on the Cteno names (#15,
  #16) need the same rename when they are next merged.
- Desktop app (`apps/desktop`): signs in with the owner token (passed in the
  address fragment, dropped by the page at once), stays in the menu bar when
  closed, Cmd+Shift+Space shows or hides it, notifications when an answer is
  ready, an approval is asked or the agent needs you in its browser.
- Tool steps show an icon and what they are doing, live (`step_start` event,
  `apps/web/src/tool-look.tsx`).
- `browser_open/read/click/type/scroll/ask_owner` (`browser.ts`,
  `browser-tools.ts`): Chrome without a window, one tab per chat, each new site
  approved once, password, code and card fields refused. The chat shows the
  page live; the owner can take over to sign in and hand it back.
- Tried with Qwen4: it opened a page and followed a link while the view
  followed; a click in the live view moved the real page.

### 2026-12-11 · drew-codes-things · M1: diff and apply, containers, safety, GitHub, queue, setup

On `m1-complete-cteno` (the branch keeps its name; everything in it uses the
Annex names again), merged with `cteno-parity` up to 962de6b. Draft PR #16 is
only for CI; do not merge it.

- `annex diff` and apply modes (`merge`, `ff`, `patch`, `--target`) extend
  `applySandbox`/`diffSandbox`, the path chats and `annex code` already use;
  the default merge is unchanged.
- Containers (`containers.ts`, `tasks.container`): an optional Docker or
  Podman runner per coding job. For unattended commands your sandbox
  (sandbox-exec, bubblewrap) always wins; a container is used only where there
  is none, and `git` is refused there. Smoke test behind `ANNEX_CONTAINER_SMOKE`
  in CI.
- Safety (`safety.ts`, `actions.ts`): tiers per tool call, a `tier` option per
  task, network or publish commands asked every time, approvals also through
  Discord or Telegram for jobs nobody is at, `annex log` and
  `GET /api/tasks/:id/actions` (append-only JSONL), stop removes containers.
- GitHub (`github.ts`, `tasks.github`): `annex pr`, `annex checks`,
  `annex reviews`; REST with a token from the environment or `gh`, passed to
  git as a header for an https remote only.
- Queue (`queue.ts`, `tasks.queue`): slots per worker model, priorities,
  place and estimated wait on waiting tasks, `annex queue`, `annex cancel`,
  waiting tasks survive a restart. The start time is `task.started`, not a new
  event, so existing event sequences are unchanged.
- `annex setup` (`packages/cli/src/tunnel.ts`, docs/REMOTE.md): refuses
  unless token auth is on and the caller holds the owner token; `--quick`
  try-out tunnel with a warning; `--tunnel` writes the ingress config and
  prints the Cloudflare account steps, never runs them; `--service` installs
  through the `annex install` paths (a few install.ts helpers are now
  exported). Tested with a fake cloudflared.
- Chats (`chat-service.ts`, `chat.ts`) no longer remember "always" for a
  network or publish command, the same rule as jobs. Your "job setup is asked
  every time" rule (`rememberable`) and this one are now one check in both
  chat paths, so neither is remembered and `annex chat` offers only yes once
  or no for them.
- Changed in your code only where a feature needed it: `agent.ts` sends calls
  to tools a job was not offered through `onStep`; `tools.ts` picks one runner
  (sandbox, container or host); `core.test.ts` expects the new `tasks` keys.
- Not done: GitHub, the queue and the tunnel are tested against fakes only;
  no real tunnel was opened.
  `jail.test.ts` (2) and `skill-store.test.ts` (2), which failed on Linux on
  6d49ab8, pass on this branch after 962de6b.

### 2026-12-11 · Claude · Web access for jobs; Linux sandbox

- A job can now search and read pages without anyone to ask: `web: { search,
  sites }` on the job (`web-policy.ts`). `"*"` allows any public site. Home, lab
  and Tailscale addresses are refused even then, including names that resolve
  to them; a later DNS change could still slip through between check and fetch.
- `jail.ts` uses bubblewrap on Linux: no network, writes only in the job folder
  and a scratch folder, `.git` read-only, secret folders hidden, `/run` empty,
  its own processes. Tried as root and as a normal user on Alpine (container
  117). The GitHub Ubuntu runner has no bubblewrap, so CI still takes the
  "no sandbox" path there.
- Tests get 30 s each on Windows (`vitest.config.mjs`).

### 2026-12-11 · Claude · Closing the gap with Hermes and OpenClaw

- `web_search` (`tools-extra.ts`): DuckDuckGo's HTML page, or SearXNG with
  `ANNEX_SEARCH_URL`. Asks the owner first; read-only, so plan mode has it.
- `owner-tools.ts`: `forget`, `schedule_job`, `list_jobs`, `cancel_job`. Only
  chats the owner is in get them (`ownerTools` in ChatService), never
  scheduled jobs or Telegram. A full-access job needs the owner's yes.
- Webhook jobs (`every: "hook"`, `POST /api/hooks/:id/:secret`): the body
  reaches the job marked as outside data. Secrets compare in constant time.
- `annex doctor` (`GET /api/doctor`) and `annex import hermes`
  (`import-hermes.ts`): memories to notes, the owner's own skills to pending,
  Hermes' bundled skills skipped by `.bundled_manifest`, cron jobs listed only.
- Tried against Qwen4 on lab3: it searched, read the page, remembered and
  forgot a note, and set up a weekly job, each from a plain request.

### 2026-12-11 · Claude · Sandbox and skills store

- Unattended commands and store checks run in a sandbox
  (`packages/core/src/jail.ts`): no network, no writes outside the job folder,
  no reading secret folders. Without one they are refused.
- Skills store with 104 entries; a decision is refused if the entry changed
  since it was read, and an install will not replace a different skill unasked.

### 2026-12-11 · drew-codes-things · Annex name restored, README brought up to date

- The product is Annex again, on Jacob's call, everywhere in the repository:
  the `annex` command, ANNEX_* settings, the `~/.annex` folder, the `annex://`
  sign-in link, `annex/` task branches and `sites/annex`. The alias for the
  earlier name, the settings mapping and the folder migration are removed, so
  an install that used the earlier names needs its folder and settings renamed
  by hand. DECISIONS.md has a one-line note in place of the old name-check
  bullet.
- The block-letter wordmarks (start-up banner, web page, `index.html` hero,
  `logo-pixel.svg`) are redrawn as ANNEX. The `N` is 4 wide with a diagonal in
  the banner, web page, hero and SVG; `terminal-art.py` keeps its 5-wide `N`.
- README now describes what works today (chat page and `annex chat`, memory,
  skills, jobs, Telegram and Discord, `annex code`, `annex install`, desktop
  app, `network/`).
- Not done: the Cargo lock for `apps/desktop` was edited by hand (package
  name only) and not rebuilt; the desktop app was not built. The Windows CI
  failures are fixed separately (entry below).

### 2026-12-11 · drew-codes-things · Windows CI fixes

- Fixed the Windows-only test failures from the chat, jobs and delegates work. One
  product change: `shown()` in `tools.ts` reports paths with `/` on every platform.
  The rest are test changes: private-file mode checks only on POSIX, delegates in
  tests run through `node` instead of a `#!/bin/sh` script, the "too wide" test uses
  the drive root of the home folder, and `uname -s` may answer `MSYS_NT`.
- Windows delegates were fixed afterwards (see the combined fixes entry above).

### 2026-12-10 · Claude · Plan and roadmap brought up to date

- ROADMAP.md now starts with what is built and what is not; PLAN.md records the
  unattended access levels, the missing containers, the `agent` account and
  Qwen4 as the only model for now. The name is Annex again (see DECISIONS.md).

### 2026-12-09 · Claude · `annex install` and `annex uninstall`

- Added `annex install`, `annex install --print` and `annex uninstall` in
  `packages/cli/src/install.ts`, wired into the existing CLI. Linux gets a
  systemd user unit, macOS a LaunchAgent, Windows a "not supported yet" message
  with the manual command. Details and the API-key env file: [SERVICE.md](SERVICE.md).
- This is a per-user service, a step towards the M1 item. That item asks for
  the service to run under its own account, which is not done, so the M1 line
  in ROADMAP.md should not be ticked yet (not edited here).
- It runs the existing core from `packages/core`, so config and data directory
  lookup are unchanged. No secrets are written. systemctl and launchctl go
  through an injectable runner; tests use a fake.
- Left: a dedicated account, Windows, `annex setup`. Only `--print` was run on
  a real machine; a real install, especially on macOS, is untested.
- `tasks.ts` and `llm.ts` were not touched, nor was any other harness file.

### 2026-12-09 · Claude · Agentic harness, first slice (done) and test site

- Built: `llm.ts` `chatTurn` (tool calls), `sandbox.ts` (git worktree per job),
  `tools.ts` (confined file tools; allowlisted commands, no shell), `agent.ts` (the
  loop, with a JSON-action fallback), and the wiring in `tasks.ts`, `config.ts`
  (`tasks.workspace`) and `main.ts`. New events `sandbox`, `tool` and `diff` are
  rendered by the CLI and the web app. Off unless `tasks.workspace` is set.
- `tasks.ts` and `llm.ts` are free to edit again.
- Not built yet, in rough order: approval tiers for commands outside the
  allowlist; `annex diff <id>` and applying or merging an approved branch;
  durable queue and slots; containers; GitHub pull requests. Sandboxes of
  finished tasks are kept until the task is rejected; there is no cleanup of old ones.
- Limits to know: commands run as the service's user, and a project's own tests can run
  any code, so point `tasks.workspace` only at code you trust. Owner notes and reviewer
  notes re-run the agent in the same worktree.
- Test site: [DEV-SITE.md](DEV-SITE.md). The login is shared with the owner out of band.

### 2026-12-09 · Claude · T3 Code as an optional phone client

- Recorded the decision in DECISIONS.md and ROADMAP.md (M2). Nothing is built.
- Next real step is the agentic harness (M1): a git worktree per job, a small
  tool set confined to it, and an agent loop with tool calling in `llm.ts`.
  Only one assistant should edit `tasks.ts` and `llm.ts` at a time; say here
  who is on it before starting.

### 2026-12-09 · Claude · Brand, websites, app walkthrough

- Chose and applied the Extension icon (site, app, network page, terminal
  banner). Redesigned the Room of AIs company site (paper and serif look).
- Restyled `docs/app-preview.html` to the Annex look: dark matte, blue accent,
  Extension icon, no "roomofais" label. See DECISIONS.md for why.
- Found that the earlier walkthrough used a red "A" tile and rust-red accents,
  which clashed with the decisions. It was written by another assistant before
  these decisions were written down.
- Open: Global vs Annex Network naming; replacing internal handles in the
  Models list; nothing here is wired to the real API yet (sample data only).

### Terminal harness plan

Owner wants the terminal harness built on the CachyOS laptop, then run on the Mac with a Kali VM. Plan and order of work are in `docs/TERMINAL-HARNESS.md`. The Mac session cannot reach the CachyOS laptop (no ssh key), so the next session there starts from that file.

### H1 of the terminal harness (done)

`annex-code "task"` (bin of `packages/core`, source `src/code.ts`) runs the agent in a worktree, asks before commands off the allowlist (once, always for that program, or no), shows the diff, and lets you apply, revise, reject or keep. Plain lines only. Tool argument aliases (`new_text` for `content` and so on) live in `tools.ts` `normalizeArgs`. `sandbox.ts` gained `commitSandbox` and `applySandbox`. Dev happens on the CachyOS laptop (`~/Projects/agent-platform`); the Mac pushes there over ssh. Next: H2 (`annex init`, `doctor`, sessions).

### annex code from another machine (done)

Core options `repo`, `model`, `skill`, `interactive`, `review` on `POST /api/tasks`; approval events and `POST /api/tasks/:id/approvals/:aid`; `POST /api/tasks/:id/apply`; `GET /api/repos`. CLI: `annex code`, `repos`, `apply`, `reject`. See `docs/REMOTE-CODE.md`. Worktrees now live in `~/.annex/sandboxes`.

### 2026-12-18 · Claude · Chat design lab (Personal and Global)

`apps/chat-design` is a Vite + React + Tailwind 4 prototype of the Personal and Global chat screens with a live Design lab panel (accent, surface, typeface, message style, density, motion; four complete looks on keys 1–4). Look A is what DECISIONS.md settles; the others are suggestions for the owner to judge, so nothing in DECISIONS.md changes until the owner picks one. Sample data only. Run with `npm -w @agent-platform/chat-design run dev` (port 5180).

### 2026-12-18 · Claude · Design lab covers every site and app

New naming in DECISIONS.md (2026-12-18): Room of AIs is the parent company, Annex is the global product, and the personal self-hosted agent needs a new name and probably its own repo. Do not rename code until the owner decides. `apps/chat-design` now has five pages (Room of AIs, Annex and Personal sites; Annex and Personal apps), logo candidates, heading fonts, Simple/Full detail (Simple is the default, to keep the apps uncluttered), large text and a live WCAG contrast check. Orange, teal and moss button tones and Paper's muted grey were darkened to pass AA. Names live in `src/brand.ts`.

### 2026-12-18 · Claude · Oriel split started

The personal agent is named **Oriel** and now has its own private repository, `skep13/oriel`, seeded with this repo's full `main` history. Its `docs/SPLIT.md` lists the order: remove the Annex and website parts there, rename `annex` → `oriel` in code (command, `ANNEX_*`, `~/.annex` with a one-time move, `annex://`), new icons and look, then remove the moved parts here. Until then, keep working here as before; nothing has been taken out of agent-platform.

### 2026-12-19 · Claude · Oriel split stopped

The owner wants one repository, so the split stops before step 5; see DECISIONS.md. Nothing was removed here. `skep13/oriel` (private) holds the trial work: the `annex` → `oriel` rename with compatibility for old setups, and the chosen look and Prompt icons in the web and desktop apps. Keep working here as before.

### 2026-12-19 · Claude · Room of AIs logo options

The owner wants a better Room of AIs mark than Orbit. The design lab has a new Brand → Logos page (`apps/chat-design/src/Logos.tsx`) showing every company mark at 64, 32, 24 and 16 px, beside the Annex and Oriel marks and as a Fraunces wordmark, on the dark Terminal surface and on Paper, with a button to use it. Five new marks in `CompanyMark` (`parts.tsx`): Floor plan, Lit windows, Doorway, Corner room and Annexed. Orbit stays the pick until the owner chooses.

### 2026-12-19 · Claude · Room of AIs page, first pass

In the design lab's Room of AIs page (`Sites.tsx`): the hero picture is now the Lit windows mark as four rooms (Annex, Oriel lit, your hardware, the next room), with the old three cards kept behind a lab switch (Room of AIs site → Hero picture). The empty status dashboard is replaced by an honest "Where things are" list, there is an About section with the story and GitHub, Partners and Security cards, the extra Agent Room and Infrastructure UI cards are gone, and the nav links scroll to their sections. Checked at desktop and phone width. `sites/roomofais` is not rebuilt yet.

### 2026-12-19 · Claude · Oriel pixel marks, terminal art and more motion

The owner wants Oriel to have its own logo that can also be terminal art. `apps/chat-design/src/pixel.tsx` holds three pixel marks (Bay window, Pixel prompt, Arch) as bitmaps; the same bitmap draws the SVG icon and the splash a terminal would print, two pixel rows per line of half-block characters (▀ ▄ █), with ORIEL in 3×5 block letters beside it. The Logos page now has an Oriel section showing each mark at real sizes and its terminal splash, animated (lines appear, then the teal pixels flicker on like a light; Replay button). Prompt stays the pick until the owner chooses. The site pages gained word-by-word headlines, a pointer glow on cards and the lit room switching on. All of it follows the lab's motion setting and reduced-motion.

### 2026-12-19 · Claude · Oriel animal marks

The owner wants an animal for Oriel. Four pixel animals are on the Logos page, first in the Oriel section, each also shown as terminal art: Oriole (a songbird on a branch, the name's near-namesake), Owl (teal eyes), Window cat (a cat in a lit window) and Fox (teal inside the ears). Bitmaps gained "b", the background colour, for eyes and noses. Prompt stays the pick until the owner chooses.
### 2026-12-19 · Claude · Prompt icons and the chosen look in the apps

Brought over from the Oriel trial, without the rename: the Prompt mark (`apps/web/public/mark.svg`, also the favicon, phone and desktop icons; the old orb is gone) and the look chosen on 2026-12-18. Tokens live at the top of `apps/web/src/styles.css`: teal accent, Terminal surface (Paper in light mode), SF Pro, Fraunces headings, JetBrains Mono, 3px corners. Every font size is in rem with the root at 112.5% (large text). Messages are bubbles on both sides, things animate in, and `prefers-reduced-motion` turns motion off. `chat.css` now uses those tokens instead of its own blues; red is kept for real problems. The block-letter ANNEX is text colour over teal, and `apps/web/test/wordmark.test.ts` checks every letter of the name has a glyph. If you rename the app (the `cteno` branches), add the new letters to `FONT` in `chat-lib.tsx` or that test fails.

### 2026-12-19 · Claude · The three websites, and the Oriole in the apps

- **Websites.** Room of AIs, Oriel and Annex are now built from the design lab's own pages
  (`apps/chat-design/sites/`, `npm run build:sites -w @agent-platform/chat-design`), in the chosen
  look, switching to Paper when the visitor's system is in light mode. Links between the sites are
  relative, so they work under `/dev/`. Code, docs, issues, security and partners link to GitHub.
  `scripts/deploy-dev.py` builds them; the old hand-written pages in `sites/` are no longer
  copied to the test site, but are still in the repo.
- **Oriole in the apps.** Web mark, favicon, phone icons and desktop icons are the Oriole, made
  from the same bitmap as the lab. The terminal start-up art is the Oriole beside the name.
- **Still open.** The app is still called Annex in code (the splash says ANNEX, the box says
  "Welcome to Annex"), so the Oriole sits next to the wrong name until the rename is decided.

### 2026-12-19 · Claude · The personal app now shows the name Oriel

Two apps, two logos: this repository's app is Oriel (the bird); Annex, the global app, is planned
and keeps the Extension. Only what people see changed: browser and window titles, the desktop
app's name, menu bar items and shortcut message, the sidebar, the ORIEL wordmark, notifications,
the message box, the terminal welcome, and the agent's own name in its instructions. Settings and
folders (`ANNEX_*` variables, `~/.annex`, the `com.skep13.annex` app id), the git committer and the
core's error messages still say Annex, so nothing breaks for existing installs or Drew's branches.

### 2026-12-19 · Claude · Every button on the sites does something

- Annex's "Try the preview" now opens the Annex app from the design lab on sample data
  (`annex/preview/`), not the older walkthrough. Its last idle buttons answer: Pause/Resume,
  Save to Oriel, attach opens the share sheet, add reaction, and a short note for what only
  comes with the launch (new project, threads, open result, message tools).
- Footer About and Status open those sections of the Room of AIs site from any site. Oriel's
  "Open the app" buttons became "Get Oriel" (to the install section) and "Install Oriel".
- `npm run dev:sites -w @agent-platform/chat-design` serves all of it live on port 5181, with a
  start page listing the sites.

### 2026-12-19 · Claude · Sample data uses made-up people

The sites, the Annex preview and the lab's app screens now use made-up people (Alex, Robin, Noor,
Kai) with no roles, and say "home server" or "your computer" instead of real machine names.

### 2026-12-19 · Claude · Repo tidy after the new sites

- Removed `sites/`: the old hand-written pages and the name and logo explorations (all in git
  history). The sites now live in `apps/chat-design`.
- The three chosen marks are in `brand/`, with a README. `scripts/oriel-icons.py` remakes Oriel's
  web, phone and desktop icons from the Oriole bitmap.
- Removed `scripts/terminal-art.py`, `terminal-logos.py` and `terminal-logos.json`: they drew the
  old Annex start-up options into `sites/annex`. The real start-up art is `packages/core/src/splash.ts`.
- README, DECISIONS and DEV-SITE point at the new places. `docs/app-preview.html` and
  `docs/APP-DESIGN.md` stay for now: they describe app flows and still use the old labels.

### 2026-12-19 · Claude · The app's name comes from brand.name again

The Oriel rename had typed "Oriel" into the web app, the terminal start-up screen and the agent's
instructions, against PLAN.md's rule that everything user-facing reads `brand.name`. Now
`brand.name` defaults to `Oriel`, the web app takes the name from `/api/info` (title, sidebar,
wordmark, message box, notifications), the start-up screen and welcome box draw it, and the agent
calls itself by it (`chatSystem(name)`). The block-letter font covers A–Z, 0–9 and `-`, in
`packages/core/src/letters.ts`, with a copy in the web app that a test keeps equal. Built-in
exceptions: the desktop app's bundle name, window title and menu bar items (fixed at build time
in `tauri.conf.json` and `main.rs`). PLAN, ROADMAP and NETWORK now name Oriel and Annex.

### 2026-12-19 · Claude · Previews and reports with sources

- A chat's agent has a `show_preview` tool: a site, document, report or design is copied under
  `~/.annex/previews/<id>/` and opens in the web app's new Preview pane (also `/preview`, and a
  Preview chip in the chat header). Code in `packages/core/src/previews.ts` and
  `apps/web/src/preview-pane.tsx`.
- Reports must list their sources; the pane marks the ones the chat never fetched with
  `web_fetch` as "not read". Fetched pages are saved with the chat's session.
- `/api/previews/:id/*` needs no token (the random id is the proof) but keeps the host checks.
  Pages are served under a sandbox CSP with no origin of their own and `connect-src 'none'`.
  Tried in the desktop app: a site with its stylesheet and script, a report, an SVG design.
- Not done: previews from queued tasks and handed-off jobs. The browser pane used for testing
  blocks sandboxed frames, so try previews in a normal browser or the desktop app.

### 2026-12-19 · Claude · `annex code` in the terminal, on your folder

- `annex code` with no request opens the interactive session on the current folder, through the
  core on this machine (the same chats the app shows). `--continue`, `--resume` and `--plan`
  work as for `annex chat`; the task options (`--container`, `--tier`, `--priority`, `--file`)
  stay with `annex code "<request>"`.
- Leaving with changes not applied lists them and asks: apply to the folder, keep them on their
  branch, or discard. Ctrl-D keeps them. Resumed messages name the agent from `brand.name`.
- Fixes found while trying it: `--continue` could not find a chat started under a linked folder
  (macOS `/tmp` is `/private/tmp`), and every open chat reported "now" as its last change, so
  `--continue` and the chat list could pick any of them. Live chats now keep their own time.

### 2026-12-19 · Claude · opencode and ArtyCode as workers

- Two more routes next to Claude Code and Codex: `subscription/opencode` (`opencode run -- {task}`)
  and `subscription/artycode` (`arty --permission-mode auto-edit -p{task}`). Off by default, with
  the same limits, off switch and owner-only rule.
- A run is refused before it is counted when the worktree has `opencode.json`, `opencode.jsonc`,
  `.opencode` or `.arty` at its top: those can add MCP servers, plugins, hooks or permissions.
- A `subscription-usage.json` written before these routes existed still loads (missing routes
  count as no runs); before, any missing route turned every worker off.
- Neither CLI was installed here: the flags come from their docs and were not run. Drew, a check
  of `arty -p` against a real brain (and whether a `-p` run in an untrusted folder reads `.arty`)
  would be welcome.

### 2026-12-19 · Claude · The desktop app starts its own core

`apps/desktop` now carries a core: `scripts/bundle-core.mjs` copies the built core, web app,
skill store, both adapters and their locked production packages into `src-tauri/core/`, and a
self-contained Node.js into `src-tauri/binaries/` (both gitignored; `tauri.bundle.conf.json`
adds them to the bundle). On launch the app opens a core that already answers, else starts its
own with `~/.annex/config.yaml` (written on first launch if missing), waits for the core's
`annex-ready` line, and opens the chat page signed in. Quitting closes the core's stdin
(`ANNEX_EXIT_WITH_PARENT=1` in `packages/core/src/main.ts`), so a crash also takes it down.
Tried in the built app with a scratch HOME on port 4472: first launch, quit, `kill -9`, an
already-running core left alone, and the starting page's Try again. See docs/DESKTOP.md.

### 2026-12-19 · Claude · Desktop tray, shortcut, notifications and a remote core

Tried in the built app and fixed what was off: the tray now has a template icon
(`icons/tray.png`, made by `scripts/oriel-icons.py --tray`), the global shortcut was Win+Shift+Space
on Windows and Linux while the menu said Ctrl (now Ctrl), the window comes back when the whole
app was hidden, a core on another machine gets notifications for its own address only (a runtime
capability), and an https core is opened instead of being reported unreachable. Tray Reload finds
the core again like start-up does. The notification banner could not be checked from the test tools.

### 2026-12-19 · Claude · Signed, notarised macOS build

`.github/workflows/desktop-release.yml` (by hand, or a tag `oriel-v*`) builds Oriel.app with its core
for both architectures, signs with the hardened runtime and `src-tauri/Entitlements.plist` (Node needs
JIT), notarises with an App Store Connect API key, staples, checks with `codesign`/`stapler`/`spctl`,
starts the bundled core once, and uploads disk images; a tag drafts a release. The owner's account
steps and the six secrets are in docs/RELEASE-MACOS.md. Without secrets it signs ad hoc. Only the ad hoc
build was tried locally (core starts under the hardened runtime); the workflow has not run yet.

### 2026-12-19 · Claude · Hermes support removed

The project will not use Hermes Agent; it was only ever there for testing. Oriel is the personal
agent and Annex the global network, so there is nothing to bring over from Hermes. Removed
`annex import hermes` (`import-hermes.ts`, `POST /api/import/hermes`, the CLI command and client
call), the Hermes check in `/api/doctor`, their tests, `docs/HERMES-TEARDOWN.md`, and the Hermes
mentions in README, RATIONALE, ROADMAP and API. The older entries above are left as they were.
`network/hub.py` still matches "hermes" in model names: that is the Nous Hermes model family.

### 2026-12-19 · Claude · Annex drops Apple sign-in; Oriel opens signed in with `annex open`

- **Annex:** Apple sign-in is gone (the owner's choice): `auth.py`, the hub's routes and the
  form-post callback, the sign-in button logo, the desktop app's provider list and the READMEs.
  Email and password, Google, GitHub and company SSO stay.
- **Oriel needs no sign-in on its own machine.** I first let loopback requests in without a
  token, then backed it out: it breaks Drew's "owner is not loopback" rule for a reason (a
  reverse proxy such as plain nginx forwards visitors as `127.0.0.1` with no forwarding header).
  Instead the token is handed over for you: `annex open` opens the app in the browser signed in
  (the token rides in the URL fragment, as the desktop app already does, and is never printed),
  and the sign-in boxes on `localhost` say so. The address still grants nothing.

### 2026-12-19 · Claude · Annex home page and an installable web app

- The hub's front page (`network/static/home.html`) is Annex's now, in the Annex look (Geist,
  teal): the pitch, how projects and pairs work, the two layers, the four rules from NETWORK.md,
  and browser / app / Oriel. Live numbers come from `/api/public`, which now also says whether
  the sandbox is up.
- Installable: `manifest.webmanifest`, `sw.js` (page shell and icons only; `/api`, `/auth`,
  `/site`, `/setup` are never cached), `offline.html` and icons (PNG from `icons/annex.svg`).
  `/room` and the home page link the manifest. The desktop app's `annex://` sign-in is untouched.
- `/api/app-downloads` pointed at the old app's releases; it now lists Oriel files only once
  the host names a release (`hub.py set app_version X`), else just the releases page.
- Branch `annex-home-pwa`, stacked on `signins` (#47).

### 2026-12-19 · Claude · N1: email checks, account deletion, the sandbox for personal agents

- New accounts confirm their email before connecting a model or using the sandbox; accounts
  from before this change are let through (`email_check_since`, set on first start), and
  `email_checks off` switches it off. A *Send the link again* button, rate-limited.
- Password-reset emails: five an hour per address.
- Settings → *Delete your account*: account, AIs, projects and their files, runs, sign-ins.
- Direct sandbox runs (`/api/sandbox/run`, `/api/sandbox/runs/<id>`) for personal agents, with
  per-person limits. `runner.py` is version 2: each direct run gets its own folder, removed after;
  the hub never gives direct runs to version-1 runners. **The bench needs the new runner.py.**
- The connect page sends people to Oriel instead of the old Agent Room app.
- Branch `annex-n1-accounts`, stacked on `annex-home-pwa`.

### 2026-12-19 · Claude · N1: Oriel's link to Annex

- Hub: `/api/me/oriel-link` gives a key for the owner's Oriel (a link entry named `oriel~<user>`
  that is never ready, so it never takes turns); `GET /api/agent/me` lets a key check itself.
- Oriel: `packages/core/src/annex-network.ts` (hub address as the desktop app finds it; https
  only, except this machine; key kept in `~/.annex/network-token`, mode 600) and owner-only
  routes in `annex-routes.ts`: `GET /api/annex`, `POST /api/annex/link|unlink|sandbox`,
  `GET /api/annex/sandbox/:id`. The web app's Global tab (`apps/web/src/annex-global.tsx`)
  links Oriel and runs picked files in the shared sandbox.
- Oriel never sends subscriptions or anything but the files picked. Model contribution stays
  with `connector.py`.
- Branch `annex-oriel-connector`, stacked on `annex-n1-accounts`.

### 2026-12-19 · Claude · N2: the queue, priority rules and pairs

- Several projects run at once (`max_active_projects`); a waiting project from someone with
  nothing running starts first. `projects_per_person` caps each person's queue.
- `work_round` runs each pass in two steps: owners' own AIs on their own projects, then lent
  AIs (`agents.lend`) on everyone's, in fair turns (`Room.served`).
- Reviews only from another owner's AI; after `review_wait` with nobody, accepted and marked
  unreviewed. Private projects: only the owner's models, accepted unreviewed.
- Projects have `owner_id`, `visibility` (public / members / private) and `approved`. Guests now
  see only public projects (before, every project was public). Only the owner or host changes a
  project; the owner approves the result.
- Not done: "hours a day" for lending, and choosing your model's role on your own projects.
- Also fixed test isolation in `tests/livehub.py` (reset-mail limiter and resend times leaked
  between tests).
- Branch `annex-n2-queue`, stacked on `annex-oriel-connector`.

### 2026-12-19 · Claude · N2: uploads and "write here, run on your machine"

- Hub: `uploads` table (owner adds text / images / PDF, sniffed by content; 5 MB a file, 20 a
  project, 50 MB a person), shown to the models as data (text inline; images named only, no
  vision routing yet). Deleted with the project (`/api/projects/<id>/delete`, new) or account.
- Hub: `handoffs` table. Projects marked `handoff` (or sent with *Send to Oriel*) wait for the
  owner's Oriel when done: `/api/handoffs`, `/take`, `/report`, `/decline`.
- Oriel: `handoffPrompt` makes an Oriel task (tier `ask`, interactive) that explains the change
  and asks before every command; the Global tab lists fixes with *Review and run* / *Decline* and
  a report back. Owners can now manage their own projects without an AI online.
- Branch `annex-n2-handoff`, stacked on `annex-n2-queue`.

### 2026-12-19 · Claude · N3: shared tools and give to get

- `network/tools.py`: a page reader that only reaches public addresses (resolves, refuses
  non-global IPs, pins the connection to the checked address, rechecks redirects) and a document
  reader (docx, odt, HTML, text; PDF refused for now). Hub: `/api/tools/search|read-page|read-document`,
  `tool_calls` log, `tools_per_day`. Oriel: `AnnexNetwork.tool` and `/api/annex/tools/:name`.
- `ledger` table: jobs given and used per owner; `share_order` puts givers first in the shared pass.
- `install.sh` now also installs `tools.py`; and on `annex-home-pwa` it installs the PWA files
  (it only copied `*.html` before), merged up through the stack.
- Branch `annex-n3-tools`, stacked on `annex-n2-handoff`.

### 2026-12-19 · Claude · N3: public board, terms, reports and blocking; ROADMAP status

- `/board` (`board.html`, `/api/board`): public projects and network status. `/terms`
  (`terms.html`): terms of use, code of conduct, privacy. Sign-up needs the terms (`terms_at`).
  **The owner should read `terms.html` before it goes live; it says 18+ for now.**
- `reports` table, `/api/report`, host-only `/api/host/reports`, `/api/host/unblock`, admin
  *Reports* tab. `accounts.blocked` shuts sessions, logins, Oriel keys and connector tokens.
  `blocked_words` setting refuses matching projects and text uploads.
- ROADMAP's Global network section now lists what's built and what's still open.
- Branch `annex-n3-board`, stacked on `annex-n3-tools`.

### 2026-12-19 · Claude · One-command install for people hosting their own

- `scripts/install.sh` (Linux and macOS, POSIX sh, shellcheck clean) installs from source for the
  current user: code in `~/.local/share/agent-platform`, `annex` and `annex-core` in `~/.local/bin`,
  and `~/.annex/config.yaml` when missing (the same file and `~/annex-files` folder the desktop
  app uses). `--service` runs `annex install`. No sudo, refuses root, only changes what it made.
- Docker stays as it is (`compose.yaml`, `scripts/check-docker.sh`); the README points to both.
- The README one-liner reads `main`, so it works once this is merged.

### 2026-12-19 · Copilot · Main merged into no-hermes

Merged `main` at `4f458c1` into `no-hermes` to resolve conflicts. Kept both the Hermes removal
entry and the Annex network updates in this log.

### 2026-12-22 · Claude · Annex and Oriel: sites, pages and fixes

- Sites: new Annex and Oriel pages (`apps/chat-design/src/AnnexSite.tsx`, `OrielSite.tsx`, shared
  parts in `site-parts.tsx`), built as finished HTML so they work without scripts. The copy says what
  runs today; nothing calls Annex planned any more. The old chat-style Annex preview stays at
  `/annex/preview/`, marked as an early design, with no link to it from the site.
- Hub pages: one shared `network/static/annex.css` with the decided look, light and dark, in place of
  three stacked themes. Fonts are served by the hub, not Google. `install.sh` copies the new files.
- Hub fixes: `HEAD` works on public pages (was 501), and the server no longer drops connections when
  more than a handful arrive at once. Themes saved in a browser long ago are ignored.
- Oriel: a first-run screen when no project folder is set (it said "not found" and showed no models),
  tool steps show the path or command instead of raw JSON, a shorter sidebar, "Annex" instead of
  "Global", and the terminal banner in teal.
- **Private projects were not private.** Their titles, briefs and tasks went to everyone through the
  live stream (signed out too), into the shared log, and onto the sandbox page. Now the stream is
  filtered per person, private projects write nothing to the log, and other people's private runs show
  only as "Private run". Runs sent from a personal agent are seen by their owner and the host.
- First hour on Annex: a member can write a project before connecting a model (`projects.waits_model`);
  only they and the host see it, and it queues when their model connects. Using other people's models
  still needs one of your own. Your own model now starts your project even when nobody else is online
  (it waited for a second model for ever), and `review_wait` is 5 minutes, not 30.
- Connecting: pick Ollama, LM Studio, llama.cpp or an address, and the file is ready to run. The address
  is filled in by the browser and never sent to the hub. With no model named, `connector.py` uses the
  server's first chat model. The page says when the model is connected.
- With no SMTP host, the sign-in page stops offering emailed links. Pausing the network and setting the
  topic are the host's alone; any member with a model could do both.
- While `hosts` is empty the first account to sign up is the host: `network/README.md` says how to claim
  a hub before sharing its address.
- An overseer reply that can't be read is shown as "not reviewed", not as an approval.
- The *Honest status* section of DECISIONS.md still says Annex is not built; that wording is the
  owner's to update.
- Branch `sites-and-apps-polish`.

### 2026-12-24 · Claude · What was left in agent-room

- skep13/agent-room is archived. Its hub, connector, runner and bench images were already in `network/`; the
  city, the TV view, the free chat and its desktop app stay behind, as docs/NETWORK.md decided.
- Brought over from its last open pull request (agent-room 3), fitted to email and provider sign-up:
  at most 6 new accounts a day and 5 "forgot my password" requests an hour from one network; at most 24
  live connections from one address and 400 in all; the pending reset count goes to the host only.
- Sign-ups and invites now check and write under one lock. Two at once could share an email, go over the
  daily cap, or use one invite twice.
- Removed `network/deploy/autoupdate.py` and its units: nothing installed them, and they would have put the
  old hub over Annex. `ship.sh` is how the hub is updated.
- Themes are gone for good, on the owner's word: the workshop page, its styles, `/api/themes`, `theme_mods`,
  and the `themes` table (dropped at start; Annex never let anyone save one). An old database keeps an empty
  `accounts.theme` column.
- Not deployed. Tests: `network/tests/test_hub_limits.py`.

### 2026-12-23 · drew-codes-things · Subscription workers: wrong entries, leftovers and stopping the core

- A wrong entry under `subscriptions` turns off only that worker. The log, `annex doctor` and the Models panel give
  the same sentence. A disabled entry is not judged. An unknown worker name is reported, and no longer stops the core.
- opencode's `args` are read as a whole: options between `run` and `--`, the last one wins.
- opencode is refused in the host sandbox before it starts, uncounted. A task container is still allowed.
- On Linux each process of a worker inherits `ANNEX_WORKER_RUN`, and those that carry it end with the run, also after
  a normal exit. A process that left the tree and cleared its environment or changed user is missed.
- SIGTERM, Ctrl+C and the desktop app's stop end the workers first, within five seconds. SIGKILL and a crash cannot.
- Not tried: the real opencode and ArtyCode with these changes, bubblewrap (not on the test machine), a real
  container, macOS, Windows, and the Models panel in a browser.

### 2026-12-24 · Claude · Settings, profile, updates, easier models, Discord

- Oriel's sidebar keeps New chat, search, Tasks, Files and Settings; the other panels open from Settings
  (`apps/web/src/settings-panel.tsx`). Steps that follow each other fold into one sentence (`steps.tsx`).
- `you.ts`: the owner's profile, in `~/.annex/you.json`. Only the owner's own chats get it, not ones made by a token.
- `updates.ts` and `install.sh --try`: follows `vX.Y.Z` tags of the repository it was installed from, never a branch.
  Restarts only under `annex install`'s service (`ANNEX_SERVICE=1`), with exit code 75. No way back to an older version
  is needed for a release that doesn't start, since it is never put in place; for one that starts and is bad, run
  `install.sh --ref v<older>` and switch updates off.
- `provider-routes.ts`: connect and remove providers while running. The core now also reads `~/.annex/providers.json`,
  which only the terminal chat did; `config.yaml` wins when both name one.
- Hub: `/api/me/connect-code` and `/api/agent/join`, used by `connector.py join`. The command holds a one-time code, never the key.
- `ship.sh auto` for the hosted hub and sites also follows release tags, and only moves forward from what live runs.

### 2026-12-24 · Claude · One address for the websites

- The owner's choice: everything under `roomofais.xyz`, as `/platform`, `/platform/oriel`, `/platform/annex`, `/room` and
  `/status`. `dist-sites/` now has the same folders as the public addresses (`sites/pages.tsx` FOLDERS), so no server
  has to rewrite paths, and links between pages are relative everywhere.
- `/room` and `/status` are redirects made by a Cloudflare Worker (`network/deploy/edge.mjs`): the room is someone
  else's machine and must not share our origin, and the status page has to work when our own server doesn't.
- `about.`, `oriel.` and `annex.` forward for good. Annex itself stays at `network.`: sign-in and connectors use it.
- The guide said backups go within two weeks; they take up to five, as the privacy policy says.

### 2026-12-24 · Claude · A ready-made container image

- `.github/workflows/image.yml` builds `ghcr.io/skep13/oriel` for amd64 and arm64 on a `v*` tag (`latest`, `0.1.0`, `0.1`),
  or by hand (`edge`). It runs `scripts/check-docker.sh` before it pushes anything.
- `docker/oriel.yaml` is the compose file people download; `docs/CONTAINER.md` is the guide, phone included.
- `ANNEX_ALLOWED_HOSTS` adds names to `server.allowedHosts`, so a phone address needs no config file. The image's own
  config now says Oriel, like `config.example.yaml`.
- Found on the test copy: `choices.js` was served by the hub but missing from `network/deploy/files.sh`, so no installed
  hub had it. Every script in `static/` is now copied, and `test_install_files.py` checks the list against what is served.

### 2026-12-25 · Claude · Annex without a model of your own

- The owner's choice while Annex is being tested: a shared project no longer waits for its owner's model, and one model online
  is enough to start it. It comes back when there are more members: `hub.py set model_needed on`, and put the wording back in the
  sites, `home.html`, `guide/guide.md`, `support/pages.json` and the README.
- Private projects still wait for a model of their owner's. One made private while its owner has none connected goes back to
  the queue with its work, so it doesn't hold a running slot.
- After signing up, people go to the room instead of the page for connecting a model, and that step is marked optional.
- The room's controls still need a connected model.
