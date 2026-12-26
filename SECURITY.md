# Security Policy

## Reporting a vulnerability

Do **not open a public issue** for a security problem.

1. **Preferred:** send a private report on GitHub, through the **Security** tab of the repository → **Report a vulnerability**.
2. **If you cannot use GitHub:** send an email to **security@axy.one**.

For the two methods, include this information:
- What the problem is, and what an attacker can do with it
- The steps that show the problem again, or a proof of concept
- The version (release tag or commit) that you tested.

## What tallybound protects, and what it cannot protect

tallybound encrypts each workspace on the devices of its members. The server keeps only ciphertext, and it sends only ciphertext to the devices. [`protocol.md`](./protocol.md) gives:
- The threat model
- What the server admin can see and do, also with the encryption
- The limits that we do not correct, but tell about in the doc.

In summary:
- **Protected:** a disk or a backup that a person steals, and an admin who reads or edits the database.
- **Not protected:** an admin who changes the code that the server sends. This limit is the same for all web apps that encrypt on the device.

## Supported versions

Only the most recent release gets the corrections. To update, run `docker compose pull && docker compose up -d`.
