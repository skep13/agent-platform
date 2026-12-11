# Reaching the core from elsewhere

`cteno setup` puts the core on the internet through a
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/),
so the web app, the terminal client and the phone reach it without opening a
port on your router. Run it on the machine the core runs on, with the owner
token.

## Before anything is exposed

`cteno setup` refuses unless both are true:

- `server.auth` is `token` (the default). Everything that comes through a
  tunnel arrives as a forwarded request from this machine. With auth off,
  anyone who had the address would act as the owner, and the core refuses
  forwarded requests in that mode anyway, so the tunnel would not work.
- You hold the owner token (it checks with `GET /api/tokens`, which only the
  owner may call). A named token is not enough.

It also refuses when `--server` is not this machine, since the tunnel points
at `127.0.0.1` and the core's port.

## cloudflared

`cteno setup` looks for `cloudflared` on `PATH` and never downloads it. When
it is missing it prints Cloudflare's own install steps:

- macOS: `brew install cloudflared`
- Windows: `winget install --id Cloudflare.cloudflared`
- Debian and Ubuntu: Cloudflare's package repository, https://pkg.cloudflare.com/
- Everything else: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/

With no option, `cteno setup` runs the checks, prints the cloudflared version
and shows the two ways below.

## A quick try-out tunnel

`cteno setup --quick` runs `cloudflared tunnel --url http://127.0.0.1:<port>`
in the foreground and shows its output, including the `trycloudflare.com`
address. It warns first, plainly, that the address is public: anyone who finds
it reaches the sign-in page, and only the owner token keeps them out. The
tunnel closes with Ctrl-C. Cloudflare offers these for trying out; use a named
tunnel to keep one.

## A named tunnel on your own domain

```sh
cteno setup --tunnel home --hostname cteno.example.com
```

writes the ingress config to `$XDG_CONFIG_HOME/cteno/cloudflared.yml` (else
`~/.config/cteno/cloudflared.yml`), mode 0600:

```yaml
tunnel: home
ingress:
  - hostname: cteno.example.com
    service: http://127.0.0.1:4400
  - service: http_status:404
```

and prints the steps that need your Cloudflare account. Cteno never runs
them:

1. `cloudflared tunnel login`
2. `cloudflared tunnel create home` (prints the credentials file; run
   `cteno setup` again with `--credentials <that file>` to add it to the
   config)
3. `cloudflared tunnel route dns home cteno.example.com`
4. `cloudflared tunnel --config <the config file> run home`

`--print` shows the config and the steps and writes nothing.

## Keeping it running

`--service` (with `--credentials`, so it can start) installs the tunnel the
same way `cteno install` installs the core: a systemd user unit
`cteno-tunnel.service` on Linux, a LaunchAgent `ai.cteno.tunnel` on macOS,
both as your own user. It refuses to replace a file of that name it did not
make. Not on Windows yet.

To run the tunnel as a system service under its own account instead,
`cteno setup` only prints the pointer: that needs sudo, so you follow
Cloudflare's guide to running cloudflared as a service yourself.
