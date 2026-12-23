# Reaching the core from elsewhere

`annex setup` puts the core on the internet through a
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/),
so the web app, the terminal client and the phone reach it without opening a
port on your router. Run it on the machine the core runs on, with the owner
token.

## Before anything is exposed

`annex setup` refuses unless both are true:

- `server.auth` is `token` (the default). Everything that comes through a
  tunnel arrives as a forwarded request from this machine. With auth off,
  anyone who had the address would act as the owner, and the core refuses
  forwarded requests in that mode anyway, so the tunnel would not work.
- You hold the owner token (it checks with `GET /api/tokens`, which only the
  owner may call). A named token is not enough.

It also refuses when `--server` is not this machine, since the tunnel points
at `127.0.0.1` and the core's port.

## cloudflared

`annex setup` looks for `cloudflared` on `PATH` and never downloads it. When
it is missing it prints Cloudflare's own install steps:

- macOS: `brew install cloudflared`
- Windows: `winget install --id Cloudflare.cloudflared`
- Debian and Ubuntu: Cloudflare's package repository, https://pkg.cloudflare.com/
- Everything else: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/

With no option, `annex setup` runs the checks, prints the cloudflared version
and shows the command below.

There is no quick try-out tunnel: its random `trycloudflare.com` name is not
known in advance and changes every run, so the core, which answers only host
names in `server.allowedHosts`, would refuse it; and a public address nobody
chose is a poor default.

## A named tunnel on your own domain

```sh
annex setup --tunnel home --hostname annex.example.com
```

(without `--hostname` it asks for the name) first adds the host name to
`server.allowedHosts` in the core's config file and shows the change, for
example `server.allowedHosts in /srv/annex/config.yaml: [] -> [annex.example.com]`.
The core refuses `/api` requests for any host name not listed there, and
everything through the tunnel carries the public name. The running core
accepts the name at once; the file keeps it for the next start. The change
goes through the owner-only `POST /api/server/allowed-hosts`, which takes
requests only from this machine at a loopback address, never through a tunnel.
A core started with no config file cannot be changed this way; make one with
`server.allowedHosts` and restart it.

It then writes the ingress config to `$XDG_CONFIG_HOME/annex/cloudflared.yml` (else
`~/.config/annex/cloudflared.yml`), mode 0600:

```yaml
tunnel: home
ingress:
  - hostname: annex.example.com
    service: http://127.0.0.1:4400
  - service: http_status:404
```

and prints the steps that need your Cloudflare account. Annex never runs
them:

1. `cloudflared tunnel login`
2. `cloudflared tunnel create home` (prints the credentials file; run
   `annex setup` again with `--credentials <that file>` to add it to the
   config)
3. `cloudflared tunnel route dns home annex.example.com`
4. `cloudflared tunnel --config <the config file> run home`

`--print` shows the config and the steps and changes nothing: neither the
ingress config nor `server.allowedHosts`.

## Share links

A [share link](API.md#share-links) opens wherever a name in `server.allowedHosts`
reaches the core. While that list is empty, a link opens only on the core's own
machine, and the app says so where you make one. A sign-in page you put in front of
the tunnel stands in front of share links too. Not yet tried through a real tunnel.

## Keeping it running

`--service` (with `--credentials`, so it can start) installs the tunnel the
same way `annex install` installs the core: a systemd user unit
`annex-tunnel.service` on Linux, a LaunchAgent `ai.annex.tunnel` on macOS,
both as your own user. It refuses to replace a file of that name it did not
make. Not on Windows yet.

To run the tunnel as a system service under its own account instead,
`annex setup` only prints the pointer: that needs sudo, so you follow
Cloudflare's guide to running cloudflared as a service yourself.
