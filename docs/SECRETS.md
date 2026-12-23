# Secrets the agent never sees

Some work needs a key: a request to a service, a program that signs in. You can
store that key under a name and say who may use it and where. The agent sees the
name, never the value. The value is added outside its sandbox.

Nothing changes until you store one: no agent gets the tools below, and no command
runs differently.

## Store one

In the web app: **More → Secrets**, or type `/secrets` in a chat. In the terminal:

```sh
annex secret set shop-api --hosts api.example.com --projects shop
annex secret set github --programs gh --env GH_TOKEN --projects shop
annex secrets
annex secret remove shop-api
```

The terminal asks for the value without showing it, or reads it from a pipe. It is
never an option: that would stay in the shell's history. Only the owner token can
store, list or remove secrets, and a value is not taken over plain http from another
machine, a private network such as Tailscale included. Use the https address
([REMOTE.md](REMOTE.md)) or the server itself.

| Setting | Meaning |
|---|---|
| `--hosts` | Where it may be sent. Full public names, over https only. Another port is written out: `api.example.com:8443` |
| `--header` | The header that carries it. Default `Authorization: Bearer {secret}` |
| `--programs`, `--env` | Programs that may be handed it, and the variable they read it from |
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
  that has it anyway. A program that lies in the job's own folder does not get it.
- Any other program gets no value and no network. It gets a socket, named in
  `ANNEX_SECRET_PROXY`: it speaks plain http to that socket, for example
  `curl --unix-socket "$ANNEX_SECRET_PROXY" http://api.example.com/v1/me` inside a
  script, and the core sends each request on over https with the secret added.
- Shells, interpreters, `git`, `curl` and others that run or print whatever they are
  given can't be listed as programs. List hosts for those.

**You are asked every time**, for each request and each hand-over, and the question
shows the address, headers and body, or the program and its path. Only the owner can
answer, and the answer is never remembered. A scheduled job at *read* gets no secret,
at *ask* it asks, and at *full* it does not ask: that is what *full* means, so think
twice before you list such a job.

Never usable: in a plan-mode chat, in a task that is `read-only` or
`workspace-write`, in a locked project, in work you allowed to use a cloud model
once, and with `server.auth: off`, where the core can't tell you from an agent.

Each use is on the timeline and in the action log, by name.

## What the core refuses

- Plain http, another host, another port, an address with a user name in it.
- A host whose name leads to a private address, even beside a public one. The name is
  looked up once and the request goes to the address that was checked.
- A redirect: it is shown to the agent, never followed.
- An answer that is packed, partial or over 1 MB, since the value could not be found
  in it.
- A header the agent writes over yours, or one that could change where the request
  goes.

## Hiding what comes back

A stored value is replaced by `[secret hidden: shop-api]` in everything the
agent, any model (yours included), the timeline and the logs get: also when it comes
back in base64, hex, URL or JSON form, or in part. This is on top of the
[masking by shape](API.md#secrets-are-masked). A value you removed or replaced stays
hidden until the core restarts.

It covers what is written after you stored the secret. If the value was already in a
chat or a file, treat it as known and make a new one.

## Where it is kept

In `secrets/` in the data folder: `store.json`, encrypted with AES-256-GCM together
with its settings, so an edited host list does not open, and `key`. Both can be read
by the service's account only. No route gives a value back.

**The key lies beside the store.** Encryption helps when `store.json` alone gets out.
A copy of the whole data folder holds both, so leave `secrets/key` out of backups, or
leave out `secrets/` and store the values again.

While a secret is stored, commands an agent runs outside the full sandbox, git, training
runs and other coding agents run behind a shield: they can't see the `secrets` folder,
the core's own process or your sign-in to Annex. `sudo` does not work there. A machine
with no sandbox (Windows, or Linux without bubblewrap) can't store a secret, and if the
sandbox goes away later no command runs until it is back or the secrets are removed.

## What it does not stop

- A program you listed can do what it likes with the value it was handed. If it changes
  the value in a way the core does not know before it prints it, that is not hidden.
  Pieces under 12 characters are not recognised.
- A host you listed gets the value. If it passes it on, that is out of the core's hands.
- MCP servers you set up, and programs started before the first secret
  was stored, run as the service's account without the shield. Restart those programs.
- Anyone with the service's account, root, or access to Docker on the machine can read
  the value, in the store or in a container's environment.
- On macOS another program of the same account may be able to see the environment of a
  program that was handed a value.
- When the data folder's path is very long (the socket's whole path over 100 characters),
  a program can't use the socket. `secret_request` still works.
