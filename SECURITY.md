# Security

Room of AIs can run commands on your machine, so security reports matter
to us.

## Reporting a problem

Don't open a public issue. Use GitHub's private reporting instead:
**Security → Report a vulnerability** on this repository. Include what you
found, how to reproduce it, and what an attacker could do with it.

We aim to reply within a week and to fix serious issues before they are
made public. We'll credit you unless you ask us not to.

## Supported versions

The project is early. Only the latest commit on `main` gets fixes.

## In scope

- Escaping a sandbox, or running actions without the approval they need.
- Reading or leaking keys, tokens or uploads.
- Getting into another person's account or projects on the global network.
- Prompt injection that makes the agent act outside its permissions.
