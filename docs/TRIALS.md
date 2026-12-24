# Trying a fresh install

What to run, and what you must see, before a release or on a new kind of machine. Needs git and Node 22 or
newer. The scripts use a temporary folder and free ports, print `PASS` or `FAIL` per step, stop at the first
`FAIL`, end with 1 then, and remove what they made. After Ctrl+C, wait for the clean up: it ends with
`PASS  clean up`, or names what may be left. No model or account is needed: a stand-in model
(`scripts/trials/stand-in-model.mjs`) gives every request the same answer, "Hello from the stand-in model."

Do the steps by hand on a machine or user account that has no Annex yet: they use the real `~/.annex` and
port 4400. Start in the repository, on the commit you want to try. `annex` below is `~/.local/bin/annex` if that
folder is not on your `PATH`.

## The scripts

| Run | Where | What it covers |
|---|---|---|
| `node scripts/trials/fresh-install.mjs` | Linux, macOS | `install.sh` with the last commit: start, page, doctor, a job, a chat, update, removal. Downloads the npm packages |
| `npm ci`, `npm run build`, then the same command | Windows (`--here` for this on Linux and macOS) | The same from this checkout, without `install.sh` |
| `node scripts/trials/docker.mjs` | Docker with compose | Build, start, page, first answer, stop, a new container on the same data |
| `node scripts/trials/share-and-phone.mjs` (after a build) | All | A share link and the phone's sign-in, asked for as a tunnel asks |
| `node scripts/trials/docs-site.mjs` (after `npm ci`) | All | The docs site, served under a sub-path |

All must end with `PASS: every step`.

## The demo video

`node scripts/demo-video/make.mjs demo.mp4` (after a build) makes the video: 1280 by 720, 60 to 90 seconds, no sound, under 8 MB.
It needs Chrome or Chromium, `ffmpeg` with `ffprobe`, and on Linux bubblewrap. It takes about a minute. A missing `ffmpeg` or
`ffprobe` is said before anything starts. What Chrome writes for itself goes with the script's folder at the end, after Ctrl+C, after a
plain `kill` and when the terminal is closed. On Linux Chrome does not start when `TMPDIR` is longer than 43 characters: put
`TMPDIR=/tmp` in front.

It starts a real core in a temporary folder and drives the real pages in a Chrome without a window. The model is a stand-in
that follows `scripts/demo-video/story.mjs`; the shop, its code and the key are made up, and every scene says so. The white dot
where something is pressed is added by the script. It stops when the project changed before *Apply*, or when a page would
show the key's value, the owner token, or the name of your account, home folder or computer. The question about the key shows
the path of the temporary folder: with `TMPDIR=/tmp` in front it says nothing about you.

Look at the video before you publish it. The file is not kept in the repository.

## Docker

Set this first (in PowerShell, type the whole `docker compose` line each time):
`trial() { docker compose -p annex-trial -f compose.yaml -f scripts/trials/compose.yaml "$@"; }`

| Do | See |
|---|---|
| `trial build annex`, then `trial up -d --no-build` | `trial ps` shows `annex` as `healthy` within a minute |
| `trial exec annex cat /var/lib/annex/data/owner-token`, open `http://127.0.0.1:4400/#tasks` | The sign-in page takes the token |
| Ask "What can you do?" there. The chat page only says it needs a folder: the image has no git ([SERVICE.md](SERVICE.md#docker)) | The stand-in's answer. If no model is online yet, wait a minute |
| `trial stop`, reload the page | The browser cannot connect |
| Check out a newer commit, `trial build annex`, `trial up -d --no-build` | The same token signs you in again, and your request is still listed |
| `trial down --volumes` | `docker volume ls` has no `annex-trial` volume |

## macOS and Linux

| Do | See |
|---|---|
| `ORIEL_REPO="$PWD" sh scripts/install.sh --ref "$(git rev-parse HEAD)" --service` | `Installed.`, and that the core runs in the background |
| `node scripts/trials/stand-in-model.mjs 11434` in a second terminal (Ollama's port, so quit Ollama) | `stand-in model: http://127.0.0.1:11434/v1` |
| After a minute, `annex doctor` | `ok   Models` with `local/stand-in`. On Linux `FIX  Sandbox` means bubblewrap is missing |
| `annex open` | The chat page, signed in. Say hello and get the stand-in's answer |
| `annex start "What can you do?" --watch` | Each step, then the answer |
| Sign out of the system, sign in, `annex list` | The job is still there, without starting anything |
| `sh scripts/uninstall.sh`, then the same line again | It lists the service, the two commands and the code before it removes them; `http://127.0.0.1:4400` does not answer. `~/.annex` and `~/annex-files` are left. The second time: `Nothing to remove.` |
| `sh scripts/uninstall.sh --data`, type `delete` | It lists your data and asks first. Then `~/.annex` and `~/annex-files` are gone |

## Windows

In Windows PowerShell 5.1, opened with *Run as administrator*, in a clone inside your profile folder. More in
[SERVICE.md](SERVICE.md#windows).

If PowerShell says that running scripts is disabled when you type `npm` or `annex`, leave its policy as it is: open
`cmd` with *Run as administrator* in the same folder and type `npm.cmd` and `annex.cmd` in place of `npm` and `annex`.

| Do | See |
|---|---|
| `npm ci`, `npm run build`, `npm link -w @agent-platform/cli` | `annex --help` prints the commands |
| `annex install --system --config scripts\trials\windows-config.yaml` | It ends without an error, and `C:\ProgramData\annex-work` is there |
| `git init C:\ProgramData\annex-work\trial`, `git -C C:\ProgramData\annex-work\trial -c user.name=Trial -c user.email=trial@example.com commit --allow-empty -m Start`, then the install line again | The task `Annex` is running in Task Scheduler |
| `node scripts\trials\stand-in-model.mjs` in a second window; after a minute `annex doctor` | `ok   Models` with `local/stand-in`. `FIX  Sandbox` is expected on Windows |
| `annex open`, `annex start "What can you do?" --watch` | As on macOS |
| Restart Windows, `annex list` | The job is still there |
| `annex uninstall --system --purge`; when it asks, restart Windows and run it again | No `annex` account in `net user`, and no `C:\ProgramData\Annex`. Then `npm rm -g @agent-platform/cli` and delete `annex-work` |

## A share link through a tunnel

Needs a domain at Cloudflare and `cloudflared` ([REMOTE.md](REMOTE.md)), and an install from above with one finished job.

| Do | See |
|---|---|
| `annex setup --tunnel annex-trial --hostname annex.example.com` (your own name) | The change to `server.allowedHosts`, and four `cloudflared` steps. Do those |
| `annex share <job> --days 1` and answer `y` | A link that starts with `https://` and your name |
| Open it on a phone with Wi-Fi off, not signed in | The answer, and no way into the app: `https://annex.example.com` alone asks for a token |
| `annex shares`, `annex unshare <id>`, reload on the phone | "Nothing here" |
| Stop `cloudflared`, `cloudflared tunnel delete annex-trial`; remove the DNS entry at Cloudflare and the name from `server.allowedHosts` | The address no longer answers |

## The phone app

With the tunnel above still running, or Tailscale ([PHONE.md](PHONE.md)). This is the web app, which signs in with a token.
The native app pairs with a code; it has to be built first ([MOBILE.md](MOBILE.md)), and has not run on a phone yet.

| Do | See |
|---|---|
| Open `https://annex.example.com/#phone` in Chrome (Android) or Safari (iPhone), sign in with the owner token (`annex token` says where it is) | Approvals, Ask, Follow, Runs and Watchers |
| *Install app*, or *Share* and *Add to Home Screen*, and open it from there | Its own window, with the name and icon |
| *Turn notifications on*, allow them, lock the phone, `annex start "Hello"` on the computer | "Task finished", without the request in it. Tapping it opens the job |
| `annex phone trial` on the computer | A code and a picture of it to scan, with the public name. Only the native app can use it, and it ends after 5 minutes |
| With a secret stored (below), a job that uses it: look at **Approvals** on the phone | The name of the secret and where it goes, never the value |
| Remove the app, and sign in once more with a token from `annex token new phone`; then `annex token revoke phone` | It works, notifications are refused, and after revoking it asks for a token again |

## Stored secrets

Linux or macOS, on the install from above and before it is removed. On Linux it needs bubblewrap. Use a made-up value, never a
real key ([SECRETS.md](SECRETS.md)).

| Do | See |
|---|---|
| `annex secret set trial --hosts example.com --projects trial`, and type `made-up-value-123` | It lists what still runs and asks whether to stop it, then stores the secret |
| `annex secrets`, and **Settings → Secrets** in the web app | The name and its settings, never the value |
| `annex start "Say made-up-value-123" --watch` | `[secret hidden: trial]` in place of the value |
| `sh scripts/uninstall.sh --data`, and type anything but `delete` | Your data is listed with the stored secrets and their key. Nothing was removed |
| `annex secret remove trial` | `annex secrets` says that none is stored |

## A browser for a coding job

Needs Chrome or Chromium, and a model that can use tools: the stand-in only answers ([BROWSER.md](BROWSER.md)).

| Do | See |
|---|---|
| `browser.jobs.enabled: true` in the config, start the core again | It starts without an error |
| `annex code "Read example.com and write its title to title.txt" --site example.com --watch` in a repository | The page on the timeline with a picture, and no question for reading it |
| The same without `--site`, with `--browser` | A question with the whole address before the page opens |
| Stop the job while the page is open | No Chrome of the job is left. `~/.annex/data/job-browsers` holds no `profile-` folder; on Linux the list of fonts, `fonts`, stays |
| With a page open in a job and no secret stored, store the first one ([above](#stored-secrets)) and let it stop what runs | The timeline says that the browser closed because a secret was stored, and the job goes on without it |
| With a secret stored, let a job open a page that shows its value, and look at the task in the web app | No picture, and the reason in its place. The page the job reads has `[secret hidden: trial]` |

Two things here are for the owner to decide, once seen: whether storing the first secret may close a job's open browser or has to
wait for it, and whether nobody, the owner included, gets a picture of a page that holds a stored value.

## The docs site on a static host

| Do | See |
|---|---|
| `npm ci`, `npm run docs` | `Built ... pages`, and `docs-site/index.html` opens from disk |
| Upload `docs-site/` to your host ([DOCS-SITE.md](DOCS-SITE.md#publishing-it)) and open its address | The overview with its colours and icon, not a list of files |
| Use the menu, search for "tunnel" and open a result; do it on a phone too | The page opens at that heading, and nothing scrolls sideways |
| Delete it at the host | The address no longer answers |
