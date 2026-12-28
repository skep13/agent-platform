---
name: remote-machines
description: Work on another machine over SSH. Servers, home labs, containers, services, logs, restarts, updates, and changes that can't lock you out.
category: homelab
---
Use when the job is on another machine. People may be using it right now.

## Connect

- `ssh -o BatchMode=yes -o ConnectTimeout=8 HOST 'COMMAND'`. With BatchMode it fails at once and doesn't wait for a password you can't type. Hosts and names are in `~/.ssh/config`.
- One command with several parts costs one connection: `ssh HOST 'hostname; uptime; df -h /; free -h'`. Single quotes, so that it is worked out there and not here.
- For anything longer, write a script here and send it: `ssh HOST 'bash -s' < script.sh`.
- "Permission denied" or a changed host key: stop and tell the owner. Don't switch the check off.

## Look before you touch

1. Are you where you think? `hostname` first, every time.
2. What runs, and who needs it? `systemctl list-units --type=service --state=running`, `docker ps`, `ss -ltnp`.
3. What does it say? `systemctl status NAME`, `journalctl -u NAME -n 80 --no-pager`, `docker logs --tail 80 NAME`.
4. Common causes: the disk is full (`df -h`, `df -i`), no memory left (`free -h`, `journalctl -k | grep -i oom`), the port is taken, the certificate ran out, the clock is wrong.

## Change

1. Copy what you will edit: `cp -a app.conf app.conf.before-2026-04-03`.
2. Test the settings before a restart: `nginx -t`, `sshd -t`, `docker compose config -q`, `visudo -c`.
3. Prefer `reload` to `restart`, and one service to the whole machine.
4. Look again afterwards: is it active, does the log say anything new, does it answer? `curl -sS -o /dev/null -w '%{http_code}\n' http://localhost:PORT/`
5. If it is worse, put the copy back. Then think.

**Don't lock yourself out.** With a firewall, the network or SSH itself: keep your connection open, set something that undoes the change by itself in five minutes, make the change, connect a second time, and only then cancel the undo.

## Ask first

Restarting the machine, updates that restart services, deleting data, volumes or containers, opening a port to the internet, changing who may sign in. `docker compose down -v` and `docker system prune --volumes` delete data for good.

## Long jobs

`ssh HOST 'nohup ./job.sh > job.log 2>&1 & echo $!'`, then look at the log now and then. A job tied to your connection dies with it.

Never print keys or passwords from settings files: name the setting, not its value. Report what was wrong, what you changed and where, where the copy is, and what you saw working at the end.
