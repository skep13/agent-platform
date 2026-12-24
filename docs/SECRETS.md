# Secrets the agent never sees

Some work needs a key: a request to a service, a program that signs in. You can
store that key under a name and say who may use it and where. The agent sees the
name, never the value. The value is added outside its sandbox.

Nothing changes until you store one: no agent gets the tools below, and no command
runs differently. As soon as you do, every command of every agent runs
[behind a shield](#the-shield).

## Store one

In the web app: **Settings → Secrets**, or type `/secrets` in a chat. In the terminal:

```sh
annex secret set shop-api --hosts api.example.com --projects shop
annex secret set github --programs gh --env GH_TOKEN --projects shop --trust-programs
annex secrets
annex secret remove shop-api
annex secret repair
```

The terminal asks for the value without showing it, or reads it from a pipe. It is
never an option: that would stay in the shell's history. Only the owner token can
store, list or remove secrets, and a value is not taken over plain http from another
machine, a private network such as Tailscale included. Use the https address
([REMOTE.md](REMOTE.md)) or the server itself.

**Programs that already run.** What an agent started before the first secret was stored has no
shield, so it could read the store. Before saving, the app and the terminal list what the core
knows of: commands, training runs, other coding agents, MCP servers, the browser, and on Linux
[programs left in the background](#what-it-does-not-stop). You stop them, or say that they may go
on knowing this. Until then nothing is stored. In a script, give the answer along:

```sh
annex secret set shop-api --hosts api.example.com --stop-running < value.txt
annex secret set shop-api --hosts api.example.com --keep-running < value.txt
```

| Setting | Meaning |
|---|---|
| `--hosts` | Where it may be sent. Full public names, over https only. Another port is written out: `api.example.com:8443` |
| `--header` | The header that carries it. Default `Authorization: Bearer {secret}` |
| `--programs`, `--env` | Programs that may be handed it, and the variable they read it from |
| `--trust-programs` | Needed with `--programs`: you know [what they do](#programs-you-list) with a value |
| `--projects` | Projects whose chats and tasks may use it |
| `--jobs` | Single chats, tasks or scheduled jobs that may use it, by id |
| `--tokens` | Also where a [named token](API.md#tokens) took part. Default: never |

A secret with no project and no job can be used by nobody. To change one, give all
its settings and the value again, so nobody who only finds the app open can send a
stored value somewhere new. A value has 8 to 4096 characters.

## What the agent can do with it

**`secret_request`** sends one https request. The agent gives the address, the
method, a few harmless headers and a body; the core adds the secret in the header
you fixed.

**`run_with_secret`** runs one command.

- A program you listed gets the value in its environment. It runs in the sandbox,
  can read the job's folder and change nothing. It has the network only in a chat
  that has it anyway.
- Any other program gets no value and no network. It gets a socket, named in
  `ANNEX_SECRET_PROXY`: it speaks plain http to that socket, for example
  `curl --unix-socket "$ANNEX_SECRET_PROXY" http://api.example.com/v1/me` inside a
  script, and the core sends each request on over https with the secret added.
- Shells, interpreters, `git`, `curl` and others that run or print whatever they are
  given can't be listed as programs. List hosts for those.

**You are asked every time**, for each request and each hand-over, and the question
shows the address, headers and body, or the program and its path. Only the owner can
answer, and the answer is never remembered.

**Scheduled jobs.** A job at *read* gets no secret. At *ask* and at *full* it asks you by
phone at each use, and without a phone set up the answer is no. A job at *full* uses a
secret without asking only when you named that secret for that job: in the question when
an agent sets the job up, with `secrets` in [`POST /api/schedules`](API.md#stored-secrets),
or with `--jobs` and the job's id on the secret. The question for a new job lists the
secrets it can use, and says which of them it uses without asking.

Never usable: in a plan-mode chat, in a task that is `read-only` or
`workspace-write`, in a locked project, in work you allowed to use a cloud model
once, and with `server.auth: off`, where the core can't tell you from an agent.

Each use is on the timeline and in the action log, by name.

## Programs you list

A program you list holds the value itself, and the agent chooses what it is asked to do.
A program that can print its environment, change text or start another program can show
the value in a form nothing recognises. So hosts are the safer choice, and a program needs
your word (`--trust-programs`, or the box in the app). Shells, interpreters and the like
are refused, under another name too.

When you store the secret, the core looks the program up once and remembers its real path,
its size and its SHA-256. It must lie where no agent can write: not in a repository an
agent works in, not in the shared folder, and neither the file nor a folder above it may
belong to another account or be open to every account.

It is checked again before you are asked and right before it starts, and what starts is a
private copy of the bytes that were checked, so a swap in between changes nothing. If it is
no longer the same, an update included, it gets nothing. `annex secrets` and the panel say
what changed. Look at it, and store the secret again to list it as it is now.

A script is checked itself, not the interpreter or the files it loads. Those lie in places
no agent can write while a secret is stored.

## The shield

While a secret is stored, everything an agent starts runs behind it, in every chat, task and
scheduled job, `annex-chat` and `annex-code` included: commands, training runs, other coding
agents, MCP servers and the browser. Work nobody watches runs in the full sandbox, as before,
with the same things hidden.

**Wherever a program starts.** `annex-chat` in some project folder, or a second core with another
data folder, does not have the configuration of the core that holds your secrets. So each core puts
its data folder on a list beside your own settings, in `~/.annex/secret-stores`, before it stores the
first secret, or when it starts and finds one. Every program reads the list again for each command.
All stores on it are hidden, and one stored secret in any of them turns the shield on. If the list
can't be written, nothing is stored.

**Hidden with or without the list:** `~/.annex` with the default data folder, the data folder and file
of the configuration in `AGENT_PLATFORM_CONFIG`, of `~/.annex/config.yaml` and of the service that
`annex install` set up, and a data folder where a core started in the same place, or from the same
code, would have it. In that last case it must be one: with a stored secret or its key, an owner token
or a core's lock file in it that your account made, or a folder that can't be looked into. A project's
own `data/` and `config.yaml` stay as they are.

**If the list can't be read**, or one entry of it, a store it names can't be hidden. So no command of an
agent starts, in any program, until it is repaired. The stores that can still be read there stay hidden,
and the core's own git goes on. The message names the file. As the owner, either

- run `annex secret repair`, with the core running and `server.auth: token`. It takes back the right to
  read the list, puts the stores it finds in the places above on it, and sets aside what stays
  unreadable. It names what was set aside: a store that only that entry named is **not** hidden until its
  own core has started once, so start every other core that keeps secrets before an agent works again.
  If the list is a link to a folder elsewhere, the link is set aside and the stores that can be read
  there are kept. An entry that can't be moved, because it belongs to another account for example, is
  named too, and the rest is repaired; no command runs until that entry is gone.
- or delete the file that is named, and start each core that keeps secrets once.

A configuration of your own that can't be read counts as "a secret is stored".

**Read-only:** the whole machine, your home folder included. A command can write in the job's
folder and in a private temporary folder, and nowhere else. `.git` in the job's folder is
read-only too. A folder that holds the core's own code is only to read, and no command runs in
a folder that holds your whole home folder.

**Not there at all:** the `secrets` folder, the rest of the data folder and `~/.annex` with the
owner token, the config file, the core's own process, the system's `/tmp` and `/run`, and in the
home folder everything but your own files (names without a dot) and the parts of build tools listed
below. That covers the sign-ins of git, ssh, the clouds, npm, Docker and the browsers, and those of a
tool nobody has thought of yet. A sign-in folder you moved with a setting such as `XDG_CONFIG_HOME`,
`CARGO_HOME` or `GH_CONFIG_DIR` is hidden where it is now. The core's port can be reached, but without a token it answers 401.

**The exceptions**, all in the home folder:

| What | Why | How |
|---|---|---|
| The packages and caches of build tools: their own folders in `.cache` (pip, uv, go-build and others), and the package parts of `.npm`, `.cargo`, `.gradle`, `.m2`, `.stack`, `.cabal`, `go/pkg` and pnpm's store | Builds read them and write new ones | Linux: a private copy, thrown away afterwards. macOS, or a system without overlays: an empty private folder for the tools that take one |
| What a tool writes in its own folder outside those parts, at its first run for example: `.dotnet`, `.nuget`, `.local/share/NuGet`, `.npm`, `.cargo`, `.conda`, `.m2`, `.bundle`, `.config/gh`, `.local/state/gh` and the like | The tool stops if it can't | Linux: an empty private folder, thrown away afterwards, also when you have none yet. macOS: only for the tools that take one, which `gh`, conda, Maven and Bundler do not get |
| Folders of build tools and language versions, such as `.nvm`, `.pyenv`, `.rustup`, `.sdkman`, `.local/bin` | Builds start from there | To read only |
| Files and folders without a dot, but not `snap`, `AppData` or `Library` | Your files; a job could read them before | To read only |
| A folder on your `PATH` that lies inside a hidden one, such as `.some-tool/bin` | Its programs run | To read only |

Only the named parts of a tool's folder are there, and in `.dotnet` the empty files that mark its first
run, known by the shape of their names (`8.0.404.dotnetFirstUseSentinel`). `.cargo/credentials.toml`, `.stack/config.yaml`,
`.cabal/config`, `.m2/settings.xml` or the private keys in `.dotnet/corefx` are not, nor is anything a tool
puts beside them later. In the folders that are shown whole, the places where a tool is known to keep a
sign-in are left out: `etc/npmrc` of a Node version, `pip.conf` of a virtual environment, cargo's
credentials under asdf, opam-publish's tokens and the browser profiles in Playwright's cache. The
full list is in `home-view.ts`; a build tool that misses a folder is added there.

**What the core runs itself** (git, `gh` for its token, Docker) starts from outside the home
folder and the project, with an environment made for it, and behind the same shield. Git reads
neither your own settings nor the system's, no hook, filter, pager or credential helper. `gh`
sees its own sign-in and nothing else, Docker its socket.

**What stops working** until the secrets are removed:

- Handing a task to Claude Code (`/delegate claude`): it needs its own sign-in.
- Pushing over ssh. Give the remote its https address.
- A proxy, certificate or `safe.directory` that only your own git settings hold, for the core's git.
- `sudo`, and an MCP server that writes outside a temporary folder or reads a sign-in from the
  home folder. Give it the key in its `env`.
- A job in a container whose folder holds a hidden one.
- A setting of a build tool that lies beside its sign-in, such as `.cargo/config.toml`, `.npmrc`,
  `.cabal/config` or `.config/pip`. Put it in the project.
- A program you start through a link into a hidden folder, or one that lies directly in a hidden
  folder that is itself on the `PATH`.

Each command also starts a little later: about 0.06 seconds with 20 files directly in the home
folder, 0.4 with 400.

An MCP server or browser that you let go on when you stored the first secret is started again behind
the shield before its next use. A command, a training run or another agent is not. The browser of a coding
job is closed at its next step instead, and the job goes on without it. On a Mac, and on Ubuntu with its
AppArmor rules, [Chrome can't start behind the shield at all](BROWSER.md).

A machine with no sandbox (Windows, or Linux without bubblewrap) can't store a secret, and if the
sandbox goes away later no command runs until it is back or the secrets are removed.

## What the core refuses

- Plain http, another host, another port, an address with a user name in it.
- A host whose name leads to a private address, even beside a public one. The name is
  looked up once and the request goes to the address that was checked.
- A redirect: it is shown to the agent, never followed.
- An answer that is packed, partial or over 1 MB, since the value could not be found
  in it.
- A header the agent writes over yours, or one that could change where the request
  goes.

- Anything sent to Annex, the shared network: a tool's input, a file for the sandbox or
  the desktop, or a step on it that holds a stored value. It is refused before you are asked.

## Hiding what comes back

A stored value is replaced by `[secret hidden: shop-api]` in everything the
agent, any model (yours included), the timeline and the logs get: also when it comes
back in base64, hex, URL or JSON form, or in part. The questions a scheduled job or a chat
on your phone puts to you in a chat app name it that way too. This is on top of the
[masking by shape](API.md#secrets-are-masked). A value you removed or replaced stays
hidden until the core restarts.

In [a job's browser](BROWSER.md) that covers the page the job reads, the questions, also on your
phone, and a page saved into the project. A picture can't be masked, so none is made of a page
that holds a stored value: not for the job, not as a saved file, and not in the live view of the task.
The whole page is looked through before and after the picture is taken, with its source, its frames,
its shadow roots, what its styles write and what its fields hold. If that takes over 10 seconds, or a
part can't be read, there is no picture either, and the job and the live view say why.

It covers what is written after you stored the secret. If the value was already in a
chat or a file, treat it as known and make a new one.

## Where it is kept

In `secrets/` in the data folder: `store.json`, encrypted with AES-256-GCM together
with its settings, so an edited host list does not open, and `key`. Both can be read
by the service's account only. No route gives a value back.

**The key lies beside the store.** Encryption helps when `store.json` alone gets out.
A copy of the whole data folder holds both, so a backup should leave out `secrets/key`. Keep the
key somewhere else if you want to open the copy again, or leave out all of `secrets/` and store
the values again.

## What it does not stop

- A program you listed can do what it likes with the value it was handed. If it changes
  the value in a way the core does not know before it prints it, that is not hidden.
  Pieces under 12 characters are not recognised.
- A host you listed gets the value. If it passes it on, that is out of the core's hands.
- Whatever an agent wrote before you stored the first secret is still there: a changed
  `~/.bashrc`, a program in `~/.local/bin`. The core runs neither, but you might. If agents
  worked on the machine before, look first.
- A project you run yourself runs what an agent wrote in it, with your rights. Read a change
  before you build it outside Annex.
- A picture of a page shows a value that stands only in another picture, a drawing (a canvas) or a video on it, or that
  the page writes in parts under 12 characters in another order than they are seen in. The same goes for a value split by
  spaces, over fields of one letter each, or over two frames.
- A value that a page shows and hides very fast can still get into a picture. The page is looked through before and after
  the picture, not at the moment it is taken: a page that did so every 40 ms got it in, in 17 of 99 tries.
- A program you let go on when you stored the first secret can read the store for as long as it runs.
- A program left in the background is only found on Linux, and only in the core's own service or
  container, in the session of a training run, or in the core's own session with the mark
  the core gives its commands. One that moved to a session of its own outside a service or container
  is not found, and on macOS the core knows only what it started and still holds. Restart the machine
  before you store the first secret if you are not sure.
- The core lists its own programs only. A command that `annex-chat`, `annex-code` or a second core
  started before the first secret was stored goes on without the shield. Close them first.
- A password you wrote into some other file of a tool's own program folder, such as `conf/settings.xml` of
  a Maven in `.sdkman`, can be read. Put it in the tool's settings in your home folder.
- The list of stores is kept for each home folder. A program started with another `HOME` does not
  know of a store that only the list names.
- Transcripts, logs and task files from before you stored a value stay on disk as they are. The
  value is masked in a chat you open and in what goes to a model, but an older task's timeline still
  shows it.
- A file in the project that is a hard link to one outside, as a pnpm store makes, is the same
  file: a command that changes it in the project changes both.
- Podman can't start inside the shield. It gets the cleaned environment and none of your
  settings, but it can see the home folder. Its containers see the job's folder only.
- On Linux before 6.12, or without `/usr/bin/perl`, a command in a chat can reach a desktop's
  sockets that have a name and no file, such as X11's. A server without a desktop has none.
- Anyone with the service's account, root, or access to Docker on the machine can read
  the value, in the store or in a container's environment.
- On macOS another program of the same account may be able to see the environment of a
  program that was handed a value.
- When the data folder's path is very long (the socket's whole path over 100 characters),
  a program can't use the socket. `secret_request` still works.
