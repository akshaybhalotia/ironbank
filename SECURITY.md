# Security Policy

## Reporting a vulnerability

Please **don't open a public issue** for security problems.

1. **Preferred:** report it privately on GitHub, through the repository's **Security** tab → **Report a vulnerability**.
2. **If you can't use GitHub:** email **security@axy.one**.

Either way, include:
- what the problem is and what an attacker could do with it;
- steps to reproduce, or a proof of concept;
- the version (release tag or commit) you tested.

## What ironbank protects, and what it can't

ironbank encrypts each workspace on its members' devices; the server stores and relays only ciphertext. The threat model, what the server admin can still see and do, and the limits we document instead of fixing are in [`protocol.md`](./protocol.md).

In short:
- **Protected:** a stolen disk or backup, and an admin reading or editing the database.
- **Not protected:** an admin who changes the code the server sends. This is true of every web app that encrypts on the device.

## Supported versions

Fixes go into the latest release only. Update with `docker compose pull && docker compose up -d`.
