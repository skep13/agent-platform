# Run Oriel all day in a container, and open it on your phone

For a server, a virtual machine, a NAS or an old laptop that stays on. Oriel runs in the background, starts again
after a restart, and you use it from a browser. The image is made for Intel/AMD and Arm (64-bit) machines.

You need Docker with Compose, and a model: one running on your network, or a service's key.

## Start it

```bash
mkdir oriel && cd oriel
curl -fsSLo compose.yaml https://raw.githubusercontent.com/skep13/agent-platform/main/docker/oriel.yaml
docker compose up -d
docker compose exec oriel cat /var/lib/annex/data/owner-token
```

Open http://localhost:4400 and paste the token. It is the key to your Oriel, so keep it to yourself.

On a machine with no screen, use Tailscale (below), or `ssh -L 4400:127.0.0.1:4400 you@server` from your computer.

## Connect a model

Open **Settings**, then **Models**, and add its address or key.

A model server on the same machine isn't at `localhost`, because the container has its own. Use
`http://host.docker.internal:11434` for Ollama. On Linux, Ollama answers only its own machine until you set
`OLLAMA_HOST` to the address of Docker's bridge (usually `172.17.0.1`); don't open it to the whole internet.

## Open it on your phone

With [Tailscale](https://tailscale.com) on the server and on your phone, only your own devices can reach it:

```bash
tailscale serve --bg 4400        # prints an address like https://my-server.my-tailnet.ts.net
echo "ORIEL_HOSTS=my-server.my-tailnet.ts.net" >> .env
docker compose up -d
```

Open that address on the phone, sign in with the token, then add it to the home screen: **Share**, then **Add to
Home Screen** on an iPhone, or **Install app** in Chrome on Android. The first time, Tailscale may ask you to turn on HTTPS
for your account. [PHONE.md](PHONE.md) says what the phone app does.

Don't publish the port straight to the internet or your home network: the token would travel unencrypted. For a public
address, use the Cloudflare tunnel in [REMOTE.md](REMOTE.md) and put its name in `ORIEL_HOSTS`.

## Settings

| In `.env` | What it does |
|---|---|
| `ORIEL_HOSTS` | Names you open it by besides `localhost`, split by commas |
| `ORIEL_PORT` | The port on this machine, 4400 unless you change it |
| `ORIEL_VERSION` | Stay on one version, such as `0.1.0`. Left out, you get the newest release |

## Update, back up, remove

```bash
docker compose pull && docker compose up -d      # update; the container does not update itself
docker compose stop                              # stop before a backup
docker run --rm -v oriel_oriel-data:/data -v "$PWD":/backup busybox tar czf /backup/oriel-backup.tgz -C /data .
docker compose up -d
docker compose down                              # remove it, keep your data
docker compose down -v                           # remove it and delete your data
```

The backup holds your chats, keys and token, so keep it somewhere private.

## What it can't do in a container

It sees none of your files unless you mount a folder, and it can't work on code without `git`, which the image leaves
out. For coding on your own projects, [install it](../README.md#install-oriel) on the machine itself.
[SERVICE.md](SERVICE.md#docker) has the details, and how to build the image yourself.
