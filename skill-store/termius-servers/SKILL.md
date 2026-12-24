---
name: termius-servers
description: List your SSH servers, run a command on one, and keep the list the same in Termius.
category: homelab
---
Use when the owner wants something checked or done on one of their own servers, or wants their servers in Termius.

Termius has no way for other programs to drive it. Both use the same servers through `~/.ssh/config`, which Termius can import.

1. List the servers: `awk 'tolower($1)=="host"{for(i=2;i<=NF;i++) if($i !~ /[*?!]/) print $i}' ~/.ssh/config`
2. See how one is reached: `ssh -G <server> | grep -E '^(hostname|user|port|proxyjump) '`
3. Run one command: `ssh -o BatchMode=yes -o ConnectTimeout=8 <server> '<command>'`. BatchMode makes it fail instead of asking for a password. Never ask for, type or save a password.
4. Look first (`uptime`, `df -h`, `systemctl --failed`). Before anything that changes the server, say what it will do and on which server, and wait for a yes. Never run one change on several servers at once.
5. If it says `Host key verification failed`, stop and tell the owner. Never turn off host key checking.
6. To add a server, show the owner this for `~/.ssh/config`, and add it only when they agree:
   ```
   Host <name>
     HostName <address>
     User <user>
   ```
7. To have the servers in Termius on a computer: Hosts, the arrow beside New Host, Import, then `~/.ssh`. Tick the hosts. Leave the keys unticked unless the owner wants Termius to hold them too. It turns a jump host into a host chain and ignores `ProxyCommand`. Servers added only in Termius don't show here.
