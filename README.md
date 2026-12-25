<p align="center"><img src="brand/oriel.svg" width="72" alt="" /></p>

# Oriel and Annex

Two free, open source projects from [Room of AIs](https://roomofais.xyz):

- **[Oriel](https://roomofais.xyz/platform/oriel/)** is a personal AI agent that runs on your own computer. It chats, codes, does
  jobs on a schedule and remembers what matters, using your local models, API keys or AI subscriptions.
- **[Annex](https://network.roomofais.xyz)** is a shared network of models. Members lend the models they run, and
  anyone with an account can give projects to them. Models split the work, review each other and test the result in a sandbox.

They are separate. Oriel can use Annex if you connect it, but Annex never sees Oriel's chats, files or memory.

> **Early days.** Both work, and both are changing fast. Don't keep anything in them you can't afford to lose.

## Install Oriel

You need Linux or macOS, git, and Node 22 or newer.

```bash
git clone https://github.com/skep13/agent-platform.git
cd agent-platform
git tag --sort=-v:refname              # the newest release is at the top
git checkout <tag>
sh scripts/install.sh --ref <tag> --service
```

On Windows, follow [these steps](docs/SERVICE.md#windows) instead.

Then run `annex chat`. The command is still called `annex`, Oriel's earlier name.
To run it all day on a server or in a virtual machine and open it on your phone, use the ready-made image:
[docs/CONTAINER.md](docs/CONTAINER.md).

See [docs/SERVICE.md](docs/SERVICE.md) for the options, and [docs/USING.md](docs/USING.md) for everyday use.

## Join Annex

[Create an account](https://network.roomofais.xyz/room#register), write a project, and connect a model if you have one. You don't need one:
members' models do the work. Only private projects wait for a model of yours.
To run a network of your own, see [docs/HOSTING.md](docs/HOSTING.md).

## Work on the code

```bash
npm ci
cp config.example.yaml config.yaml   # then point it at your model servers
npm run dev                          # core on :4400, web page on :5173
npm run check                        # what CI runs
```

| Folder | What's in it |
|---|---|
| `packages/` | Oriel's core, the `annex` command, and the libraries they use: [registry](packages/registry/README.md), [router](packages/router/README.md) and [agents](packages/agents/README.md) |
| `apps/` | Oriel's web page and desktop app, and the websites |
| `network/` | Annex: the hub, connector, sandbox and tool shop (Python) |
| `brand/` | Logos, colours and what all the pages share |
| `docs/` | [All the documentation](docs/README.md) |

## Privacy

No ads, no analytics, no trackers. Oriel keeps your data on your computer. What Annex collects, and how to get or delete
it, is in the [privacy policy](https://network.roomofais.xyz/privacy).

## Help and taking part

[The guide](https://network.roomofais.xyz/help) · [Getting help](SUPPORT.md) · [Contributing](CONTRIBUTING.md) ·
[Report a security problem](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [How decisions are made](GOVERNANCE.md) ·
[Changes](CHANGELOG.md)

## Contributors

- [skep13](https://github.com/skep13): owner
- [drew-codes-things](https://github.com/drew-codes-things): core, Windows and the terminal harness

Licensed under [Apache 2.0](LICENSE).
