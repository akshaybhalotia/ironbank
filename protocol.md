# Encryption and sync protocol

How ironbank keeps each workspace's data readable only by its members' devices, and how those devices stay in sync through a server that can't read what it relays.

**Status:** agreed in build step 1a; the server implements it (step 1b), and so does the app's engine (step 1c-1). Decisions and changes made while building are recorded in `build.md`, and protocol changes are also written here. Product decisions are in `prompt_enhancement.md` → `## Decisions`; this file turns the encryption and sync decisions there into a protocol and, where they didn't work as written, settles them (see [Decisions](#decisions)). `SECURITY.md` will hold the vulnerability-reporting policy and a short summary that links here.

## Contents

- [Decisions](#decisions)
- [Threat model](#threat-model)
- [What the server admin can still see and do](#what-the-server-admin-can-still-see-and-do)
- [Building blocks](#building-blocks)
- [Keys](#keys)
- [Signing up and signing in](#signing-up-and-signing-in)
- [Recovery](#recovery)
- [Devices](#devices)
- [The workspace log](#the-workspace-log)
- [Snapshots](#snapshots)
- [Key rotation](#key-rotation)
- [Recurring entries released by the server](#recurring-entries-released-by-the-server)
- [Push notifications](#push-notifications)
- [Writing across two workspaces](#writing-across-two-workspaces)
- [Sessions and sensitive actions](#sessions-and-sensitive-actions)
- [Limits we document instead of fixing](#limits-we-document-instead-of-fixing)
- [To verify during the build](#to-verify-during-the-build)

---

## Decisions

Writing the protocol out showed that some decisions in `prompt_enhancement.md` don't work as written, and left a few gaps. These were settled during step 1a. **Where this file and `prompt_enhancement.md` differ, this file wins.**

### D1. An admin who edits the database can't read a workspace

Devices don't take the server's word for who is who. Otherwise one inserted row would be enough: the admin adds their own public key as a "member" or "device", and the next honest device wraps the workspace key for it. Three mechanisms prevent this:
- **Invite links** carry a secret, and the hash of the workspace's first entry, in the part of the URL the server never receives (the `#` fragment).
- **New devices** are approved by scanning a QR code from an existing device, or by typing a 24-character code.
- **Membership, role and device changes** are signed control entries in each workspace's log. Every device checks them from the workspace's creation onwards.

*Not chosen:* trusting the server's list of members and keys. That would have shrunk the promise to "an admin who only looks can't read".

### D2. Pay-from mirrors are written by the account owner's device

A member recording a household spend paid from another member's granted account doesn't hold that member's personal-workspace key.
- So the account owner's device writes the mirror into their personal workspace the next time it syncs the household.
- The mirror's entity ID is derived from the household entry's, so it's only ever applied once. It's keyed with the owner's UMK (see Writing across two workspaces), so the server can't link the two.
- Until then, the owner's personal books show the spend as "waiting to sync".

This replaces "the payer's device writes the entry with both workspaces' keys".

### D3. Member shares are written by each member's own device

Each member's device works out their share of the household's budget heads from the household data it can already read. It writes one share a month per currency into their personal workspace, on their Home head for that household and currency, with each of the household's heads and their part of it, and with derived entity IDs as in D2. (Changed 2026-12-18, step 3: the plan had a share of each household head.)

*Not chosen:* linked heads as a view only. They'd then be missing from the personal workspace's exports, console and history.

### D4. Push uses two layers of encryption

Web Push's own payload encryption needs P-256 keys, which libsodium doesn't support. So:
- Each user has a notification key pair. Its public half is in their device certificates; its private half sits on their devices, in the app's own storage, which the background worker can't open (changed 2026-12-18).
- The device writing a reminder or an alert seals the text to each recipient's notification public key with libsodium, and signs it with the sender's identity key. That works across members: one member's device can write another member's reminder.
- The server wraps that ciphertext in standard Web Push encryption and sends it.
- The background worker asks an open ironbank tab to open it and check who signed it, and shows the text; with no tab open, it shows a fixed text (Push notifications, "Signed").

The server and the push service only ever see ciphertext. libsodium stays the only crypto library.

### D5. After a rotation, the rotating device re-signs queued recurring entries

Queued entries have to be re-encrypted under the new key, which means re-signing them.
- The rotating device signs them as itself.
- Each entry keeps the recurring rule's ID and original author inside its encrypted content, so history still shows who set the rule up.

### D6. Sensitive actions need the password or a passkey again

Required within the last 5 minutes for:
- inviting someone, and approving a new device;
- revoking a device;
- viewing or replacing the recovery code;
- changing the password;
- removing a member, leaving a shared workspace (since 2026-12-14), or changing a role;
- rotating keys, unless a rotation is due (see [Key rotation](#key-rotation));
- deleting a workspace.

**Why:** a thief with an unlocked phone can't use the app's own screens to lock the owner out.

**What it isn't:** this is a check by the app and the server, not cryptography. The keys on an unlocked phone are usable without the password.

### D7. Revoking a device asks "lost or stolen?"

- **Yes:**
  - the user's keys are replaced, with a `replace-keys` entry signed by both the old and the new identity key;
  - every other device certificate the old key signed is revoked with it, except the reporting device's, so one planted with a stolen key doesn't survive. The user's other devices certify themselves again under the new key once they unlock (since 2026-12-20);
  - every workspace they're in is rotated, as when a member leaves.
- **No (just signing out):** nothing is rotated.

### D8. New members see the whole history

New members receive every past workspace key, so they can read the whole history, as existing members can.

*Not chosen:* "current state only". It would have needed a separate kind of snapshot without history, and the balances would still reveal totals.

### D9. Valid join requests are admitted automatically

Only an earner's device can pass on the workspace keys (D1). So a new member waits until an earner's device next opens ironbank.
- That device admits them automatically, with no confirmation step, because creating the invite already was the earner's decision.
- The invitee sees "Waiting to be let in", and the earners get a push with no details.
- A request made before the invite expires stays valid for 7 more days, unless the invite is cancelled first (see Inviting someone).

*Not chosen:* asking an earner to confirm each join. That would add one more check, and one more wait.

### Also agreed

- **Where the protocol lives:** in this file. `SECURITY.md` stays the standard "how to report a vulnerability" file and links here.
- **Argon2id:** 256 MiB and 3 passes, measured on phones before release (raised from 64 MiB on 2026-12-25), and raised per user later.
- **Recovery code:** 32 characters, in 8 groups of 4.
- **Invite links:** expire after 7 days and work once.
- **v1 limits:** the ones listed under [Limits we document instead of fixing](#limits-we-document-instead-of-fixing).

---

## Threat model

| | Threat | Protected? |
|---|---|---|
| T1 | A stolen server disk or leaked backup | **Yes.** The server holds only ciphertext, plus readable metadata (next section) |
| T2a | The admin *reads* the database, files or traffic | **Yes.** No content, no workspace names, no amounts |
| T2b | The admin *edits* the database (inserts a member or device, swaps a key, forges a change) | **Yes (D1)**, apart from choosing the order of entries and withholding them (T2c). Devices verify every key and signature |
| T2c | The admin *drops, delays, reorders or withholds* changes | **Partly** (see Limits). Gaps from one device are detected; a whole withheld branch is not |
| T3 | The admin changes the code the server sends | **No.** True of every web app with on-device encryption. Only native apps from a separate store would fix it |
| T4 | Someone on the network | **Yes:** HTTPS is required (only `localhost` is exempt) |
| T5 | A stolen, unlocked, signed-in phone | **Limited.** The device lock is the protection. With D6 and D7 the owner can contain the damage |
| T6 | A malicious member | **No.** Members can read their workspace by design. Devices reject invalid changes and the history keeps every edit, but a member can always leak what they can read |

---

## What the server admin can still see and do

**Can see:**
- usernames;
- which workspaces exist, who is in each, and each member's role and scopes;
- for every change: the workspace, row ID, author, device, entity type and action (for example "a spend was edited"), its size and when it happened;
- when reminders and recurring entries are due (not what they say);
- that one member alerted another, in which household, and when (not what about; since version 9);
- each user's devices: how many, their names, and when each was last seen;
- IP addresses and the times people are active;
- the number and size of encrypted blobs and snapshots.

**Can't see:** amounts, names of anything (workspaces, accounts, heads, people's notes), currencies, balances or splits.

**Can do:**
- Lock anyone out, or delete anything. It's their server.
- Reset someone's sign-in. That doesn't unlock their data: they still need a device or their recovery code.
- Withhold or delay sync (see Limits).
- Change the code the server sends (T3).

---

## Building blocks

Every primitive comes from libsodium (WebAssembly, sumo build). I checked that each function below is exported by `libsodium-wrappers-sumo` 0.8.4.

| Use | libsodium function | Algorithm |
|---|---|---|
| Password stretching | `crypto_pwhash` | Argon2id |
| Splitting one key into several | `crypto_kdf_derive_from_key` | BLAKE2b |
| Encrypting data | `crypto_aead_xchacha20poly1305_ietf_*` | XChaCha20-Poly1305 with associated data |
| Large blobs (snapshots, exports) | `crypto_secretstream_xchacha20poly1305_*` | Streamed XChaCha20-Poly1305 |
| Wrapping a key for someone's public key | `crypto_box_seal` / `crypto_box_seal_open` | X25519 + XSalsa20-Poly1305 |
| Signatures | `crypto_sign_seed_keypair` / `crypto_sign_detached` / `crypto_sign_verify_detached` | Ed25519 |
| Hashes, fingerprints, MACs | `crypto_generichash` | BLAKE2b, keyed when it's a MAC |

**Rules:**
- **Nonces are random:** 24 bytes for XChaCha20, which is large enough that random nonces never collide in practice.
- **Every signature and MAC starts with a domain label**, such as `ironbank/change/v1`, so a signature made for one purpose can never be reused for another.
- **Encodings:** bytes go over the network as base64url, and structured data as canonical CBOR (fixed field order, no floats).
- **Signed bytes are stored and checked exactly as sent.** Nothing is decoded and re-encoded before checking a signature.

### Byte layouts

`‖` means concatenation. Labels are ASCII. Hashes are BLAKE2b-256 unless noted.

| What | Bytes |
|---|---|
| Canonical CBOR | RFC 8949 §4.2.1 core deterministic encoding: map keys are text, sorted shortest first then bytewise; shortest-form integers, within ±(2⁵³ − 1) so JavaScript reads them exactly; no floats, tags, null or indefinite lengths. `v` is the integer 1, never `true`. IDs are 16-byte strings, times are integer milliseconds. Text lengths count characters (Unicode code points), and names and scopes must match their pattern exactly (no trailing newline) |
| Password split | `auth_key = kdf(stretched, 1, "ib_auth_")`, `password_key = kdf(stretched, 1, "ib_unlck")`, where `kdf` is `crypto_kdf_derive_from_key` |
| Derived record IDs | BLAKE2b with a 16-byte digest and no key (`crypto_generichash(16, input, null)`), which differs from a cut BLAKE2b-256 (corrected 2026-12-23, review A.8; the code was always this). Occurrence ID (version 17): input `rule_id ‖ "entry:" ‖ due` for the entry and `rule_id ‖ "due:" ‖ due` for the waiting record, `due` as `YYYY-MM-DD`. Statement ID (version 19): `card_id ‖ "statement:" ‖ date`. Draft head ID (version 20): `draft_id ‖ "draft_head:" ‖ head_id`. Pinned in `client/test/formats.test.ts`, checked against Python's `hashlib.blake2b(digest_size=16)` |
| Recovery key | `kdf(hash("ironbank/recovery/v1" ‖ code_bytes), 1, "ib_recov")`. The code's 32 characters decode to 20 bytes |
| Control entry | `body` (canonical CBOR with `v`, `type`, `workspace_id`, `signer`, `time`, and `prev` on everything but `create`), signed over `"ironbank/control/v1" ‖ body`. Its hash is `hash("ironbank/control-hash/v1" ‖ body)` |
| Data change | Signature over `"ironbank/change/v1" ‖ envelope ‖ nonce ‖ ciphertext`; the envelope is the AEAD's associated data |
| Pairing MAC | `hash("ironbank/pairing/v1" ‖ payload)` keyed with `hash("ironbank/pairing-key/v1" ‖ pairing_secret)`. The payload is the new device's exchange key, then the sealed UMK on the way back |
| Key replacement proof | The new identity key signs `"ironbank/replace-keys/v1" ‖ workspace_id ‖ old_identity_pk ‖ new_identity_pk ‖ new_exchange_pk` |
| Invite key | The Ed25519 key pair whose seed is `hash("ironbank/invite-key/v1" ‖ invite_secret)`. The `invite` entry carries only its public key, `invite_pk` |
| Join proof | The invite key signs `"ironbank/join/v1" ‖ workspace_id ‖ invite_id ‖ user_id ‖ identity_pk ‖ exchange_pk`, where `user_id` is the joiner's (the `join` entry's `member`), so a server can't list the request under another account (added 2026-12-14) |
| Key commitment | `hash("ironbank/key-commitment/v1" ‖ workspace_id ‖ epoch (4 bytes, big-endian) ‖ key)`, carried in `create` (epoch 0) and `rotate` |
| Snapshot | The uploading device signs `"ironbank/snapshot/v1" ‖ workspace_id ‖ seq (8 bytes, big-endian) ‖ epoch (4 bytes) ‖ hash(encrypted file)` |
| Sign-in device proof | A device the account already has signs `"ironbank/signin-device/v1" ‖ challenge (32 bytes) ‖ device_id (16 bytes) ‖ username (UTF-8)`; the challenge comes from `POST /salt`, lasts 10 minutes and works once (since 2026-12-23) |

### Formats only devices read

The server stores these as opaque bytes. Each box is `nonce (24 random bytes) ‖ XChaCha20-Poly1305(key, nonce, message, ad)`, with a versioned label in the associated data (`ad`), so a box made for one purpose never opens as another.

| What | Bytes |
|---|---|
| Locked master key (`umk_by_password`, `umk_by_recovery`) | box(`password_key` or the recovery key, UMK, ad = `"ironbank/umk-by-password/v1"` or `"ironbank/umk-by-recovery/v1"` ‖ user ID) |
| Key bundle (`private_bundle`) | box(UMK, canonical CBOR `{v: 1, identity_seed, exchange_sk, notify_sk, recovery_code}`, ad = `"ironbank/key-bundle/v1"` ‖ user ID). The identity key is kept as its 32-byte Ed25519 seed |
| Wrapped workspace key | `crypto_box_seal(key, member's exchange key)`, checked against the key commitment |
| Custom role name (`name_box` in `define-role`) | epoch (4 bytes) ‖ box(workspace key of that epoch, the name in UTF-8, ad = `"ironbank/role-name/v1"` ‖ workspace ID ‖ role ID) |
| Pairing hand-over (`sealed_umk`) | `crypto_box_seal(UMK, new device's exchange key)`, with the pairing MAC over it |
| Invite link | `https://<server>/join/<workspace-id>/<invite-id>#<secret>.<create-hash>`: IDs as UUIDs, the rest base64url |
| Pairing code | Shown as a QR code: `https://<server>/pair#<secret>.<exchange-key>`, base64url. Typed: the 15-byte secret as 24 Crockford base32 characters, in groups of 4 |
| Change payload | Canonical CBOR of the fields the change sets; `{}` for a delete. A change is judged by the content-rules version it carries, so every device gives it the same verdict whatever version its app knows. Version 1: `workspace` (entity ID = the workspace's ID; `name`, 1–60 characters, earners) and `profile` (entity ID = the member's user ID; `name`, 1–60 characters; see [Roles and scopes](#roles-and-scopes)). Version 2 adds the workspace's optional `currency` (its main currency), makes its `name` optional so a personal workspace's record can hold just its main currency, and adds `account` (earners): `name` (1–60 characters), `type` (`savings`, `current`, `card`, `cash`, `wallet`, `deposit`, `pf`, `mf`, or `own` with an optional `own_type` of 1–30 characters and `owed`, true or false), `currency` and `minor` (its decimal places, 0–3), both fixed at create, `opening` (a whole number of the smallest unit, signed as held, so a card owing ₹100.00 is −10000), `opened` (`YYYY-MM-DD`) and an optional `closed` (true or false). An account can be deleted under version 2. It can be closed only at a zero balance, and a closed account's balance can't change (`not_zero`); under version 2 its balance is its opening balance. A currency is three capital letters. Updating a fixed field is refused as `fixed_field`. Version 3 adds entries, each judged against the accounts as its place in the log finds them. `transfer` (earners and spenders): `from` and `to`, two different accounts' IDs (`same_account`); `amount`, a positive whole number in `from`'s currency; `amount_to`, in `to`'s currency, required when the two currencies differ and otherwise absent or 0 (0 clears it, since a field can't be removed: nothing is converted and no rate is stored); `date` (`YYYY-MM-DD`); and an optional `note` of up to 200 characters, empty to clear. `income` (earners): `account`, `amount` (positive), `kind` (`salary`, `interest`, `gain` or `other`), `whose` (a member's user ID, checked when it's set: `not_member`), `date` and `note`. An entry's accounts must exist (`no_account`) and be open (`account_closed`), and its date can't be before either account's `opened` (`before_start`); changing or deleting an entry on a closed account is refused too, since it would change a closed account's balance. Each check runs on the entry as the change leaves it, so moving one to another account is checked whole. These account rules hold whatever version a change carries, since only version 3 apps make entries: an account with live entries can't be deleted, and its `opened` can't move past its earliest entry (`has_entries`); closing needs its whole balance, the opening balance plus its live entries, at zero (`not_zero`). Version 4 adds reconciling (earners). `correction`: `account`, `amount` (any whole number but 0, signed as held), `date` and an optional `note`, all fixed: it's deleted, never changed, and counts as an entry for every rule above. `reconcile`: `account`, `date` (the statement's), `balance` (the bank's, signed as held) and `ticked`, a list of the entries' IDs that the statement showed, all fixed; it can't be deleted. Its account must exist and be open, its date can't be before the account's `opened`, and every ticked ID must be a live entry on that account (`bad_tick`). Devices save one only when the bank's balance equals the starting balance plus every entry ticked so far; whether an account still balances is worked out on read, never stored. Version 5 adds loans: account types `loan_taken` (owed, so its `opening` is negative) and `loan_given` (held), with `principal` (positive, the amount borrowed or lent, required on a loan), `lent_to` (1–60 characters, a loan given only), `first_emi` (`YYYY-MM-DD`, required once there are terms) and `terms`, a list of up to 100 sets of terms, empty for a loan with no schedule. Each set has `from` (the EMI it applies from: the first set's is 1, and each later one's is after the one before and within its EMIs), `rate` (ten-thousandths of a percent, so 9.00% is 90000), `rate_per` and `every_unit` (`d`, `w`, `m` or `y`), `every` (1–1000), `split` (`p`, in proportion with 365 days a year, or `c`, compounded, which also stores `period_rate`, the rate per EMI in trillionths, so every device rounds alike), `emi` (positive) and `emis` (1–36,500). A loan whose EMIs were added later can also store `emi_base` (positive) and `emi_base_on` (`YYYY-MM-DD`), always together: what was left on the day its EMIs were added, which they're worked out on in place of `principal`. These fields are refused on any other type (`bad_field`), and an account can't change to or from a loan type, nor between the two. The rules check shape and ranges only; the schedule, and what's left, are worked out on read. Version 6 adds a member's account a household can use. A member's `profile` (which only they write, whatever their role) can hold `accounts`: up to 100 entries of `id` (their personal account's ID), `name` (1–60 characters), `currency`, `minor`, `opened` (`YYYY-MM-DD`) and `stopped` (true or false), each ID once and not one of the household's own accounts or another member's (`bad_field`). An entry is never removed, and its `currency` and `minor` never change (`fixed_field`); its `opened` can't move past the household's first entry with it (`has_entries`). Entries name it like an account: it's closed once `stopped` is true or its owner isn't a member, and dates start from its `opened`. It takes transfers only, with one of the household's own accounts on the other side (`member_account`). `moved` (the owner's copy, in their personal workspace; see D2): `account`, `household` and `entry` (the household and its transfer), all fixed; `amount` (any whole number but 0, signed as held), `date`, `where` (the household's name), `other` (the household account on the other side) and `recorded_by` (a user ID), with an optional `recorded_by_name`. It counts as an entry on its account for every rule above |

**Written down now, built with their features:**
- **Snapshot file:** the workspace's local SQLite file, as `crypto_secretstream_xchacha20poly1305` under the current workspace key: the 24-byte header, then the file in 64 KiB pieces, the last tagged final. The first piece's associated data is `"ironbank/snapshot-file/v1" ‖ workspace ID ‖ seq (8 bytes) ‖ epoch (4 bytes)`.
- **Reminders and alerts:** `crypto_box_seal(canonical CBOR {v: 1, from, at, workspace, type, action, entity, sig}, recipient's notification key)`, `sig` as in Push notifications, "Signed". No text: the recipient's device writes the words (changed 2026-12-18, and in place 2026-12-20, before real data).

**The contract is in `spec/vectors/`:**
- **`wire-v1.json`** pins these bytes, from inputs to outputs, including the formats only devices read (`client_formats`, generated independently in Python).
- **`rules-v1.json`** pins the validity rules: sample logs, and the verdict for every entry.

The server and the client must both pass both files. A change to either file is a protocol change.

---

## Keys

| Key | What it is | Who holds it | Stored on the server as |
|---|---|---|---|
| **User master key** (UMK) | Random, 32 bytes. Unlocks everything else the user has | The user's devices | Two locked copies: one by the password key and one by the recovery key. Each device keeps its own copy locally |
| **User identity key** | Ed25519 key pair. Signs the user's device certificates and membership actions | Private half encrypted with the UMK | Public half in clear; private half encrypted |
| **User exchange key** | X25519 key pair. Workspace keys are wrapped to it | Private half encrypted with the UMK | Same as above |
| **Device signing key** | Ed25519 key pair, one per device. Signs every change the device makes | The device only | Public half, plus a certificate signed by the user identity key |
| **Device exchange key** | X25519 key pair, one per device. Used when approving a new device | The device only | Public half |
| **Workspace key** | Random, 32 bytes, with an epoch number that goes up on each rotation | Members' devices | One sealed copy per member per epoch, wrapped to that member's exchange key |
| **Notification key pair** | X25519, per user (D4) | Private half on the user's devices, where the app's background worker can read it | Public half in each `device` entry; private half encrypted with the UMK |
| **Password key** | Derived from the password (next section). Never stored | Computed on sign-in | Never |
| **Recovery key** | Derived from the recovery code. Never stored | Computed when the code is used | Never |

**Workspace keys are checked against a signed commitment.**
- A sealed box doesn't say who sealed it, so a key copy alone proves nothing: someone who edits the database could plant one.
- So `create` and every `rotate` carry a commitment to the key (see Byte layouts), signed with the entry.
- A device opening a key copy checks it against that commitment, and refuses it if it doesn't match.
- **The server also limits who stores copies:** only earners store copies for others, nobody replaces another person's existing copy, and each member may replace their own (after replacing their keys, D7). The one exception: the batch whose `join` lets a former member back in replaces their old copies.
- **And checks that none are missing:** a batch with a `join` gives the new member every epoch's key (D8), and a `rotate` gives every active member the new one (`keys_incomplete`).

**The recovery code is kept in the key bundle,** so any unlocked device can show it again, after a fresh password or passkey check (D6).

**Fingerprint:** BLAKE2b of a user's identity public key and exchange public key, shown as 8 groups of 4 digits. Members can compare fingerprints in person if they want to; D1 makes this optional rather than required.

---

## Signing up and signing in

### The password, split in two

1. **Get the salt.** The device asks the server for the user's salt and Argon2id settings. It refuses settings below the minimum (256 MiB, 3 passes, a 16-byte salt): a server that lowered them would get an `auth_key` cheap to guess from. It also refuses more than 1 GiB or 10 passes, which would hang the device (added 2026-12-14).
   - For a username that doesn't exist, the server answers with a made-up salt: a keyed hash of the username under a server secret.
   - Made-up answers look exactly like real ones and are the same every time, so the salt lookup doesn't reveal which usernames exist.
2. **Stretch the password.** `stretched = Argon2id(password, salt, settings)`, 32 bytes.
3. **Split it.** `crypto_kdf_derive_from_key` derives:
   - `auth_key`, with context `ib_auth_` (id 1), which is sent to the server to sign in;
   - `password_key`, with context `ib_unlck` (id 1), which never leaves the device and unlocks the UMK.
4. **The server stores a hash of `auth_key`**, using Django's Argon2 password hasher, and checks sign-ins against it. It never sees the password or `password_key`.

**Settings:** Argon2id with 256 MiB of memory and 3 passes, stored per user so they can be raised later. The minimum is the same, so a server cannot ask a device for less.
- Measured on 2026-12-25: about 0.9 s on a recent iPhone. Estimates for Android phones, from processor benchmarks, are about 2 s for mid-range phones and about 4–5 s for budget phones. 64 MiB took about 0.2 s on the same iPhone.
- The limit is the phone: the libsodium build's memory ceiling appears to be 1 GiB.
- A user's settings are upgraded the next time they sign in.

**Minimum strength** is checked on the device before sign-up: a strength estimator, plus a list of common passwords. The server can't check it, because it never sees the password.

**What this can't stop:** anyone who has the server's data can try guessing a password offline, at Argon2id's cost per guess. That's why both the minimum strength and Argon2id matter.

### Sign-up

1. **Generate keys and IDs.** The device creates the UMK, the user identity and exchange keys, its own device keys and the notification key pair. It also picks the user ID: it has to sign the personal workspace's `create` entry before the account exists.
2. **Lock the UMK** with `password_key`, and with the recovery key (from the recovery code, which is shown now and must be confirmed as saved).
3. **Upload:**
   - the username, salt and settings, and the `auth_key` (the server keeps only its hash);
   - the user's public keys, the encrypted private keys and the locked UMK copies;
   - the device's public keys, and its certificate signed by the identity key.
4. **Create the personal workspace:** post its `create` entry and this device's `device` entry (see The workspace log).

**Passkeys** are added after sign-up. They sign you in to the server but don't unlock data (no PRF in v1), so a passkey-only user unlocks with a device approval or the recovery code.

---

## Recovery

| Lost | Way back |
|---|---|
| This device | Sign in on another device and approve it (Devices), or use the password, or the recovery code |
| Password, but not devices | From a signed-in device: re-authenticate with a passkey if you have one, then set a new password (D6); or use the recovery code |
| Every device | Password, or the recovery code |
| Every device, the password and the recovery code | The personal workspace is gone. For shared workspaces, another member re-invites you as a new identity |
| Sign-in reset by the admin | The admin can let you sign in again, but your data stays locked until you use a device, your password or the recovery code |

**Recovery code:** 160 random bits, shown as 8 groups of 4 characters (Crockford base32; case, hyphens and spaces don't matter, and I, L and O read as 1, 1 and 0). It's high-entropy, so it's turned into a key by hashing and `crypto_kdf_derive_from_key` (context `ib_recov`) instead of Argon2id (see Byte layouts). libsodium contexts are exactly 8 bytes. Replacing it creates a new code, a new locked copy of the UMK and a new key bundle holding the new code; the server replaces both in one step.

**Unlocking with it:** the locked recovery copy is returned to any signed-in session of the user, since only the 160-bit code opens it. That's how a user with no device left (signed in with a passkey, or a sign-in reset) unlocks.

**Changing the password:**
1. The device derives a new `password_key` and `auth_key`.
2. It re-locks the UMK with the new key.
3. It uploads the new copy and the new `auth_key`. Both are replaced on the server in one step.

---

## Devices

### Adding a device

**With the password:** sign in. The new device derives `password_key`, unlocks the UMK, makes its own device keys and certifies them with the identity key. No other device is involved.

**With another device** (for passkey-only users, or to avoid typing the password):
1. **The new device makes its keys and a one-time 120-bit secret.** It shows:
   - a QR code containing the secret and its exchange public key;
   - for devices without a camera, the secret alone as a 24-character code (Crockford base32, in groups of 4).
2. **The new device registers.** It sends the server its exchange public key, with a MAC over that key keyed by the secret.
3. **An existing device confirms the key without trusting the server.**
   - **Scanning the QR code:** it reads the new device's public key directly.
   - **Typing the code:** it fetches the key from the server and checks the MAC with the typed secret.
   - The server never sees the secret and can't guess 120 bits, so it can't substitute a key of its own.
4. **The existing device sends the UMK.** It seals the UMK to that key and uploads it, with a MAC under the same secret.
5. **The new device opens the UMK.** It checks the MAC, opens the UMK, and certifies its own device keys with the identity key.

**Why not a 6-digit code:** a short code can be brute-forced offline by whoever relays the MAC, which is the server. So the typed fallback has to carry the whole secret.

### Device certificates

- **Contents:** a device certificate is a `device` control entry, signed by the user's identity key. It holds the device ID, its signing and exchange public keys, the user's notification public key and a name the user chose (for example "Work laptop").
- **Fanned out:** the user's device posts it into every workspace they belong to (see The workspace log).
- **Only for itself:** the server takes a `device` entry only from the device it certifies (its ID and keys must match the signed-in device's), and a change only from the device named in its envelope (since 2026-12-14). Without this, someone with an unlocked phone could certify a key of their own, queue changes signed with it, and have them released after the phone was reported lost (changed 2026-12-14). Devices don't check this: a lying server can still post such entries, as it can withhold or reorder them.
- **Revocation** is a `revoke-device` entry, posted the same way. Changes from that device are invalid after the point where it appears. The server also signs the device out when the entry lands, in case the device's own request to do so didn't get through.
- **After a key replacement (D7),** the user's other devices find that their keys no longer match the account's. They lock, and unlock again with the password, the recovery code or another device. The `replace-keys` entry revoked their certificates, so each then posts a `device` entry for itself again, signed by the new identity key, before its changes count (since 2026-12-20).
- **Listed from the logs:** Settings → Devices also lists any certificate of yours in a workspace's log that the server didn't list, so a server can't hide a device it certified with a stolen key. Reporting it lost revokes it (since 2026-12-20).

### Data on the device

- **What's stored:** the decrypted SQLite copy, the device keys and the unlocked UMK. They sit in the browser's private file system, protected by the device's own lock (round 2).
- **The optional app PIN or passkey prompt** only hides the app until you get past it. Your data isn't encrypted under it.
- **Signed out, expired or revoked:**
  - signing out wipes the copy;
  - a session that merely expired keeps it: signing in again carries on where it was;
  - a device revoked from another device hears so (`device_revoked`) on its next request, and wipes itself.
- **"Wiped" is best-effort.** A device that never comes online again keeps its copy.

### The device's own storage

- **Databases:** SQLite (its official WebAssembly build), through its private-file-system pool.
  - One database holds the device's account, keys, unsent changes ("the outbox"), its "needs attention" list, pending joins, a pairing while this device waits to be approved, and its notifications.
  - **Notifications** are kept on each device for 90 days, read or unread there. They're recorded from what the device applies above where its first sync of each workspace ended, so a new device starts empty and a copy read again from the start records nothing twice.
  - Each workspace has its own: its control entries, its keys, every change as decrypted (the history), and the current state of each entity, field by field.
  - `PRAGMA user_version` counts the schema steps applied, so a new step is a migration.
- **In memory instead:** workspaces where the member can't write (viewers, or a custom role with no scopes, keep no saved copy), and everything in a browser that refuses the private file system (Safari's private windows). Those devices rebuild from the log each time, and a private window signs out when closed.
- **One tab leads:** a Web Lock picks one tab per device to hold the databases and talk to the server, including live updates. Other tabs send it their calls, and the next tab takes over when it closes. Calls the old leader may have run before it closed are sent again only if running them twice is harmless; any other, such as an invite, is reported for the person to check and retry.

---

## The workspace log

Each workspace has **one log**, in one order. It holds two kinds of entries, numbered by the server with a single per-workspace sequence (`seq`):
- **Control entries** say who may do what: membership, roles, invites, key rotations, and members' device and key events. They're signed and readable, because the server needs them to enforce membership and scopes.
- **Data changes** are the workspace's content: spends, heads, accounts and so on. They're encrypted and signed.

**Why one log:** whether a change is valid depends on what came before it, such as whether its author was still a member or its device was still trusted. With a single order, "before" means the same thing on every device.

### Control entries

Every control entry is signed with an identity key, under the label `ironbank/control/v1`. It also carries the hash of the previous control entry, so the control entries form a chain inside the log.

| Entry | Contents | Signed by |
|---|---|---|
| `create` | Workspace ID, `kind` (`personal` or `household`), the creator's identity and exchange public keys, and the commitment to the first workspace key. The creator is the first earner | The creator |
| `invite` | Invite ID, offered role, expiry, and the invite key's public half (`invite_pk`). The secret it comes from is only in the link | An earner |
| `cancel-invite` | Invite ID | An earner |
| `join` | The new member's user ID, identity and exchange public keys, the invite ID, and the join proof: those signed with the invite key | The admitting earner |
| `role` | Member and their new role: a preset (`viewer`, `spender`, `earner`) or a custom role's ID | An earner |
| `define-role` | A custom role: its ID, its scopes (`entity:action`), and its name encrypted with the workspace key | An earner |
| `remove` / `leave` | Member | An earner, or the member themselves |
| `rotate` | The new epoch number and the commitment to its key. The new key, sealed to each member, is stored next to the entry | An earner |
| `device` | One of the member's device certificates: device ID, signing and exchange public keys, notification public key, name. Once per device ID (`duplicate_id`), except for a certificate a `replace-keys` revoked: the same device (same signing key) may certify again, under the new identity key | That member |
| `revoke-device` | Device ID, and whether it was reported lost or stolen | That member |
| `replace-keys` | The member's new identity and exchange public keys, signed by both the old and the new identity key (D7), and `keep`, the reporting device, one of theirs and current (`not_own_device`). Their other current certificates are revoked with it (since 2026-12-20) | That member |

**Fanning out:** a user's own events (`device`, `revoke-device`, `replace-keys`) are posted by their device into **every** workspace they belong to. A device's certificate must appear in a workspace's log before that device's changes there are valid.

**The server** checks the structure and that signers hold the required role, and refuses invalid entries.

**A personal workspace** takes viewers only. Its owner stays its earner and can't leave or be removed.

**Devices check every control entry from `create` onwards.** That covers the signatures, the signer's role at that point, and the proof on each `join`, against the `invite_pk` in its `invite`. The server checks the proof too, since it needs no secret.

**If the checks fail,** the workspace shows "can't verify this workspace; the server may have been tampered with" and stops applying changes.

**"At least one active earner"** is enforced in the same way: devices refuse any entry that would leave none, and so does the server.

### Inviting someone (D1)

1. **An earner creates the invite.** Their device makes a random 128-bit secret, derives the invite key from it, and posts an `invite` entry with only the key's public half. It then builds a link: `https://<server>/join/<workspace-id>/<invite-id>#<secret>.<create-hash>` (see [Formats only devices read](#formats-only-devices-read)).
   - `create-hash` is the hash of the workspace's `create` entry.
   - Browsers never send the part after `#` to the server.
   - The link is shared by any means, such as in person or by message.
2. **The invitee checks the workspace.** They open the link and sign in or sign up. Their device then:
   - fetches the workspace's control entries;
   - checks that they start from a `create` entry with the hash in the link, and that the chain is valid;
   - checks that it contains this `invite`.

   A workspace the server made up fails this check, so the invitee is never fooled.
3. **The invitee asks to join.** Their device derives the invite key from the secret in the link, signs its user ID and its identity and exchange public keys with it (the join proof), and posts a join request. The server checks the proof, so nobody without the link can take the invite's one request.
4. **An earner's device admits them automatically (D9).** The first earner's device to open ironbank after the request arrives does this without asking, since an earner already chose to invite this person by creating the link. Any earner's device can do it, since the check needs only the `invite` entry. That device:
   - checks the invite hasn't expired, allowing the 7 more days a request made in time stays valid;
   - checks the proof against `invite_pk`, which shows the keys came from someone holding the link, not from the server or a member;
   - posts the `join` entry, proof included, so the server and every device check it again;
   - seals the workspace keys to the new member's exchange key, for every past epoch (D8).

**While they wait:**
- **The invitee sees "Waiting to be let in".** It explains that the request has been sent and an earner's device needs to open ironbank to finish it. The invitee can close the app and come back.
- **The workspace's earners get a push with no details:** "Someone is waiting to join one of your workspaces." The server knows a request is waiting, but can't name the workspace or the person, since those are encrypted. The app shows the details once it's opened.
- **Join requests don't go stale.** A request made before the invite expires stays valid for 7 more days, so an earner who opens the app late doesn't break it. The exception is a cancelled invite (next).

**Only the link holds an invite's secret.** The log has just the invite key's public half, so reading the log, even with every workspace key, doesn't let anyone use an open invite. Whoever made or saw the link still can, so:
- **A `cancel-invite` cancels one.** Any earner can post it. (Until 2026-12-14 the member who made the invite could too, once no longer an earner; moving them off earner now cancels it first.) Cancelling only takes access away, so it needs no fresh password check (D6). An invite that was used or cancelled can't be cancelled again (`invite_unusable`). A lost link can't be shown again, since only the link holds the secret: cancel it and invite again.
- **These cancel every open invite:** a `remove`, a `leave`, a `role` that moves an earner to another role (since 2026-12-14), a `replace-keys`, and a `revoke-device` reported lost. Without this, a member who was removed or stopped being an earner, or whoever has a lost device or a stolen identity key, could use a link they had seen under a new account, and be admitted automatically (D9) with every key (D8), the new one included.
- **A rotation cancels nothing,** and inviting doesn't wait for a due one: no workspace key protects an invite.
- **Who's waiting is told:** the server marks waiting requests for a cancelled invite as void, so the invitee sees that it was cancelled. The link stops working.
- **Every device enforces it,** as a validity rule (`invite_unusable`), so an earner's device never admits anyone through a cancelled invite, whatever the server lists.

**Limits on the link:** whoever opens an unused link first takes the seat. Invites expire after 7 days and work once.

### Roles and scopes

- **Roles are sets of scopes.** A scope is an entity type and an action, for example `spend:edit`.
- **The server enforces scopes** on every data change, using the readable envelope.
- **Devices enforce them as well,** reading the author's role from the control entries before that change in the log. That's the check the server can't fake.
- **The presets:** `viewer` writes nothing but, since content rules version 25, `export:create`, the note that they made an export; `spender` may create, update and delete `spend`, `refund`, `transfer` and, since 2026-12-19, `emi`, and since 2026-12-20 create `import` and create and update `columns`, and since 2026-12-23 create, update and delete `view` and create `export`; `earner` may do everything (`*`), including undoing an import (`import:update`) and, since content rules version 26, using the SQL console (`console:create`), which a custom role may also be given.
- **Custom role names are content,** so they're encrypted. Their scope lists are readable, because the server needs them.
- **Display names:** each member sets their own, in each workspace, as a `profile` entity whose ID is their user ID. Every member may create and update their own, viewers included, and nobody else may, earners included; nobody deletes one. The server and devices both enforce this, as part of rule 2. Devices show the username the server reports only as a fallback, labelled as such, because the server could relabel usernames.

### Data changes

```
change = {
  envelope:   bytes   # canonical CBOR, readable by the server, signed and bound to the ciphertext
  ciphertext: bytes   # XChaCha20-Poly1305(workspace key[epoch], nonce, payload, ad = envelope)
  nonce:      24 bytes
  signature:  64 bytes  # Ed25519 by the device, over "ironbank/change/v1" ‖ envelope ‖ nonce ‖ ciphertext
}

envelope = {
  v:            1          # protocol version
  rules:        integer    # content-rules version the author's app applied
  change_id:    UUIDv7     # new for every change, kept if it's resent after a lost answer; the server refuses repeats
  workspace_id: UUID
  entity_type:  "spend" | "refund" | "head" | ...
  entity_id:    UUID       # the row; derived, not random, for recurring occurrences and cross-workspace mirrors
  action:       "create" | "update" | "delete" | "restore"   # restore: content rules version 15
  author:       user ID
  device_id:    UUID
  device_seq:   integer    # +1 for every change this device sends to this workspace; queued changes have none
  epoch:        integer    # which workspace key encrypted it
  seen_seq:     integer    # the highest seq the device had applied when it made the change
  client_time:  timestamp  # shown in history only; never used for ordering or validity
}

payload = canonical CBOR of the changed fields only, e.g. { "amount_minor": 184250, "head_id": "...", "note": "..." }
```

**Stored by the server** with each change, outside the signed bytes: `seq`, and the time it arrived. It also keeps the `entity_id` it read from the envelope, so it can tell who added an entry (see [Push notifications](#push-notifications)).

**Released recurring entries** are the changes with no `device_seq`; devices judge them as queued.

**Unsent changes** wait in the device's outbox, with the `seen_seq` and epoch of when they were made, and are signed when sent. A change the log already holds (its send's answer was lost) leaves the outbox without being sent again.

### Ordering and merging

- **Order:** devices apply entries in `seq` order. Device clocks are never used.
- **Merging edits:** "last write wins per field" means a field takes its value from the highest-`seq` valid change that set it.
- **Conflicts:** if two valid changes to one entity set overlapping fields, and neither author had seen the other (`seen_seq` lower than the other's `seq`), the entity is flagged for review, as decided.
- **Duplicates:** a valid `create` for an entity that already exists is ignored. This is how recurring occurrences and mirrors avoid being applied twice, without reusing change IDs.

### Validity: the same answer on every device

A data change is accepted only if all of these hold, judged by its position in the log:
1. **Device:** the device's `device` entry appears earlier in the log, with no `revoke-device` for it before this change. The signature checks out against that certificate.
2. **Author:** the author is a member at this point, and their role has a scope covering `entity_type:action`. The spender preset covers `debt` and `settle` from version 16; the earner's `*` covers everything. A `restore` needs the scope for `entity_type:create`: whoever may add a record may restore it, so roles have no restore scope.
3. **Epoch:** the epoch was current at `seen_seq`, or is the current one. This lets offline work done before a rotation still land.
4. **Content:** the change follows the content rules, such as entries that balance or an account that's still open, as they stand after every earlier valid entry.

**Why every device agrees:** each check depends only on earlier entries in the log, never on the device's clock or other local state.

**Content rules version 7 (2026-12-17)** adds the types `group`, `head` and `move`, which earners keep, and `spend` and `refund`, which spenders record too. A spend or refund carries `amount_head` when its account's and its head's currencies differ. The workspace's record gains `month_day`, set once: an update may add it while it's absent, and nothing changes it after; and `ratio`, which only grows, each entry a day and every member's share out of 10,000. The rules themselves are in `client/src/content.ts`.

**Version 7, changed in place (2026-12-18),** before any copy of the app ran it, for step 3's months:
- **A `head` gains `from`,** the day it was added on the adding device: required, and never changed. Its first month is the one that day falls in, so every device agrees on it whatever its own clock says, since `client_time` is never used for validity.
- **A target gains `refill`,** required for targets: yes when what's spent early is saved again, no when what's been put in counts. Other heads can't have it set to yes. Its month (`by`) must be the month it's added in, or a later one.
- **A target gains `choices`,** the answers when it's reached or its month passes short: a list that only grows, each change adding to the latest list, so of two answers sent at once the second is refused (`already_answered`). Each entry has `month` (the first day of the month it answers for) and `choice` (`pause`, `raise`, `stop`, `rest` or `more_time`); `raise` carries `target`, more than the last, and `more_time` carries `by`, later than the last, which `raise` may too. Earners may add choices to a head that's been used, the one change a used head takes besides its group. Whether a target is asked is worked out on each device from its own date; the rules check only the list.

**Content rules version 8 (2026-12-18)** adds step 3's income check:
- **The workspace's record gains `expected`,** expected income: a list of `{from, amount}`, `from` the first day of a month. It's set once, needing the month's day and the main currency first; a later version will add to the list. The main currency itself can't change once set (`already_set`).
- **`amount_main`,** an amount in the workspace's main currency, is added to a `head` (its amount, or a target's target), to a `move` with one end at "Not yet given to a budget head" (fixed, like the rest of a move), and to `income`. It's required when the head's or account's currency isn't the main one (`missing_field`) and refused when it is (`bad_field`); a move between two heads never has it.
- **A new type, `leftover`,** which earners keep: `month`, the first day of an ended month, and `account`, the account holding what was left of it. Both are fixed and it can't be deleted. The account must exist and be open (`no_account`, `account_closed`), and be in the main currency and not a card or a loan (`bad_field`). One per month: a second for the same month is refused (`already_answered`), so of two answers sent at once, the second is.

**Content rules version 9 (2026-12-18)** adds step 3's Home and its members (D2, D3):
- **A `head` of the new kind `home`,** your Home head, in your own books: `household` (the household's ID, fixed, and refused on any other kind), with its `currency` and `minor` fixed as on any head, a name and a group. It has nothing to plan: an amount, a target, shares and the rest are refused (`bad_field`), and it doesn't need the month's day. One per household and currency (`already_set`). It can't be deleted (`not_deletable`), and no head changes to or from this kind (`bad_field`).
- **A new type, `share`,** your share of a household's budget heads for one of its months, written by your own device into your books: `head` (your Home head) and `month` (the first day of the household's month), both fixed; `amount`; and `heads`, each of the household's budget heads by `name` with your part of it as `amount`, adding up to `amount` (`bad_field`); and optionally `amount_main`, its amount in your books' main currency when the head is in another, at the household's own rate (0: none). Its head must be a live Home head (`no_head`), and there's one per head and month (`already_set`). It's updated when the household's month changes, and its amount is that month's money for your Home head.
- **A member's account takes the household's `spend` and `refund`,** besides transfers (`member_account` before version 9).
- **The owner's copy, `moved`, gains** `kind` (`transfer`, `spend` or `refund`, fixed), `spent_on` (the household's budget head, for a spend or refund only), `head` (your Home head, which must be live: `no_head`) and `amount_head`, in that head's currency when it differs from the account's (required then, refused otherwise). A copy naming a head comes out of it, signed as held: money handed to the household lowers it, money coming back raises it.
- **A `head` with its own shares gains `reshared`:** a list of `{from, shares}` that only grows, as Home's ratio does, each `from` later than the last and than the head's own `from`, every member once (`bad_shares`). A used head takes it too, when members change.


**Content rules version 10 (2026-12-18)** adds step 3's long-term money: which accounts hold a long-term head's money. A long-term head is a yearly, every-few-years or target head. An account can hold one when it's the workspace's own (not a member's), in the head's currency, and neither a card, a loan nor anything owed. What an account holds for a head is worked out on every device from entries, never written:
- **A `transfer` gains `head`,** the long-term head it's for (live and long-term, else `no_head`). At least one side must be an account that can hold it (`bad_field`). It can be added to a transfer later, and changed, but not taken off. The side it goes into gains what it moves, if that account can hold the head. The side it leaves loses at most what that account holds for the head; the rest was money for the head not yet held anywhere. Devices apply entries by date, `held` first.
- **A `spend` or `refund` on a long-term head,** from an account that can hold it, takes what it holds for that head down or back up. It may go below nothing: the head then owes the account.
- **A new type, `held`,** what an account already had for a head before ironbank, which earners keep: `head`, `account` and `amount`, all fixed. It can be deleted and added again. One live per head and account (`already_set`); a random ID, so a deleted one can be added again. The account must exist, be open and be able to hold the head (`no_account`, `account_closed`, `bad_field`).
- **An account can't close while it holds, or is owed, anything for a head** (`holds_money`). A head can't be deleted, or become monthly, while a transfer or `held` names it (`head_used`).

**Content rules version 11 (2026-12-19)** adds step 3's EMIs. A new type, `emi`, which spenders record too: one entry, one amount, as the bank shows it.
- **Its fields:** `loan` (fixed) and `account`; `amount`, in both accounts' currency, which must be the same; `principal`, the part that lowers what's owed, no more than `amount`, the rest being interest; `due` (fixed), the day the EMI it pays fell due, required on a loan with a schedule and refused on one without (`missing_field`, `bad_field`), one live per loan and day (`already_set`); `date` and `note`.
- **Paid, on a loan taken:** `head`, a live budget head (`no_head`), with `amount_head` when its currency differs, as for a spend. The account loses `amount`, the loan's balance rises by `principal`, and the head loses `amount`. In Books' sum it counts as gone from the accounts, as the head counts it, so "Not yet given to a budget head" doesn't move.
- **Received, on a loan given:** no `head`; `whose`, a member (`missing_field`, `not_member`), and `amount_main` for the interest when the account isn't in the main currency and there is some. The account gains `amount`, the loan's balance falls by `principal`, and the interest is income.
- **The accounts:** `loan` must be a loan, and `account` one of the workspace's own, open, not a loan nor anything owed (`bad_field`); no member's account (`member_account`).
- **The device works the principal out** when it's recorded, from what's left before its day, and stores it; whoever records it may type the lender's instead. A change of terms later doesn't rewrite it.
- **Spenders' scopes gain `emi`,** and someone else changing or deleting your EMI alerts you, as for spends (`entry-changed`, `entry-deleted`).

**Content rules version 12 (2026-12-20)** adds step 3's import. The file is read on the device and never sent or kept; what's saved are its entries, sealed as usual.
- **`import`** (spenders too; not deletable): `accounts` (fixed), 1 to 100 of the workspace's own accounts, each once, live, open and not a loan (`no_account`, `account_closed`, `bad_field`); `rows` (fixed, positive), how many entries it saved; and `undone`, set once by undoing it (earners, `import:update`), how many of them that deleted, no more than `rows`. The file's name isn't kept (`bad_field`).
- **An entry it adds names it:** `spend`, `refund`, `transfer` and `income` gain `import` (fixed). On create, the import must exist and not be undone (`no_import`), and one of the entry's accounts must be among its accounts (`bad_field`).
- **An imported spend may wait for its budget head:** from version 12, a `spend` without `head` is valid only when it names an import (`missing_field` otherwise), and has no `amount_head` (`bad_field`). It counts in no head until one is given, an ordinary edit. A refund still needs one.
- **`columns`** (spenders too; not deletable): how an account's bank files are read, shared by every member's devices. `account` (fixed; live, not a loan; one record each, `already_set`), `amounts` (`two`, `signed` or `drcr`), `names` (a map of `date`, `out`, `in`, `amount`, `drcr` and `note` to the file's headings, 1–60 characters, holding exactly the date and the columns its `amounts` needs, a note optional: `missing_field`, `bad_field`), and `date_format` (`dmy`, `mdy` or `ymd`). Changed whole when the bank's file changes.
- **Sent in batches:** devices send an import's entries at most 500 a request, since the server takes bodies up to 5 MB. A batch that deletes several of someone's entries, such as undoing an import, alerts them once (`entry-deleted`), not once per entry.

**Content rules version 13 (2026-12-20)** adds step 3's stickers. Each is worked out on the device from what's recorded; none is stored.
- **The switch:** the `workspace` record gains `stickers` (true or false; absent means on), the user's, so it applies on all their devices. It's valid only on a personal workspace's record, the one without a name (`bad_field` on a household's).

**Content rules version 14 (2026-12-20)** comes from the third review.
- **`columns` gains `decimal`** (`dot` or `comma`, optional; absent means `dot`): how the account's bank files write amounts, "1,234.50" or "1.234,50".
- **Long-term money's holdings, same-day order:** what an account holds for a long-term head is folded in date order. From version 14, entries on the same day go in log order (each record's first accepted `create`); before, held amounts went first, then transfers, spends, refunds and EMIs. The fold is in `content.ts`, shared by every check that uses it.
- **A `leftover` names an account that owes nothing:** from version 14, an own-type account marked `owed` is refused (`bad_field`), as loans and cards already were.

**Content rules version 15 (2026-12-20)** adds restoring, step 4's first part.
- **A new action, `restore`:** a deleted record comes back as it was when deleted, its fields as last changed. It has no fields, except a budget head's, which carries one: `from`, a day later than its old one, normally the first day of the restorer's next month. The head starts again empty from that day's month, as a new one would (`missing_field` without it, `bad_field` for anything else or an earlier day). A `create` for a record that exists, deleted or not, is still accepted and ignored, since recurring occurrences and copies rely on it, so restoring needed its own action.
- **What can be restored:** `transfer`, `income`, `spend`, `refund`, `emi`, `head` and `group` (`not_restorable` otherwise, and before version 15). The record must exist and be deleted (`no_such_entity`, `not_deleted`).
- **Checked as if it were new:** its fields go through the type's create checks as they stand when the restore lands (a target's answers and later shares aside, which were checked when they came), so a target whose month is before its new first month, or a closed or deleted account, a deleted budget head or group, or a head's group that's gone refuses it, with that check's code. A head whose group was deleted too is restored after its group, in two changes.
- **What follows it:** a household entry's copy in a member's books, and a long-term head's holdings, are worked out from the entry, so they come back with it.

**Content rules version 16 (2026-12-20)** adds debts between members, step 4's second part. Nobody's books change by one; a settling by transfer is also an ordinary transfer.
- **A new type, `debt`:** `paid_by` paid for `paid_for`, who owes it: `amount` (more than zero), `currency` and `minor`, `date`, an optional `note`, `batch` (an ID the parts recorded together share; optional, fixed) and `recorded_by`. The two people are fixed and different (`same_member`), and on create both are current members (`not_member`); `recorded_by` is fixed, and on create is the change's author (`bad_field`). Its amount, date and note may change.
- **A new type, `settle`:** `paid_by` paid `paid_to` back: the same fields, with an optional fixed `transfer` in place of `batch`. Either person may have left. With a transfer, the transfer must be a live `transfer` (`no_transfer`) that moved the same amount from an account in the same currency (`bad_field`); devices record the transfer first.
- **The author counts:** content rules now see who wrote the change. Anyone whose role may add a `debt` records one between any two members. A `settle` is created or restored only by one of its two people or an earner, and a `debt` or `settle` is changed or deleted only by one of its two people, whoever recorded it, or an earner (`not_allowed`). A restore keeps the original `recorded_by`. Every device reads the same author from the signed envelope, so they still agree.
- **A transfer a live settling names** can't be deleted, and its accounts and amounts can't change (`settles_debt`), whatever version the change carries, since settlings exist only from version 16.
- **Restoring** covers `debt` and `settle` too.
- **Worked out on the device, never written:** what each pair owes in each currency. Debts and settlings go oldest first (date, then log order); each first clears what the other person still owes, oldest first, and the rest stays open; a debt nothing is left of is Settled.

**Content rules version 17 (2026-12-21)** adds recurring entries, step 4's third part.
- **A new type, `rule`:** what it posts (`kind`: spend, income, transfer or EMI, and `entry`, the entry's fields without its date), how often (`every` 1 to 999 `unit`s: days, weeks, months or years, from `start`; the 29th to 31st fall on a shorter month's last day, or `last_day` keeps to it), `weekends` (keep, the Friday before, or the Monday after), `ask` (waits for a yes), `tz` (when its day starts), optional `once` (one-offs by date: skipped, or with other amounts, day or note), `ends` (no date on or after it), `failed` (the date and code that stopped it) and `follows` (the rule it carries on from). What it posts and how often are fixed: a change from now on ends the rule and starts another that follows it. On create, `entry` must be a valid new entry of its kind dated `start`. An EMI rule asks first, follows its loan's schedule rather than every and unit, and names only the loan, account, budget head, whose and note.
- **Who:** the control rules let `rule` and `due` through for anyone whose role may add a spend, income, transfer or EMI (a mirror of the server's check); the content rules then refuse an author whose role may not add the rule's kind (`not_allowed`).
- **An occurrence** is an entry carrying `rule` and `rule_due` (the date before any weekend move), both fixed. On create its ID must be the one derived from the two (`wrong_entity_id`); its rule must be live (`no_rule`) and make that date (`not_due`) without it being skipped (`skipped`); and its fields must be exactly what the rule posts that day, with that date's one-off (`not_as_rule`). For a rule that asks first, the fields are whatever was confirmed, once its `due` exists and isn't skipped, or on the rule's first date. An EMI's `due` equals its `rule_due`.
- **A new type, `due`:** `rule` and `rule_due`, fixed, under the ID derived from the two with its own tag; only for a rule that asks first and makes that date. `skipped` may be set, never unset. Not deletable.
- **IDs** are the first 16 bytes of BLAKE2b over the rule's ID and "entry:" or "due:" with the date, so two copies of an occurrence are one record, the second ignored.
- **Restoring** covers `rule` too.

**Content rules version 18 (2026-12-21)** adds reminders, step 4's fourth part: two fields on a personal workspace's own record, refused on a household's (`bad_field`), as the stickers switch is. `remind_at` is the time reminders come, "HH:MM". `remind_off` lists the kinds turned off, each once: `waiting`, `day_before` and `emi`. Cards' due dates come with their own version.

**Content rules version 19 (2026-12-21)** adds cards' dates, step 4's last part.

- **A card's days:** `statement_day` and `due_day` on an account, each 1 to 31, both or neither (`missing_field`), only on a card (`bad_field`). A day a month lacks is its last day. A statement is due on the first due day after its statement date, in the same month or the next.
- **A statement record** (`statement`) for a card with days: `account` and `date` (fixed) and `minimum` (the minimum due typed from it; 0 for none). Its ID is derived from the card and the date (`statement ID` under Byte layouts), so there's one per statement however many devices type it. The date must be the card's statement date in its month (`not_due`), and the ID must match (`wrong_entity_id`). It can't be deleted. In a household, whoever may record transfers may write one, as the control rules say.
- **What a statement owed, what's been paid and what's left** are worked out from the log, never stored: owed is the card's balance at the end of the statement date, paid is the transfers into it dated after that, and left is the difference.
- **Reminders:** `remind_off` may also list `card` from this version.

**Content rules version 20 (2026-12-22)** adds budget models and drafts, step 5's first part. Every change to the budget's money goes through a draft; making one live saves the whole budget from its month.

- **A draft** (`draft`): `month` (a month's first day, by the workspace's month's day; `bad_field` otherwise), `reason`, `base` (the model it was planned from, if any), and optional `expected` (0: as live) and `ratio` (shares; []: as live). `live` is set once it's made live; after that it can't change (`already_set`) or be deleted (`not_deletable`).
- **A draft's budget head** (`draft_head`): `draft` and `head` (fixed; not a Home head: `no_head`), under an ID derived from both (`draft head ID` under Byte layouts; `wrong_entity_id`), with any of `amount`, `every`, `target`, `by`, `shares`, `amount_main`, `note` and `answer` (a target's answer: `choice`, with `target` and `by` as a head's choices have them; {} for none).
- **A model** (`model`): `from`, `reason`, `draft`, `base`, `heads` (each budget head by its ID in hex, with what it gets from then, a changed one's note and answer), `ratio`, `expected` and `changed` (the heads it changed, and `expected` or `ratio`), all fixed; never deleted. A month reads the latest model from on or before its start, or, before the first, the records' own fields.
- **Who:** the control rules let all three through for anyone whose role may update a budget head (a mirror of the server's check).
- **A used budget head's name** may change, as its group could.

**Content rules version 21 (2026-12-22)** adds merging, splitting, pausing and closing budget heads, step 5's second part, as more that a draft's or model's head may say.

- **`stop`:** `how` is `merge`, `split` or `close`. A merge or split has `into`: heads with their `part` (1 to 10,000, adding up to 10,000; a merge names one). Each must be a live budget head, not a Home head, not the head itself (`no_head`), in its currency (`bad_field`). {} is none, in a draft.
- **`paused`:** true or false; carried into later models like an amount.
- **Worked out on the device, never written:** a head that stops has no months from its model's month; what it had then carries into the heads named, by their parts; its entries dated from then count in the first one named, or, closed, need a head. A close whose head isn't at zero on its month's first day doesn't happen.

**Content rules version 22 (2026-12-22)** adds what-if scenarios, step 5's third part: a `scenario` record, for earners only, like a draft.

- **Fields:** `name` (text), `income` (a count, in the main currency), `places`: up to 60, each exactly one of `head`, `group` or `account` (a reference) with exactly one of `amount` (a count), `part` (1 to 10,000 of the income) or `rest` (true).
- **Checks:** each place once, `rest` at most once; a head must be live and not a Home head (`no_head`), a group live (`no_group`), an account live (`no_account`).
- **Deletable;** never shown in the Log. The projection is worked out on the device from the models and a draft; nothing is written for it.

**Content rules version 23 (2026-12-22)** lets the month's day change, step 5's fourth part, with two more fields on the workspace's record. Both need `month_day` set first (`missing_field`).

- **`days`:** up to 120 of {`from`: "YYYY-MM", the first month it's for; and `day` (1 to 31) or `rule`: "last_working"}, oldest first. The last working day is the last Monday to Friday of the month before the one it starts.
- **`early`:** up to 400 of {`month`: "YYYY-MM"; `on`: a date}, oldest first: that month starts on `on`, up to 7 days before its planned start.
- **Checks:** around each change and early start, each month starts after the one before (`bad_field`). Which months haven't started yet is checked on the device that writes it.

**Content rules version 24 (2026-12-23)** adds tags, a spend's and a transfer's main-currency amount, and saved views, step 6's second part. The spender preset gains `view:create`, `view:update` and `view:delete`, on the server and every device.

- **`tags`** on `spend`, `refund`, `transfer` and `income`: up to 30, each once, each up to 50 characters of lower-case letters (any script) and digits, in words joined by single hyphens. `[]` takes them all off. A recurring rule's entry may carry them, so each entry it makes does.
- **A spend's or refund's `amount_main`:** required when its account isn't in the workspace's main currency, and otherwise absent or 0. When its budget head is in the main currency, it equals `amount_head`. Checked on a new one, and on a change to its `account`, `head`, `amount_head` or `amount_main`; not on a restore, a recurring rule's entry (its rule was checked when it was made), an import's entry, or an imported spend given its first head. One without it is left out of main-currency sums, and counted.
- **A transfer's `amount_main`:** required when neither side is in the main currency, and otherwise absent or 0. Checked as a spend's is, on `from`, `to` and `amount_main`.
- **An import's `columns`** may name a `tags` column.
- **`view`:** `name` (1–60 characters), `path` (the page: `/`, `/analytics/wide`, `/analytics/over`, `/analytics/pivot`, `/analytics/trends` or `/analytics/trends/` and an ID), `query` (its settings, the page's query string, up to 2,000 characters), `who` (`me`, `all`, `roles` or `members`), `roles` (up to 50 presets or custom roles' IDs, only with `roles`), `members` (up to 200 members' user IDs, only with `members`: `not_member`), and `made_by`, the author's user ID (`bad_field`), fixed. Its maker changes or deletes it; any earner one shared with others; nobody else (`not_allowed`). Every member's device holds every view, and shows each to those it names.

**Content rules version 25 (2026-12-23)** adds exports and the monthly reminder, step 6's third part. Every preset gains `export:create`, viewers too, on the server and every device.

- **`export`:** `kind` (`csv`, `json` or `db`), `day` (`YYYY-MM-DD`) and `made_by`, the author's user ID (`bad_field`), all fixed; never deleted. Written when someone exports the whole workspace on their device; the file itself never leaves it. One made on or after a month's first day ends that month's reminder for every earner.
- **On your personal workspace's record** (only there: `bad_field`): `my_exports`, up to 400 of {`workspace`, `kind`, `day`}, your own exports of any workspace, newest last; `export_remind`, up to 1,000 of {`workspace`, and `until` (a time in milliseconds) or `off`: true}, each workspace once; `my_auto_export`, up to 1,000 of {`workspace`, `every`, `to`}, each workspace once. `remind_off` may hold `export`, which turns the reminder off for every workspace.
- **On a workspace's record:** `auto_export`, {`every`: `off`, `week` or `month`; `to`: `download`, `folder` or `bucket`}, kept for automated exports in a later version; nothing runs them yet.

**Content rules version 26 (2026-12-23)** adds the SQL console, step 6's fourth part. The scope `console:create` lets a member use the console; earners have it (`*`), and a custom role may be given it. Nothing written to the console's copy ever reaches the server: it's made and run on the device.

- **`view` on the console's page:** `path` may be `/analytics/sql`, a saved query, its SQL in `query`, up to 8,000 characters (other views keep 2,000: `bad_field`); `vars`, up to 20 of {`name` (lower-case letters, digits and `_`, up to 40), `type` (`text`, `number` or `date`), `default` (up to 200 characters, optional)}, each name once, only on a saved query (`bad_field`). Creating or changing one needs `console:create` (`not_allowed`); its maker may delete it without.
- **`snippet`:** `name` (1–60 characters), `sql` (1–8,000 characters) and `made_by`, the author's user ID (`bad_field`), fixed. Whoever has `console:create` creates, changes and deletes them; the server checks that scope, as it does any record's. A server installed without the console (`IRONBANK_SQL_CONSOLE` off) refuses every snippet (`not_allowed`); saved queries look like any other view to it, so they're kept, and show nothing without the console (since 2026-12-23, review C.3.6).

- **Console schema 1:** saved queries and snippets are synced records every member runs against the console's tables, so those tables are a contract of their own, defined once in `client/src/exports.ts` (`SCHEMA`) and pinned by a test. The same tables make the CSV export and the database copy. Schema 1 has `entries`, `accounts`, `heads`, `months`, `groups`, `entry_tags`, `members`, `currencies` and `changes`; amounts are whole minor units, each beside the column naming its currency. A column may be added to a table; renaming or removing a table or column, or changing a column's type, is schema 2, and is noted here with what saved queries need to change (review C.3.1).

**Content rules version 27 (2026-12-23)** comes from the fourth review (A.23). A recurring rule with `last_day` must start on a month's last day (`bad_field`); before, a rule changed from now on could keep `last_day` from a start on the 15th and post on the 31st. Changes under earlier versions keep their verdicts.

**Invalid changes are ignored everywhere.** The author's devices list them under "needs attention".

**What a device does when a check fails:**
- **The workspace stops, as "can't verify this workspace"**, when:
  - a control entry breaks a rule, such as a `join` whose proof doesn't verify against its invite's key;
  - a workspace key doesn't match its signed commitment;
  - `seq` skips a number;
  - an entry can't be decoded (bad base64, a missing field);
  - the `create` names another workspace than the one the device asked for, or isn't the one an invite link named.
- **Ignored, but it keeps its place and is listed as the server misbehaving:** a data change that breaks rules 1 to 3, or repeats a `change_id` already accepted.
- **Ignored, and listed under "needs attention" on its author's devices:** a change that breaks the content rules (rule 4), or that the server refused when it was sent.
- **A missing workspace key is withheld:** the device's keys come with each page of the log, read after its entries, and a rotation stores its keys with its entry. So a key a page needs is always there unless the server leaves it out, and the workspace stops as "can't verify".
- **"Verify this workspace"** rebuilds the device's copy from the whole log, for instance after it stopped.

**What the server does with rules 1 to 3:**
- **It refuses** entries that break them, with a stable code (`not_allowed`, `stale_epoch`, `device_seq_gap`, and so on; the full list is in `rules-v1.json`). So a correct server never stores one.
- **The device reuses the number:** `device_seq` counts accepted changes only. After a refusal, the device's next change reuses the refused change's number, and any later unsent changes are signed again.
- **If a device ever finds such an entry in the log,** the server misbehaved. The device skips it, but it still holds its place in the numbering.
- **Rule 4** (content) is for devices only: the server can't read content.

**Rules versions:**
- **A newer `rules` number than the app knows:** the device stops applying changes and asks the user to update the app.
  - **It checks this right after rule 1 and before rule 2.** Newer rules may give a role more scopes, so an app that checked the role first would take a newer change for the server misbehaving and skip it for good.
  - **After rule 1,** so only a change a member's device really signed can stop a device. The server can't stall a workspace with a made-up one.
- **The server's minimum:** the server refuses changes whose `rules` is below a configured minimum. Older apps can still read, but must update before writing.
- **The server's maximum:** the server refuses changes whose `rules` is newer than the app it serves knows (`rules_too_new`). Otherwise a member could write a change with a made-up future version and stop every device for good.

### Detecting tampering by the server

| Server action | Detected? |
|---|---|
| Altering a change, its envelope or its signature | Yes: the signature fails |
| Inserting a change, member or device of its own | Yes: no valid signature from a member, and no `join` signed with an invite's key |
| Replaying an old change | Yes: repeated `change_id` |
| Dropping one change from a device whose later changes to the same workspace arrive | Yes: a gap in that device's `device_seq`. Shown as "a change from one of this member's devices is missing" |
| Moving an entry before or after a membership or device event, to change whether it's valid | Partly: it can only pick from orders consistent with each device's `device_seq` and `seen_seq`, but within that it chooses |
| Withholding everything after some point, or showing different members different histories | Not in v1 (see Limits) |

### Field history

Edit history comes straight from the log: every valid change to an entity, in `seq` order, with its author and device. Deleting an entity is itself a change, so it can be restored (`restore`, content rules version 15). A `create` that was ignored isn't part of its history. Devices show names (accounts, budget heads, groups, people) as they were at each change; a restored record names them by ID, so it shows today's.

---

## Snapshots

- **What a snapshot is:**
  - the workspace's SQLite file on the device at a given `seq`: every change with its verdict, the state, and every epoch's key;
  - encrypted with the current workspace key using secretstream (see "Snapshot file" above);
  - signed by the device that made it, over the hash of the encrypted file, the `seq` and the epoch.
- **Who makes them, and when (since step 7):** any earner's or spender's device that has applied the log from the start, or from a snapshot it checked. Each device makes its own at the end of a sync that worked, in the background, when its last one is 7 days old or the epoch has changed since; a device that started from one counts that one as its last. None is made before the log holds 500 changes. A file over the server's 200 MB isn't uploaded: the device notes it in Status and tries again in 7 days. Viewers' devices hold no saved copy, so they never upload.
- **Who starts from one:** a new device, and a viewer's device each time it opens the workspace, when the latest snapshot saves 500 changes or more. A viewer's device last opened before the snapshot's `seq` replays the log instead, so it still hears what happened meanwhile. "Verify this workspace" always replays the whole log.
- **How a device checks one before using it:**
  1. It fetches the log's control entries alone (`GET …/log?kind=control&after=0`, paged as the log is), and checks them as applying the log does.
  2. From them: the snapshot's device was a current device of a member who could write at its `seq`, and its epoch is one the log commits a key to.
  3. Over the file as it came, not the server's word for its hash: the hash, then the device's signature.
  4. Opened: the file holds the log up to that `seq`, its control entries are exactly the log's up to there, and its keys match the commitments.

- **Checking a workspace (since step 7, PR 2):** "Check this workspace" in Backups, and an earner's device once a month for each workspace past 500 changes, replays the whole log into a second copy and compares it, table by table, with this device's copy and with the latest snapshot brought up to the same `seq`. A copy that differs is replaced by the rebuilt one; a snapshot that differs is replaced at once by one the checking device uploads. Either is shown on that device until dismissed and alerted to every other earner (type `snapshot`, `action` ending `:differed`).

  A snapshot from a newer app (more schema steps than this one knows) isn't used, and that isn't a fault. One that fails any check isn't used either: the device replays the log as before, notes which snapshot and why in Status, and alerts every other earner once (type `snapshot`, below).
- **The rest of the log is kept.** The server keeps every change, so history and audits don't depend on snapshots.
- **Limit:** a new device trusts the snapshot's contents, so a malicious member's device could upload a wrong one. Any device with the full log can check a snapshot by rebuilding the state itself. A "verify this workspace" action does exactly that.

---

## Key rotation

**When it happens:** when a member leaves or is removed, under D7 when a device is reported lost or stolen, and when an earner chooses "rotate now".

**A rotation is due** after a `remove`, `leave`, `replace-keys`, or a `revoke-device` reported lost, until the next `rotate`. Every earner's device makes a due rotation as soon as it syncs, whoever caused it. So when a non-earner leaves or replaces their keys, an earner's device rotates for them. A due rotation needs no fresh password check (D6): it only protects. Choosing "rotate now" is still a sensitive action. The events that make a rotation due also cancel any invite that was open (see Inviting someone).

1. **An earner's device makes the next epoch's key.** It seals that key to every remaining member's exchange key, and posts a `rotate` entry. Any earner's device can do this, including the removing earner's.
2. **New changes use the new epoch.**
3. **Offline work still lands.** Changes encrypted with the old epoch before the author saw the rotation are accepted (rule 3 above). Log entries keep the key they were written with, forever. Only snapshots are re-encrypted, and the next snapshot uses the new epoch.
4. **Queued recurring entries** are rewritten under the new epoch by the rotating device (D5).
5. **Old epochs stay readable** to the remaining members. Under D8, new members also receive them.

**The departed member** keeps whatever their devices already had. That can't be prevented, and the app says so when you remove someone. The server tells them alone, with their account, when they left or were removed: the time the entry landed, and which it was. Removed, they can't read the log to find the entry themselves (since 2026-12-18; the day their Home head shows).

---

## Recurring entries released by the server

- **When a rule is saved,** the device writes the occurrences due in the next 60 days as ordinary, fully signed and encrypted changes. Each one also has a `release_at` time, in clear.
- **The server holds them** in a queue. At `release_at` it gives each one its `seq` and appends it to the log, as if it had just arrived.
- **IDs:** each occurrence's `entity_id` is derived from the rule ID and the due date. Its `change_id` is new, as for any change. If a device posts the occurrence first, while offline, the released copy is a `create` for an entity that already exists, and devices ignore it.
- **Queued changes have no `device_seq`**, so withdrawn or not-yet-released ones never look like gaps.
- **Editing or deleting the rule** withdraws its queued items and queues new ones. A withdrawal is a plain request, and the server could still release a withdrawn item; it counts for nothing, since every device accepts an occurrence only if its rule, as it stands when the occurrence lands, still makes that date with those fields (content rules version 17). No signed withdrawal is needed.
- **At most 1,000 waiting** per member and workspace; more is refused (429, `too_many_queued`). Each run releases up to 50 per workspace, so one workspace can't hold up the others; a workspace whose log fails the server's own check is left out for an hour (since 2026-12-20).
- **Checking happens at release,** like any other change. A revoked device's queued items are dropped by the server. Any occurrence that turns out invalid at release (for example, its author had left) is ignored by every device. In both cases the next earner's device to sync queues them again under its own name, with new change IDs and the same entity IDs. When a member leaves, the rotation rewrites their queued items before release (D5).
- **"Ask first" rules** release a `due` record on the day, not the entry, so no balance moves until a member confirms it with a normal change under the occurrence's ID, or skips it.
- **Who queues** (since version 17): every device whose member may add that kind of entry, on every sync, the next 60 days, each at 00:05 on its day in the rule's time zone. A queued copy written before the rule's last change is withdrawn by its author's device, or an earner's, and queued again. A date gone by with nothing posted is written then by the first such device to sync, if it's still valid; if not, that device stops the rule, saying which date and why. A copy the server still lists 2 hours past its release won't be released: the device withdraws it and writes the entry itself (since 2026-12-23, review A.18). The 60 days are counted in UTC, so devices in different time zones agree on the last date queued (review A.19).
- **Alerts** a queued occurrence owes a member (a spend from their card) are sealed when it's queued and sent on its day, under IDs derived from its change. Each names the change (`change_id`), so the server drops them when the change is withdrawn, by whoever may withdraw it, or dropped at release (since 2026-12-23, review A.24). They don't count towards the 30 an hour; one that fails to go withdraws its occurrence, so the next sync queues both again (review A.25).

---

## Push notifications

**With D4:**
1. **The device writes reminders ahead of time.** For each reminder and each member who should receive it, it seals the text (for example "Rent ₹42,000.00 due tomorrow") to that member's notification public key.
2. **The server stores** the ciphertext and the send time.
3. **At the send time,** the server wraps the ciphertext in standard Web Push encryption for each of the member's subscriptions, and sends it.
4. **The app's background worker** reads the notification private key from the device's storage, decrypts the text and shows it.

**Signed, and no text.** A sealed box doesn't say who sealed it, and notification public keys are readable, so the server could seal a notification of its own ("Your bank needs you to sign in again"); and a member could seal any words at all. So the sealed message carries no text: only the sender's user ID, the time, and what happened (the workspace, the record's type and ID, and the action), with the sender's identity-key signature over `"ironbank/alert/v1" ‖ canonical CBOR {from, to, at, workspace, type, action, entity}`. The background worker holds no keys: it hands the sealed message to an open ironbank tab, which opens it, checks the signature against the sender's identity key in that workspace's log (the sender must be a member there now), refuses one more than two days old, and writes the words from its own copy of the record. One it doesn't have yet reads "{Name} added an entry with one of your accounts. Open ironbank to see which." Anything that doesn't check out shows the general text. With no tab open, the worker shows a fixed text for a sealed one ("There's news from one of your workspaces. Open ironbank to see it.", since step 7; before, it named a payment, which most sealed messages aren't) (built 2026-12-18, step 3; text written by the recipient since 2026-12-20). The server takes at most 30 a sender an hour (429), counting only alerts that pass its checks (since 2026-12-23), and none for a queued occurrence (see Recurring entries).

**What the sender controls (since 2026-12-23, review A.15).** The words start with the sender's display name, cut at its first punctuation and in quotes (“Partner”), so a name can't pass for the app's own words. The action is the one the recipient's log has from that sender for that record; until the log has it, the words are general ("made a change to an entry"). A `remind` counts only from yourself. Each alert is shown once: its hash is kept 2 days, as long as an alert is good for, so a server replaying one gets nothing.

**Alerts members send each other (since version 9).** A household spend, refund or transfer with an account a member lets it use alerts that member, unless they made it: when it's added ("Partner paid ₹340.00 for Cabs from your Credit card", "Partner moved ₹35,000.00 from your Savings to Joint savings"), changed or deleted. The device that made the change seals what happened (not the words, which the owner's device writes) to the owner's notification key from their device certificate in the household's log, and queues it to send at once, after the change reaches the server; one recorded offline alerts when it's sent. Notifications in the app lists it from the owner's own copy of the log, not from the push, so it's there even if the push never arrives.

**A snapshot that didn't check out (since step 7).** The device that found it alerts every other earner in the workspace, once per snapshot, with type `snapshot`, the snapshot's `seq`, when the server received it and why in `action` (`"seq:ms:bad"`, or `"seq:ms:differed"` when a check found it didn't match the log), and the device that made it as `entity`. The recipient's device writes the words, naming that device's member from its own copy ("Home's saved copy didn't check out", or "didn't match its log". "Made by “Partner”'s device on 20 Dec. Your devices use the log."), and lists it in Notifications, opening Backups. It can't be checked against the log: it says only what another member's device found.

**Debts between members (since version 16)** alert both people a `debt` or `settle` names, other than whoever wrote it, the same way: sealed by the writing device, so the server learns only that one member alerted another. The recipient's device writes the words from its copy: "Partner paid ₹750.00 for you", "Partner settled ₹1,250.00 with you", "Partner recorded that you paid ₹500.00 for them", and for a change, delete or restore, "Partner deleted a debt of ₹750.00 between you and Housemate".

**Your own reminders (since version 18).** Each member's devices write that member's reminders, sealed to themselves, on every sync, for the next 60 days: an entry waiting for a yes, on its day; the day before an entry a rule posts by itself; an EMI no rule pays, 3 days before and on the day (in a household, to its earners); and, from version 19, a card's statement while any of it is left to pay, 3 days before and on its due day (in a household, to whoever may record transfers). In a household, a rule's reminders go to whoever set it up. Each is sent at the time picked in Settings (09:00 until then) in the writing device's time zone, or at once if that time has passed. Its message is the same signed, wordless one as an alert, with type `remind`, the kind, date and timing in `action`, and the rule or loan as `entity`, so the device that opens it writes the words from its copy, as things stand then ("Rent: already recorded"). Its ID is derived from the workspace, the record, the kind, the date and the timing, so a device sends it again only when its time moves, and any of the member's devices withdraws one no longer due. Reminders to yourself don't count against the 30 an hour a sender may send to others; at most 2,000 may wait unsent per member (`too_many_reminders`).

**Alerts for what the server can see.** Control entries, devices and join requests are readable to the server, so it sends these itself, as a type with no other content. The app's background worker shows fixed text for each, and a general text ("Something changed in ironbank") for a type it doesn't know, since an app that hasn't reloaded may meet a newer server's types. Each is sent once its change commits:

| Type | When | To |
|---|---|---|
| `join-waiting` | Someone asks to join | The workspace's earners |
| `member-joined` | A `join` lands | The workspace's other members |
| `let-in` | A `join` lands | Whoever was let in |
| `invite-cancelled` | A waiting request is voided (`cancel-invite`, or an entry that cancels every open invite) | Whoever asked |
| `device-waiting` | A new device starts waiting for approval | The account |
| `device-signed-out` | A device is revoked, by request or signed entry, whichever lands first | The account |
| `role-changed` | A `role` entry, signed by someone else | That member |
| `removed` | A `remove` entry | That member |
| `entry-changed` | An update to a `transfer`, `income`, `spend`, `refund` or `emi` (spends and refunds since 2026-12-17, EMIs since 2026-12-19), by someone other than whoever added it (the author of the entity's first change) | Whoever added it, while still a member |
| `entry-deleted` | A delete of one, likewise | Whoever added it, while still a member |
| `entry-restored` | A restore of one, likewise (since 2026-12-20) | Whoever added it, while still a member |

What only a device can see after decrypting (a change that didn't count, a stored change that doesn't check out) gets no alert: the device notes it when it next syncs. The server can't check content rules, so `entry-changed`, `entry-deleted` and `entry-restored` can come for a change that devices then refuse; the text says only that one of your entries changed, and the device's notification says which.

**Constraints:**
- Browsers require every push to show a visible notification, so no push is ever silent.
- The payload must fit the push services' limit, which is at least 4 KB. Reminder texts are short.

---

## Writing across two workspaces

- **Pay-from (D2):**
  1. The household entry is written by whoever records it.
  2. The account owner's device writes the mirror into their personal workspace when it next syncs.
  3. The mirror's `entity_id` is derived from the household entry's, so if two of the owner's devices both write it, the second is ignored: `crypto_generichash(16, household ID ‖ entry ID ‖ since, kdf(UMK, 1, "ib_copy_"))`, where `since` (8 bytes, big-endian) is the seq of the change from which the entry last named the account. A copy deleted when an entry moved off the account is then a new one if it moves back. Copies are kept in step with the household entry: changed when it changes, deleted when it's deleted or no longer names the account. Step 2 copies transfers; from version 9 spends and refunds too, and every copy comes out of the owner's Home head.
- **Member shares (D3):** each member's own device writes their share into their personal workspace, one a month per currency, with derived entity IDs: as for a mirror, from the household's ID, its month and the currency, keyed with the UMK. A share is changed when the household's month changes, as a mirror is.
- **Derived IDs for D3** (pinned in `client/test/formats.test.ts`): `crypto_generichash(16, scope ‖ label, kdf(UMK, 1, "ib_home_"))`, the label as UTF-8:
  - your Home head for a currency: scope the household's ID, label `head <currency>` (`head INR`);
  - the "Households" group: scope 16 zero bytes, label `group households`, one for all your households;
  - a month's share: scope the household's ID, label `share <month's first day> <currency>` (`share 2026-12-01 INR`).

  An ID already used in your personal workspace (written, then deleted) isn't used again: the device writes that one with a random ID. Devices find these by what they are, not by their IDs, so a key replacement (D7), which changes the UMK, doesn't write them twice.
- **Why the mirror is still checkable:** the mirror names the household and its entry by ID, so a device holding both workspaces can confirm they match. It carries no hash: a device holding both works the copy out again and compares (changed 2026-12-14, step 2).

---

## Sessions and sensitive actions

- **Sessions:**
  - stored in a server-side session behind an HttpOnly, Secure, SameSite=Lax cookie, with Django's CSRF protection;
  - renewed quietly when used, and expiring after about 6 months of disuse, as decided.
- **Sensitive actions (D6):** these need the password or a passkey within the last 5 minutes:
  - inviting someone, and approving a new device;
  - revoking a device;
  - viewing or replacing the recovery code;
  - changing the password;
  - removing a member, leaving a shared workspace, or changing a role;
  - rotating keys, unless a rotation is due (cancelling an invite needs no check either: it only takes access away);
  - deleting a workspace.
- **The app lock** (an optional PIN or passkey prompt) only hides the app until you get past it. It doesn't encrypt anything. Turning it on or off, changing the PIN, how it opens or when it locks all need the password (since 2026-12-20).

---

## Limits we document instead of fixing

1. **The served code (T3).** Whoever runs the server can serve a modified app. This is the honest boundary of any web app with on-device encryption.
2. **Withholding and split views (T2c).**
   - The server can stop delivering changes after some point, or show different members different histories.
   - Devices detect gaps in one device's changes, but not a whole branch being withheld.
   - A later version could have members' devices compare their latest `seq` and a hash of the log with each other.
3. **Metadata.** Everything in the "can see" list above.
4. **A malicious member.** They can read what they have access to, and upload a wrong snapshot (caught by "verify this workspace").
5. **A stolen, unlocked device.** The device lock is the protection. D6 and D7 limit what a thief can do.
6. **Offline password guessing.** Anyone with the server's data can guess passwords, at Argon2id's cost per guess. Hence the minimum strength.
7. **Invite links.** Whoever opens an unused invite link first takes the seat. Only the link holds the invite's secret, so nobody can use an open invite from the log, members included. A removal, a departure, a move off earner, a lost device or replaced keys cancels every open invite, so a departed or demoted member who saw a link can't come back through it.
8. **A false "revoked".** A server that says a device was revoked makes it wipe its copy, unsent changes included. The account and everything already synced are unaffected. A revoked device has no session left to read the signed `revoke-device` entry with, so it takes the server's word.
9. **Workspaces the server says you're in.** A device trusts the server's list of the account's workspaces. It verifies each one fully, but a server could build a workspace of its own and admit the account to it with an invite it made itself. Joining by a link is safe, because the link names the workspace.
10. **Sign-in limits and usernames.** Password sign-in attempts are limited per username and address, and per username. The per-username limit counts wrong passwords only, and devices the account already has get past it (since 2026-12-20), so long as they prove it: `/salt` returns a one-time `challenge`, and `/signin` takes `device_proof` {`challenge`, `signature`}, the device key's signature (see the byte layouts). A device ID alone isn't enough, since it's in every household log the device is in (since 2026-12-23, review A.13). So a few addresses guessing can keep a username's new devices out of password sign-in for an hour, not the devices it already has; a passkey still works. While sign-ups are open, signing up says whether a username is taken, only after the slow password hash and at most 10 times an hour per address.

---

## To verify during the build

**Checked on the server (step 1b):**
- **Canonical CBOR:** the server's bytes match `spec/vectors/wire-v1.json`. Argon2id and the key derivation also match independent implementations (argon2-cffi, and Python's own BLAKE2b).
- **Two writers:** the web process and the worker can both append at once, and sequence numbers stay gap-free (tested with two processes on one SQLite file).
- **Backups:** Litestream captures writes from both processes. A wiped data volume restored from the backup matched, entry for entry.

**Checked in the client (step 1c-1):**
- **Canonical CBOR in the client:** cborg, with its RFC 8949 options; decoded bytes are type-checked and re-encoded, and must match exactly. The client passes both vector files, and the formats only devices read.
- **SQLite's WebAssembly build:** it saves to the private file system from a worker in Chromium, Firefox and WebKit (Playwright's builds), with no cross-origin isolation headers. WebKit refuses it in private windows; devices then keep everything in memory.
- **The app's CSP:** everything loads with `script-src 'self' 'wasm-unsafe-eval'`, nothing needs `eval`, and libsodium's WebAssembly has no slower fallback to slip into.
- **libsodium in a service worker:** it runs there, under the same CSP, and so does IndexedDB, in all three engines.

**Still to check, on real phones (step 1c-2).** Each one gets checked before the code relying on it is merged:

- **Argon2id on a phone:**
  - time the settings in the libsodium build on a mid-range Android phone and an iPhone, aiming for about 1 s. Done on an iPhone. Android times are estimates from slowed-down Chromium and benchmarks. A test on a real Android phone is still to do;
  - confirm the build's memory ceiling. Done on an iPhone: 1 GiB works, 2 GiB is refused.
- **The app's background worker** reading the notification private key from IndexedDB on an iPhone home-screen app.
- **Push payload size:** test across Chrome, Firefox and Safari.
- **The private file system in real Safari,** on a Mac and an iPhone (WebKit on Linux isn't Safari).
