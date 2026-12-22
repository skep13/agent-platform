# Test bench on an Alpine machine

The same bench the Raspberry Pi runs (see [../pi-boot](../pi-boot)), installed on a machine that
keeps its disk: a Proxmox container, a VM or a box of its own. It's what runs the AIs' code until
the Pi is set up, and it can stay as a second bench afterwards.

**Live now:** lab4 ct117 `bench` (moved from lab1 on 2026-12-16) (Alpine 3.24, unprivileged, nesting=1, 1 core, 768 MB), runner
name `lab1`. Its `bench.env` is at `/root/bench.env` in the container.

## Set up

1. On the hub: `hub.py add-runner NAME` prints the token.
2. A container on lab4, on the LAN bridge:
   ```bash
   pct create 117 local:vztmpl/alpine-3.24-default_20261105_amd64.tar.xz --hostname bench \
     --cores 1 --memory 768 --swap 256 --rootfs local-lvm:4 --unprivileged 1 --features nesting=1 \
     --net0 name=eth0,bridge=vmbr0,ip=dhcp --onboot 1 --start 1
   ```
   `nesting=1` is needed: bubblewrap mounts its own `/proc`.
3. In it, with `runner.py` and `deploy/bench/` copied in, and `bench.env` filled in from
   `../pi-boot/bench.env.example`:
   ```bash
   sh deploy/bench/alpine-bench.sh install /root/bench.env
   ```
   It installs the packages, the firewall (`/etc/nftables.nft`), the cgroup setup (`start.sh`) and the
   `bench-runner` OpenRC service, and starts it. `alpine-bench.sh status` shows the service and its log.

## The shared desktop

The same script makes a desktop instead of a test bench. Give the machine 2 cores and 3 GB, and add to `bench.env`:

```bash
DESKTOP=1
MEMORY_MB=1500
TIMEOUT=90
```

It installs Chromium, a virtual screen (Xvfb), a window manager and `desk.py`, and takes desktop sessions only.
Sessions have no network, but keep the machine itself away from anything private as well, since members' code
runs on it: a network of its own, with the home network and the host blocked, is best. A session can be checked
from `/desktop` with *Try it yourself*.

## What's different from the Pi

- It keeps its disk, so the projects' git history stays between restarts (in `/var/lib/bench`).
- No Tailscale: get in with `pct enter 117` on lab4.
- It shares lab4's kernel. Runs are sandboxed (bubblewrap inside an unprivileged container), but a
  kernel bug would reach lab4, where the hub also runs. The Pi is a machine of its own.

## Changing it

Copy in the new `runner.py` (or edit `/root/bench.env`) and run `alpine-bench.sh install` again.
