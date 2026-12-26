# Encryption and sync protocol

This file tells how tallybound lets only the devices of the members of a workspace read the data of that workspace. It also tells how those devices stay in sync through a server that cannot read the data that it transmits.

**Status:** We agreed on this protocol in build step 1a, and the server (step 1b) and the engine of the app (step 1c-1) apply it. `build.md` records the decisions and changes from the build, and this file also records the protocol changes. `prompt_enhancement.md` → `## Decisions` gives the product decisions. This file changes the encryption and sync decisions in that section into a protocol. Where one of those decisions did not work as written, this file gives the final decision (see [Decisions](#decisions)). `SECURITY.md` holds the policy for how to report a vulnerability, and a short summary that has a link to this file.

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

When we wrote the protocol, we found that some decisions in `prompt_enhancement.md` do not work as written, and that some items had no decision. We made these decisions during step 1a. **Where this file and `prompt_enhancement.md` are different, the text of this file applies.**

### D1. An admin who edits the database cannot read a workspace

Devices do not accept what the server tells them about who is who. If they did, one row that the admin adds is sufficient. The admin adds their own public key as a "member" or "device", and then the next honest device wraps the workspace key for it. Three mechanisms prevent this:
- **Invite links** contain a secret and the hash of the first entry of the workspace. They contain these in the part of the URL that the server never receives (the `#` fragment).
- **New devices** get the approval of an existing device. To give this approval, the existing device scans a QR code, or the user types a 24-character code.
- **Membership, role and device changes** are signed control entries in the log of each workspace. Each device examines all of them, from the creation of the workspace to now.

*Not chosen:* to accept the list of members and keys that the server gives. With that choice, the promise is only "an admin who only looks can't read".

### D2. Pay-from mirrors are written by the account owner's device

A member can record a household spend from the granted account of a different member. But the member who records the spend does not have the personal-workspace key of that different member.
- Thus, the device of the account owner writes the mirror into the personal workspace of the owner. It does this the next time that it syncs the household.
- The entity ID of the mirror is derived from the entity ID of the household entry. Thus, devices apply the mirror only one time. This derivation uses the UMK of the owner as its key (see Writing across two workspaces). Thus, the server cannot find the relation between the two entries.
- Until then, the personal books of the owner show the spend as "waiting to sync".

This decision replaces "the payer's device writes the entry with both workspaces' keys".

### D3. Member shares are written by each member's own device

The device of each member calculates the share of that member in the budget heads of the household. It uses the household data that it can already read. Each month, for each currency, it writes one share into the personal workspace of the member. The share goes on the Home head of the member for that household and currency. The share shows each head of the household and the part of the member in it, and it has derived entity IDs as in D2. (Changed 2026-12-18, step 3: the plan had a share of each household head.)

*Not chosen:* linked heads only as a view. With that choice, the exports, the console and the history of the personal workspace do not show these heads.

### D4. Push uses two layers of encryption

The payload encryption of Web Push must use P-256 keys, and libsodium does not support these keys. Thus:
- Each user has a notification key pair. Its public half is in the device certificates of the user. Its private half is on the devices of the user, in the storage of the app itself, which the background worker cannot open (changed 2026-12-18).
- The device that writes a reminder or an alert uses libsodium to seal the text to the notification public key of each recipient. It also signs it with the identity key of the sender. This works across members: the device of one member can write the reminder of a different member.
- The server wraps that ciphertext in standard Web Push encryption and sends it.
- The background worker tells an open tallybound tab to open it and to examine who signed it. Then the worker shows the text. If no tab is open, the worker shows a text that does not change (Push notifications, "Signed").

The server and the push service see only ciphertext, at all times. libsodium continues to be the only crypto library.

### D5. After a rotation, the rotating device re-signs queued recurring entries

A device must encrypt the queued entries again under the new key, and as a result it must also sign them again.
- The device that rotates the key signs them in its own name.
- Each entry keeps the ID and the original author of the recurring rule in its encrypted content. Thus, the history continues to show who made the rule.

### D6. Sensitive actions need the password or a passkey again

A user can do these actions only if the user gave the password or a passkey in the last 5 minutes:
- To invite a person, and to approve a new device
- To revoke a device
- To see or replace the recovery code
- To change the password
- To remove a member, to leave a shared workspace (since 2026-12-14), or to change a role
- To rotate keys, unless a rotation is due (see [Key rotation](#key-rotation))
- To delete a workspace.

**Why:** if a thief has an unlocked phone, the thief cannot use the usual screens of the app to stop the access of the owner.

**What it is not:** this is a check by the app and the server, not cryptography. A person can use the keys on an unlocked phone without the password.

### D7. Revoking a device asks "lost or stolen?"

- **Yes:**
  - The keys of the user are replaced, with a `replace-keys` entry that the old and the new identity key both sign.
  - All other device certificates that the old key signed are revoked with it, but not the certificate of the device that reports the loss. Thus, a certificate that a person secretly added with a stolen key does not stay valid. The other devices of the user certify themselves again under the new key after they unlock (since 2026-12-20).
  - Each workspace that the user is in is rotated, as when a member leaves.
- **No (just signing out):** nothing is rotated.

### D8. New members see the whole history

New members receive all past workspace keys. Thus, they can read all of the history, as the members from before can.

*Not chosen:* "current state only". That choice makes it necessary to have a different type of snapshot without history. Also, with that choice, the balances still show the totals.

### D9. Valid join requests are admitted automatically

Only the device of an earner can give the workspace keys to other persons (D1). Thus, a new member waits until the device of an earner opens tallybound the next time.
- That device accepts them automatically, and no person must approve the join. The cause is that the earner already made this decision when they created the invite.
- The invitee sees "Waiting for approval", and the earners get a push that has no details.
- A request that a person makes before the invite expires stays valid for 7 more days, unless someone cancels the invite first (see Inviting someone).

*Not chosen:* to get the approval of an earner for each join. That adds one more check, and one more time that the new member must wait.

### Also agreed

- **Where the protocol lives:** this file holds the protocol. `SECURITY.md` continues to be the standard "how to report a vulnerability" file, and it has a link to this file.
- **Argon2id:** 256 MiB and 3 passes. We measured these settings on an iPhone on 2026-12-25 (see [The password, split in two](#the-password-split-in-two)). A test on a real Android phone is still to do before the first release (the memory increased from 64 MiB on 2026-12-25). Later, it is possible to increase them for each user.
- **Recovery code:** 32 characters, in 8 groups of 4.
- **Invite links:** they expire after 7 days, and each link works only one time.
- **v1 limits:** the limits in [Limits we document instead of fixing](#limits-we-document-instead-of-fixing).

---

## Threat model

| | Threat | Protected? |
|---|---|---|
| T1 | A stolen server disk or a backup that leaked | **Yes.** The server holds only ciphertext, and metadata that is not encrypted (next section) |
| T2a | The admin *reads* the database, files or traffic | **Yes.** No content, no workspace names, no amounts |
| T2b | The admin *edits* the database (adds a member or device, replaces a key, forges a change) | **Yes (D1)**, but not when the admin selects the sequence of entries or withholds them (T2c). Devices make sure that each key and signature is correct |
| T2c | The admin *drops, delays, reorders or withholds* changes | **Partly** (see Limits). Devices find gaps in the changes from one device. They do not find a full branch that the admin withholds |
| T3 | The admin changes the code that the server sends | **No.** This is true for all web apps with on-device encryption. Only native apps from a different store can correct it |
| T4 | A person on the network | **Yes:** HTTPS is necessary (only `localhost` does not have this rule) |
| T5 | A stolen phone that is unlocked and signed in | **Limited.** The lock of the device gives the protection. With D6 and D7, the owner can limit the damage |
| T6 | A malicious member | **No.** Members can read their workspace, because the design lets them. Devices refuse changes that are not valid, and the history keeps each edit. But a member can always leak the data that they can read |

---

## What the server admin can still see and do

**Can see:**
- Usernames
- Which workspaces there are, who is in each workspace, and the role and scopes of each member
- For each change: the workspace, the row ID, the author, the device, the entity type and the action (for example "a spend was edited"), the size of the change and when it occurred
- When reminders and recurring entries are due (not the text in them)
- That one member alerted a different member, in which household, and when (not the subject of the alert). This applies since version 9
- The devices of each user: how many, their names, and when the server last saw each device
- IP addresses, and the times when persons are active
- The number and the size of encrypted blobs and snapshots.

**Cannot see:** amounts, the names of all items (workspaces, accounts, heads, the notes of persons), currencies, balances or splits.

**Can do:**
- Lock any user out of the server, or delete any data. The server belongs to the admin.
- Reset the sign-in of a user. This does not unlock the data of that user: to unlock it, the user must still have a device or their recovery code.
- Withhold changes from sync, or send them after a delay (see Limits).
- Change the code that the server sends (T3).

---

## Building blocks

All primitives come from libsodium (WebAssembly, sumo build). I made sure that `libsodium-wrappers-sumo` 0.8.4 exports each function in the table below.

| Use | libsodium function | Algorithm |
|---|---|---|
| To stretch a password | `crypto_pwhash` | Argon2id |
| To divide one key into several keys | `crypto_kdf_derive_from_key` | BLAKE2b |
| To encrypt data | `crypto_aead_xchacha20poly1305_ietf_*` | XChaCha20-Poly1305 with associated data |
| Large blobs (snapshots, exports) | `crypto_secretstream_xchacha20poly1305_*` | Streamed XChaCha20-Poly1305 |
| To wrap a key for the public key of a person | `crypto_box_seal` / `crypto_box_seal_open` | X25519 + XSalsa20-Poly1305 |
| Signatures | `crypto_sign_seed_keypair` / `crypto_sign_detached` / `crypto_sign_verify_detached` | Ed25519 |
| Hashes, fingerprints, MACs | `crypto_generichash` | BLAKE2b, with a key when it is a MAC |

**Rules:**
- **Nonces are random:** 24 bytes for XChaCha20. This size is sufficiently large that two random nonces are never the same in practice.
- **Each signature and MAC starts with a domain label**, for example `tallybound/change/v1`. Thus, a signature that a device made for one purpose can never be valid for a different purpose.
- **Encodings:** bytes go through the network as base64url, and structured data goes as canonical CBOR (the fields always in the same sequence, and no floats).
- **Signed bytes are kept and examined as they were sent, with no change.** Nothing decodes and encodes them again before the check of a signature.

### Byte layouts

`‖` is concatenation. Labels are ASCII. Hashes are BLAKE2b-256, unless the text gives a different hash.

| What | Bytes |
|---|---|
| Canonical CBOR | RFC 8949 §4.2.1 core deterministic encoding. Map keys are text, sorted shortest first and then bytewise. Integers are in the shortest form, within ±(2⁵³ − 1), so that JavaScript reads them exactly. There are no floats, tags, null or indefinite lengths. `v` is the integer 1, never `true`. IDs are 16-byte strings, and times are integer milliseconds. Text lengths count characters (Unicode code points). Names and scopes must match their pattern exactly (no trailing newline) |
| Password split | `auth_key = kdf(stretched, 1, "ib_auth_")`, `password_key = kdf(stretched, 1, "ib_unlck")`, where `kdf` is `crypto_kdf_derive_from_key` |
| Derived record IDs | BLAKE2b with a 16-byte digest and no key (`crypto_generichash(16, input, null)`). This is different from a BLAKE2b-256 that is cut (corrected 2026-12-23, review A.8. The code always used this). Occurrence ID (version 17): the input is `rule_id ‖ "entry:" ‖ due` for the entry and `rule_id ‖ "due:" ‖ due` for the waiting record, with `due` as `YYYY-MM-DD`. Statement ID (version 19): `card_id ‖ "statement:" ‖ date`. Draft head ID (version 20): `draft_id ‖ "draft_head:" ‖ head_id`. `client/test/formats.test.ts` pins these IDs, and compares them with Python's `hashlib.blake2b(digest_size=16)` |
| Recovery key | `kdf(hash("tallybound/recovery/v1" ‖ code_bytes), 1, "ib_recov")`. The 32 characters of the code decode to 20 bytes |
| Control entry | `body` (canonical CBOR with `v`, `type`, `workspace_id`, `signer`, `time`, and `prev` on all types but `create`), with a signature over `"tallybound/control/v1" ‖ body`. Its hash is `hash("tallybound/control-hash/v1" ‖ body)` |
| Data change | A signature over `"tallybound/change/v1" ‖ envelope ‖ nonce ‖ ciphertext`. The envelope is the associated data of the AEAD |
| Pairing MAC | `hash("tallybound/pairing/v1" ‖ payload)`, with `hash("tallybound/pairing-key/v1" ‖ pairing_secret)` as its key. The payload is the exchange key of the new device. In the other direction, the payload is the sealed UMK |
| Key replacement proof | The new identity key signs `"tallybound/replace-keys/v1" ‖ workspace_id ‖ old_identity_pk ‖ new_identity_pk ‖ new_exchange_pk` |
| Invite key | The Ed25519 key pair that has the seed `hash("tallybound/invite-key/v1" ‖ invite_secret)`. The `invite` entry contains only its public key, `invite_pk` |
| Join proof | The invite key signs `"tallybound/join/v1" ‖ workspace_id ‖ invite_id ‖ user_id ‖ identity_pk ‖ exchange_pk`. Here, `user_id` is the user ID of the joiner (the `member` of the `join` entry). Thus, a server cannot record the request under a different account (added 2026-12-14) |
| Key commitment | `hash("tallybound/key-commitment/v1" ‖ workspace_id ‖ epoch (4 bytes, big-endian) ‖ key)`. The `create` entry (epoch 0) and each `rotate` entry contain it |
| Snapshot | The device that uploads the snapshot signs `"tallybound/snapshot/v1" ‖ workspace_id ‖ seq (8 bytes, big-endian) ‖ epoch (4 bytes) ‖ hash(encrypted file)` |
| Sign-in device proof | A device that the account already has signs `"tallybound/signin-device/v1" ‖ challenge (32 bytes) ‖ device_id (16 bytes) ‖ username (UTF-8)`. The challenge comes from `POST /salt`, it is valid for 10 minutes, and it works only one time (since 2026-12-23) |

### Formats only devices read

The server stores these as bytes that it does not interpret. Each box is `nonce (24 random bytes) ‖ XChaCha20-Poly1305(key, nonce, message, ad)`, with a versioned label in the associated data (`ad`). Thus, a box for one purpose never opens as a box for a different purpose.

| What | Bytes |
|---|---|
| Locked master key (`umk_by_password`, `umk_by_recovery`) | box(`password_key` or the recovery key, UMK, ad = `"tallybound/umk-by-password/v1"` or `"tallybound/umk-by-recovery/v1"` ‖ user ID) |
| Key bundle (`private_bundle`) | box(UMK, canonical CBOR `{v: 1, identity_seed, exchange_sk, notify_sk, recovery_code}`, ad = `"tallybound/key-bundle/v1"` ‖ user ID). The identity key is kept as its 32-byte Ed25519 seed |
| Wrapped workspace key | `crypto_box_seal(key, member's exchange key)`. Devices examine it against the key commitment |
| Custom role name (`name_box` in `define-role`) | epoch (4 bytes) ‖ box(workspace key of that epoch, the name in UTF-8, ad = `"tallybound/role-name/v1"` ‖ workspace ID ‖ role ID) |
| Pairing hand-over (`sealed_umk`) | `crypto_box_seal(UMK, new device's exchange key)`, with the pairing MAC over it |
| Invite link | `https://<server>/join/<workspace-id>/<invite-id>#<secret>.<create-hash>`. The IDs are UUIDs, and the other parts are base64url |
| Pairing code | As a QR code: `https://<server>/pair#<secret>.<exchange-key>`, in base64url. As typed text: the 15-byte secret as 24 Crockford base32 characters, in groups of 4 |
| Change payload | Canonical CBOR of the fields that the change sets. For a delete, it is `{}`. Devices examine a change with the content rules of the content-rules version that the change contains. Thus, all devices give it the same verdict, whatever version their app knows. Version 1 has two entity types. `workspace` (earners): the entity ID is the ID of the workspace, and `name` has 1–60 characters. `profile`: the entity ID is the user ID of the member, and `name` has 1–60 characters (see [Roles and scopes](#roles-and-scopes)). Version 2 adds an optional `currency` to the workspace (its main currency). It also makes the `name` of the workspace optional, so that the record of a personal workspace can hold only its main currency. It also adds `account` (earners), with these fields: `name` (1–60 characters), `type` (`savings`, `current`, `card`, `cash`, `wallet`, `deposit`, `pf`, `mf`, or `own` with an optional `own_type` of 1–30 characters and `owed`, true or false), `currency` and `minor` (its decimal places, 0–3), which are both set at create and do not change after that, `opening` (a whole number of the smallest unit, signed as held, so a card that owes ₹100.00 is −10000), `opened` (`YYYY-MM-DD`) and an optional `closed` (true or false). Under version 2, a change can delete an account. A change can close an account only at a zero balance, and the balance of a closed account cannot change (`not_zero`). Under version 2, the balance of an account is its opening balance. A currency is three capital letters. A change to a fixed field is refused as `fixed_field`. Version 3 adds entries. Devices examine each entry against the accounts as they are at the place of that entry in the log. `transfer` (earners and spenders) has these fields. `from` and `to` are the IDs of two different accounts (`same_account`). `amount` is a positive whole number in the currency of `from`. `amount_to` is in the currency of `to`. It is necessary when the two currencies are different. Otherwise, it is missing or 0 (0 clears it, because a change cannot remove a field: nothing is converted and no rate is stored). `date` is `YYYY-MM-DD`. An optional `note` has up to 200 characters, and it is empty to clear it. `income` (earners): `account`, `amount` (positive), `kind` (`salary`, `interest`, `gain` or `other`), `whose` (the user ID of a member, examined when it is set: `not_member`), `date` and `note`. The accounts of an entry must be there (`no_account`) and they must be open (`account_closed`). The date of the entry cannot be before the `opened` of either account (`before_start`). A change or delete of an entry on a closed account is also refused, because it changes the balance of a closed account. Each check runs on the entry as it is after the change. Thus, when a change moves an entry to a different account, the check is on the full entry. These account rules apply whatever version a change contains, because only version 3 apps make entries. A change cannot delete an account that has live entries, and the `opened` of the account cannot move after its first entry by date (`has_entries`). To close an account, its full balance (the opening balance plus its live entries) must be zero (`not_zero`). Version 4 adds the entity types to reconcile accounts (earners). `correction`: `account`, `amount` (any whole number but 0, signed as held), `date` and an optional `note`, all fixed. A change can delete a correction but never change it, and a correction counts as an entry for each rule above. `reconcile`: `account`, `date` (of the statement), `balance` (of the bank, signed as held) and `ticked`, a list of the IDs of the entries that the statement showed, all fixed. A change cannot delete it. Its account must be there and must be open. Its date cannot be before the `opened` of the account. Each ticked ID must be a live entry on that account (`bad_tick`). Devices save one only when the balance of the bank is equal to the starting balance plus all entries ticked up to now. Devices calculate on read whether an account still balances, and they never store this result. Version 5 adds loans. It adds the account types `loan_taken` (owed, so its `opening` is negative) and `loan_given` (held), with these fields: `principal` (positive, the amount borrowed or lent, necessary on a loan), `lent_to` (1–60 characters, only on a loan given), `first_emi` (`YYYY-MM-DD`, necessary when there are terms) and `terms` (a list of up to 100 sets of terms, empty for a loan with no schedule). Each set has `from` (the EMI that the set applies from: for the first set it is 1, and for each subsequent set it is after the one before and within its EMIs), `rate` (ten-thousandths of a percent, so 9.00% is 90000), `rate_per` and `every_unit` (`d`, `w`, `m` or `y`), `every` (1–1000), `split` (`p`, in proportion with 365 days a year, or `c`, compounded, which also stores `period_rate`, the rate for each EMI in trillionths, so that all devices round in the same way), `emi` (positive) and `emis` (1–36,500). If the EMIs of a loan were added subsequently, the loan can also store `emi_base` (positive) and `emi_base_on` (`YYYY-MM-DD`), which are always together. They are the amount that was left on the day when its EMIs were added. The EMIs are calculated from this amount, in place of `principal`. These fields are refused on all other types (`bad_field`). An account cannot change to or from a loan type, and it cannot change between the two loan types. The rules examine only the shape and the ranges. The schedule, and the amount that is left, are calculated on read. Version 6 adds an account of a member that a household can use. The `profile` of a member (which only that member writes, whatever their role) can hold `accounts`. This is up to 100 entries of `id` (the ID of their personal account), `name` (1–60 characters), `currency`, `minor`, `opened` (`YYYY-MM-DD`) and `stopped` (true or false). Each ID occurs only one time, and it is not the ID of an account of the household itself or of a different member (`bad_field`). An entry is never removed, and its `currency` and `minor` never change (`fixed_field`). Its `opened` cannot move after the first entry of the household with it (`has_entries`). Entries name it as they name an account. It is closed when `stopped` is true or when its owner is not a member, and dates start from its `opened`. It accepts only transfers, with one of the accounts of the household itself on the other side (`member_account`). `moved` (the copy of the owner in their personal workspace, see D2): `account`, `household` and `entry` (the household and its transfer), all fixed. It also has `amount` (any whole number but 0, signed as held), `date`, `where` (the name of the household), `other` (the household account on the other side) and `recorded_by` (a user ID), with an optional `recorded_by_name`. It counts as an entry on its account for each rule above |

**Written down now, built with their features:**
- **Snapshot file:** the local SQLite file of the workspace, as `crypto_secretstream_xchacha20poly1305` under the current workspace key. It has the 24-byte header, then the file in 64 KiB pieces, and the last piece has the final tag. The associated data of the first piece is `"tallybound/snapshot-file/v1" ‖ workspace ID ‖ seq (8 bytes) ‖ epoch (4 bytes)`.
- **Reminders and alerts:** `crypto_box_seal(canonical CBOR {v: 1, from, at, workspace, type, action, entity, sig}, recipient's notification key)`, with `sig` as in Push notifications, "Signed". There is no text: the device of the recipient writes the words (changed 2026-12-18, and in the code on 2026-12-20, before real data).

**The contract is in `spec/vectors/`:**
- **`wire-v1.json`** pins these bytes, from inputs to outputs. It includes the formats that only devices read (`client_formats`, which a different Python implementation generates).
- **`rules-v1.json`** pins the validity rules: sample logs, and the verdict for each entry.

The server and the client must both pass the two files. A change to one of the two files is a protocol change.

---

## Keys

| Key | What it is | Who holds it | Stored on the server as |
|---|---|---|---|
| **User master key** (UMK) | Random, 32 bytes. It unlocks all the other items of the user | The devices of the user | Two locked copies: one with the password key and one with the recovery key. Each device keeps its own copy locally |
| **User identity key** | Ed25519 key pair. It signs the device certificates and the membership actions of the user | Private half encrypted with the UMK | Public half not encrypted, and private half encrypted |
| **User exchange key** | X25519 key pair. Workspace keys are wrapped to it | Private half encrypted with the UMK | Same as above |
| **Device signing key** | Ed25519 key pair, one for each device. It signs each change that the device makes | Only the device | Public half, and a certificate that the user identity key signed |
| **Device exchange key** | X25519 key pair, one for each device. The approval of a new device uses it | Only the device | Public half |
| **Workspace key** | Random, 32 bytes, with an epoch number that increases at each rotation | The devices of members | One sealed copy for each member for each epoch, wrapped to the exchange key of that member |
| **Notification key pair** | X25519, one for each user (D4) | Private half on the devices of the user, in the storage of the app. The background worker cannot read it (D4) | Public half in each `device` entry, and private half encrypted with the UMK |
| **Password key** | Derived from the password (next section). Never stored | Calculated at sign-in | Never |
| **Recovery key** | Derived from the recovery code. Never stored | Calculated when a user uses the code | Never |

**Devices examine workspace keys against a signed commitment.**
- A sealed box does not show who sealed it. Thus, a key copy alone proves nothing: a person who edits the database can secretly add one.
- Thus, `create` and each `rotate` contain a commitment to the key (see Byte layouts), and the signature of the entry includes it.
- When a device opens a key copy, it examines the copy against that commitment. If the copy does not match, the device refuses it.
- **The server also limits who stores copies:** only earners store copies for other persons. No person replaces the copy that a different person already has, and each member may replace their own copy (after they replace their keys, D7). There is one exception: the batch with the `join` that lets a former member in again replaces the old copies of that member.
- **And checks that none are missing:** a batch with a `join` gives the new member the key of each epoch (D8), and a `rotate` gives each active member the new key (`keys_incomplete`).

**The recovery code is kept in the key bundle,** thus any unlocked device can show it again, after a new check of the password or passkey (D6).

**Fingerprint:** BLAKE2b of the identity public key and the exchange public key of a user, shown as 8 groups of 4 digits. Members can compare fingerprints when they are together, if they want to. Because of D1, this comparison is optional, and not necessary.

---

## Signing up and signing in

### The password, split in two

1. **Get the salt.** The device gets the salt and the Argon2id settings of the user from the server. It refuses settings below the minimum (256 MiB, 3 passes, a 16-byte salt). If a server decreased them, it can get an `auth_key` that makes the password easy to guess. The device also refuses more than 1 GiB or more than 10 passes, because these settings can make the device stop (added 2026-12-14).
   - If no user has a username, the server sends a false salt for that username. This salt is a hash of the username, with a server secret as its key.
   - These false responses look exactly like true responses, and they are the same each time. Thus, the salt lookup does not show which usernames there are.
2. **Stretch the password.** `stretched = Argon2id(password, salt, settings)`, 32 bytes.
3. **Split it.** `crypto_kdf_derive_from_key` derives:
   - `auth_key`, with context `ib_auth_` (id 1). The device sends it to the server to sign in.
   - `password_key`, with context `ib_unlck` (id 1). It always stays on the device, and it unlocks the UMK.
4. **The server stores a hash of `auth_key`**, with the Argon2 password hasher of Django, and it examines sign-ins against this hash. It never sees the password or `password_key`.

**Settings:** Argon2id with 256 MiB of memory and 3 passes. The server stores the settings for each user, so that it is possible to increase them later. The minimum is the same, thus a server cannot tell a device to use less.
- We measured on 2026-12-25: approximately 0.9 s on a new iPhone. For Android phones, we estimate from processor benchmarks: approximately 2 s for mid-range phones and approximately 4–5 s for low-price phones. With 64 MiB, the same iPhone used approximately 0.2 s.
- The phone is the limit: the memory limit of the libsodium build is possibly 1 GiB.
- The settings of a user are increased the next time that the user signs in.

**Minimum strength** is checked on the device before sign-up, with a strength estimator and a list of frequently used passwords. The server cannot do this check, because it never sees the password.

**What this cannot stop:** a person who has the data of the server can try to guess a password offline. Each guess has the cost of one Argon2id calculation. This is why the minimum strength and Argon2id are both important.

### Sign-up

1. **Generate keys and IDs.** The device makes the UMK, the user identity and exchange keys, its own device keys and the notification key pair. It also selects the user ID, because it must sign the `create` entry of the personal workspace before the account exists.
2. **Lock the UMK** with `password_key`, and with the recovery key (from the recovery code). The device shows the recovery code at this step, and the user must tell the app that they saved it.
3. **Upload:**
   - The username, the salt and the settings, and the `auth_key` (the server keeps only its hash)
   - The public keys of the user, the encrypted private keys and the locked UMK copies
   - The public keys of the device, and its certificate that the identity key signed.
4. **Create the personal workspace:** post its `create` entry and the `device` entry of this device (see The workspace log).

**Passkeys** are added after sign-up. A passkey signs you in to the server, but it does not unlock data (no PRF in v1). Thus, a passkey-only user unlocks with a device approval or with the recovery code.

---

## Recovery

| Lost | Way back |
|---|---|
| This device | Sign in on a different device and approve it (Devices), or use the password, or the recovery code |
| Password, but not devices | On a signed-in device, authenticate again with a passkey if you have one. Then set a new password (D6). Or, use the recovery code |
| Every device | The password, or the recovery code |
| Every device, the password and the recovery code | No device can open the personal workspace again. For shared workspaces, a different member sends you a new invite, and you join as a new identity |
| Sign-in reset by the admin | The admin can let you sign in again, but your data stays locked until you use a device or the recovery code. The new password does not unlock it |

**Recovery code:** 160 random bits, shown as 8 groups of 4 characters (Crockford base32, where case, hyphens and spaces have no effect, and I, L and O read as 1, 1 and 0). It has high entropy. Thus, the device makes a key from it with a hash and `crypto_kdf_derive_from_key` (context `ib_recov`), and not with Argon2id (see Byte layouts). libsodium contexts are exactly 8 bytes. When a user replaces the code, the device makes a new code, a new locked copy of the UMK and a new key bundle that holds the new code. The server replaces both in one step.

**Unlocking with it:** the server gives the locked recovery copy to any signed-in session of the user, because only the 160-bit code opens it. This is how a user who has no more devices unlocks (after a sign-in with a passkey, or after a sign-in reset).

**Changing the password:**
1. The device derives a new `password_key` and `auth_key`.
2. It locks the UMK again with the new key.
3. It uploads the new copy and the new `auth_key`. The server replaces both in one step.

---

## Devices

### Adding a device

**With the password:** sign in. Then the new device derives `password_key`, unlocks the UMK, makes its own device keys and certifies them with the identity key. No other device is part of this.

**With another device** (for passkey-only users, or when the user does not want to type the password):
1. **The new device makes its keys and a one-time 120-bit secret.** It shows:
   - A QR code that contains the secret and the exchange public key of the new device
   - For devices without a camera, only the secret, as a 24-character code (Crockford base32, in groups of 4).
2. **The new device registers.** It sends its exchange public key to the server, with a MAC over that key. The MAC uses the secret as its key.
3. **An existing device confirms the key without trusting the server.**
   - **Scanning the QR code:** it reads the public key of the new device directly.
   - **Typing the code:** it gets the key from the server, and it examines the MAC with the typed secret.
   - The server never sees the secret, and it cannot guess 120 bits. Thus, it cannot replace the key with a key of its own.
4. **The existing device sends the UMK.** It seals the UMK to that key and uploads it, with a MAC under the same secret.
5. **The new device opens the UMK.** It examines the MAC, opens the UMK, and certifies its own device keys with the identity key.

**Why not a 6-digit code:** the party that relays the MAC is the server. That party can try all values of a short code offline (brute force). Thus, the typed alternative must contain the full secret.

### Device certificates

- **Contents:** a device certificate is a `device` control entry that the identity key of the user signs. It holds the device ID, its signing and exchange public keys, the notification public key of the user, and a name that the user selected (for example "Work laptop").
- **Fanned out:** the device of the user posts it into each workspace that the user is in (see The workspace log).
- **Only for itself:** the server accepts a `device` entry only from the device that the entry certifies (its ID and keys must match those of the signed-in device). It accepts a change only from the device that the envelope of the change names (since 2026-12-14). Without this rule, a person with an unlocked phone can certify a key of their own and queue changes signed with it. Then these changes can be released after the phone is reported lost (changed 2026-12-14). Devices do not examine this: a server that lies can still post such entries, as it can withhold them or change their sequence.
- **Revocation** is a `revoke-device` entry, which is posted in the same way. Changes from that device are not valid after the point where this entry occurs. The server also signs the device out when it receives the entry, in case the request of the device to sign out did not get to the server.
- **After a key replacement (D7),** the other devices of the user find that their keys are not the same as the keys of the account now. They lock, and then they unlock again with the password, the recovery code or a different device. The `replace-keys` entry revoked their certificates. Thus, each device then posts a `device` entry for itself again, signed by the new identity key, before its changes are valid (since 2026-12-20).
- **Listed from the logs:** Settings → Devices also shows each of your certificates in the log of a workspace that the server did not show in its list. Thus, a server cannot prevent you from seeing a device that it certified with a stolen key. If you report that device as lost, this revokes it (since 2026-12-20).

### Data on the device

- **What the device stores:** the decrypted SQLite copy, the device keys and the unlocked UMK. They are in the private file system of the browser, and the lock of the device itself gives them protection (round 2).
- **The optional app PIN or passkey prompt** only covers the app until you complete it. Your data is not encrypted under it.
- **Signed out, expired or revoked:**
  - A sign-out wipes the copy.
  - A session that only expired keeps the copy: when you sign in again, the device continues from where it was.
  - If a different device revokes a device, the revoked device gets this information (`device_revoked`) on its next request, and it wipes itself.
- **"Wiped" is best-effort.** A device that is never online again keeps its copy.

### The device's own storage

- **Databases:** SQLite (its official WebAssembly build), through its private-file-system pool.
  - One database holds these items of the device: its account, its keys, its unsent changes ("the outbox"), its "needs attention" list, its pending joins, a pairing while this device waits for approval, and its notifications.
  - **Notifications** are kept on each device for 90 days, read or unread there. The device records them only from the changes that it applies after the point where its first sync of each workspace ended. Thus, a new device starts with no notifications, and a copy that the device reads again from the start does not record a notification two times.
  - Each workspace has its own database: its control entries, its keys, each change as decrypted (the history), and the current state of each entity, field by field.
  - `PRAGMA user_version` counts the schema steps that the device applied, thus a new step is a migration.
- **In memory instead:** workspaces where the member cannot write (viewers, or a custom role with no scopes, keep no saved copy), and all data in a browser that does not let the app use the private file system (Safari's private windows). Those devices build the data again from the log each time, and a private window signs out when it closes.
- **One tab leads:** a Web Lock selects one tab on each device to hold the databases and to send and receive data with the server, which includes live updates. Other tabs send their calls to it, and when it closes, the next tab replaces it. If the old leader possibly ran a call before it closed, the call is sent again only if it causes no problem to run it two times. Each other call of this type, for example an invite, is reported, so that the person can examine it and try it again.

---

## The workspace log

Each workspace has **one log**, in one order. The log holds two types of entries. The server gives each entry a number from one sequence (`seq`) for each workspace:
- **Control entries** tell who may do which action: membership, roles, invites, key rotations, and the device and key events of members. They are signed and the server can read them, because the server must use them to enforce membership and scopes.
- **Data changes** are the content of the workspace: spends, heads, accounts and other content. They are encrypted and signed.

**Why one log:** the validity of a change comes from the entries before it. For example, was its author a member at that point, and was its device trusted at that point? With one order, "before" has the same meaning on every device.

### Control entries

Each control entry has a signature from an identity key, under the label `tallybound/control/v1`. It also contains the hash of the previous control entry. Thus the control entries make a chain in the log.

| Entry | Contents | Signed by |
|---|---|---|
| `create` | Workspace ID, `kind` (`personal` or `household`), the identity and exchange public keys of the creator, and the commitment to the first workspace key. The creator is the first earner | The creator |
| `invite` | Invite ID, the role that the invite offers, the expiry, and the public half of the invite key (`invite_pk`). The invite key comes from a secret, and only the link contains that secret | An earner |
| `cancel-invite` | Invite ID | An earner |
| `join` | The user ID of the new member, their identity and exchange public keys, the invite ID, and the join proof (these items, signed with the invite key) | The earner that admits the member |
| `role` | The member and their new role: a preset (`viewer`, `spender`, `earner`) or the ID of a custom role | An earner |
| `define-role` | A custom role: its ID, its scopes (`entity:action`), and its name (encrypted with the workspace key) | An earner |
| `remove` / `leave` | Member | An earner, or the member |
| `rotate` | The new epoch number and the commitment to its key. The new key, sealed to each member, is kept next to the entry | An earner |
| `device` | One of the device certificates of the member: device ID, signing and exchange public keys, notification public key, name. Only one for each device ID (`duplicate_id`). The exception is a certificate that a `replace-keys` revoked: the same device (the same signing key) may get a certificate again, under the new identity key | That member |
| `revoke-device` | Device ID, and if it was reported lost or stolen | That member |
| `replace-keys` | The new identity and exchange public keys of the member, signed by the old identity key and by the new identity key (D7). It also has `keep`, the device that reports it, which is one of the current devices of the member (`not_own_device`). It also revokes the other current certificates of the member (since 2026-12-20) | That member |

**Fanning out:** the device of a user posts the user's own events (`device`, `revoke-device`, `replace-keys`) into **every** workspace that the user is a member of. The certificate of a device must be in the log of a workspace before the changes of that device in that workspace are valid.

**The server** examines the structure, and makes sure that each signer has the necessary role. It refuses entries that are not valid.

**A personal workspace** accepts only viewers. Its owner stays its earner, and the owner cannot leave. No person can remove the owner.

**Devices examine every control entry from `create` onwards.** This check includes the signatures, the role of the signer at that point, and the proof in each `join`, against the `invite_pk` in its `invite`. The server also examines the proof, because this check does not need a secret.

**If the checks find a problem,** the app stops the sync of the workspace and shows "Cannot verify. Syncing stopped". After that, it does not apply changes.

**"At least one active earner"** has the same enforcement: devices refuse each entry after which there would be no active earner, and the server also refuses it.

### Inviting someone (D1)

1. **An earner creates the invite.** The device of the earner makes a random 128-bit secret, and derives the invite key from it. Then it posts an `invite` entry that contains only the public half of the key. Then it makes a link: `https://<server>/join/<workspace-id>/<invite-id>#<secret>.<create-hash>` (see [Formats only devices read](#formats-only-devices-read)).
   - `create-hash` is the hash of the `create` entry of the workspace.
   - Browsers do not send the part after `#` to the server at any time.
   - The link can be shared by different methods, for example in person or in a message.
2. **The invitee examines the workspace.** The invitee opens the link, and signs in or signs up. Then the device of the invitee:
   - Gets the control entries of the workspace.
   - Makes sure that they start from a `create` entry with the hash in the link, and that the chain is valid.
   - Makes sure that they contain this `invite`.

   If the server makes a false workspace, that workspace does not pass this check. Thus the server cannot deceive the invitee.
3. **The invitee sends a join request.** The device of the invitee derives the invite key from the secret in the link. With that key, it signs its user ID and its identity and exchange public keys (the join proof). Then it posts a join request. The server examines the proof, so a person who does not have the link cannot use the one request of the invite.
4. **The device of an earner admits them automatically (D9).** The first device of an earner to open tallybound after the request comes does this, and it does not ask the earner. The cause is that an earner made the link, and at that time made the decision to give an invite to this person. The device of each earner can do it, because for the check, only the `invite` entry is necessary. That device:
   - Makes sure that the invite did not expire. Here, a request that the invitee made in time stays valid for 7 more days.
   - Examines the proof against `invite_pk`. This shows that the keys came from a person who has the link, not from the server or a member.
   - Posts the `join` entry, with the proof in it, so the server and every device examine it again.
   - Seals the workspace keys to the exchange key of the new member, for every past epoch (D8).

**While they wait:**
- **The invitee sees "Waiting for approval".** It tells the invitee that the app sent the request, and that the device of an earner must open tallybound to complete it. The invitee can close the app and come back.
- **The earners of the workspace get a push with no details:** "Someone asked to join one of your workspaces. Open tallybound to let them in." The server knows that a request waits, but it cannot name the workspace or the person, because these are encrypted. When the earner opens the app, the app shows the details.
- **Join requests do not become stale.** If the invitee makes a request before the invite expires, the request stays valid for 7 more days. Thus, if an earner opens the app late, this does not break the request. The exception is a canceled invite (next).

**Only the link holds the secret of an invite.** The log has only the public half of the invite key. Thus a person who reads the log cannot use an open invite, and this is also true if that person has every workspace key. But a person who made or saw the link can use it. For this reason:
- **A `cancel-invite` cancels one.** Each earner can post it. (Until 2026-12-14, the member who made the invite could also post it after that member was no longer an earner. Now, a role change that moves them from earner to a different role cancels the invite first.) A cancel only removes access, so it does not need a fresh password check (D6). If an invite was used or canceled, it cannot be canceled again (`invite_unusable`). If a link is lost, the app cannot show it again, because only the link holds the secret. In this case, cancel the invite and make a new invite.
- **These cancel every open invite:** a `remove`, a `leave`, a `role` that moves an earner to a different role (since 2026-12-14), a `replace-keys`, and a `revoke-device` reported lost. Without this, some persons could use a link that they saw before, under a new account. These persons are a member who was removed, a member whose role changed from earner to a different role, or a person who has a lost device or a stolen identity key. Then a device would admit them automatically (D9) with every key (D8), and also with the new key.
- **A rotation does not cancel an invite,** and to make an invite, it is not necessary to wait for a due rotation. The cause is that no workspace key protects an invite.
- **The server tells the invitees who wait:** it marks the requests that wait for a canceled invite as void, so the invitee sees that the invite was canceled. After that, the link does not work.
- **Every device enforces it,** as a validity rule (`invite_unusable`). Thus the device of an earner does not admit a person through a canceled invite, and the list from the server does not change this.

**Limits on the link:** the first person who opens an unused link gets the seat. Invites expire after 7 days, and each invite works one time.

### Roles and scopes

- **Roles are sets of scopes.** A scope is an entity type and an action, for example `spend:create`.
- **The server enforces scopes** on every data change. It uses the envelope, which it can read.
- **Devices enforce them as well,** and they read the role of the author from the control entries before that change in the log. This is the check that the server cannot fake.
- **The presets:**
  - `viewer` writes no changes, but since content rules version 25 it writes `export:create`, the note that they made an export.
  - `spender` may create, update and delete `spend`, `refund`, `transfer` and, since 2026-12-19, `emi`. Since 2026-12-20 (version 16), it may also create, update and delete `debt` and `settle`. Since 2026-12-20, it may also create `import`, and create and update `columns`. Since 2026-12-23, it may also create, update and delete `view`, and create `export`.
  - `earner` may do all actions (`*`). This includes the undo of an import (`import:update`) and, since content rules version 26, the use of the SQL console (`console:create`). A custom role may also have this scope.
- **The names of custom roles are content,** so they are encrypted. The server can read their lists of scopes, because the server must use them.
- **Display names:** each member sets their own display name, in each workspace, as a `profile` entity whose ID is their user ID. Each member may create and update their own display name, and this includes viewers. No other member may do this, and this includes earners. No person deletes a display name. The server and the devices enforce this, as part of rule 2. Devices show the username that the server reports only as a fallback, with a label that tells this, because the server could change the usernames.

### Data changes

```
change = {
  envelope:   bytes   # canonical CBOR, readable by the server, signed and bound to the ciphertext
  ciphertext: bytes   # XChaCha20-Poly1305(workspace key[epoch], nonce, payload, ad = envelope)
  nonce:      24 bytes
  signature:  64 bytes  # Ed25519 by the device, over "tallybound/change/v1" ‖ envelope ‖ nonce ‖ ciphertext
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

**Stored by the server** with each change, outside the signed bytes: `seq`, and the time when the change came to the server. The server also keeps the `entity_id` that it read from the envelope, so it can tell who added an entry (see [Push notifications](#push-notifications)).

**Released recurring entries** are the changes with no `device_seq`. Devices apply the rules for queued changes to them.

**Unsent changes** wait in the outbox of the device, with the `seen_seq` and epoch from when they were made. The device signs them when it sends them. If the log holds a change already (the answer to its send was lost), the device removes it from the outbox and does not send it again.

### Ordering and merging

- **Order:** devices apply entries in `seq` order. Devices do not use device clocks.
- **Merging edits:** "last write wins per field" means that a field gets its value from the valid change with the highest `seq` that set that field.
- **Conflicts:** if two valid changes to one entity set fields that overlap, and no author saw the other change (`seen_seq` lower than the `seq` of the other), the entity is flagged for review, as decided.
- **Duplicates:** devices ignore a valid `create` for an entity that already exists. Thus recurring occurrences and mirrors are not applied two times, and it is not necessary to use change IDs again.

### Validity: the same answer on every device

A data change is accepted only if all these conditions apply at its position in the log:
1. **Device:** the `device` entry of the device is earlier in the log, and there is no `revoke-device` for it before this change. The signature verifies against that certificate.
2. **Author:** the author is a member at this point, and their role has a scope that covers `entity_type:action`. The spender preset covers `debt` and `settle` from version 16. The `*` of the earner covers all. For a `restore`, the scope for `entity_type:create` is necessary: a person who may add a record may restore it, so roles do not have a restore scope.
3. **Epoch:** the epoch was current at `seen_seq`, or it is the current epoch. This lets offline work from before a rotation be accepted.
4. **Content:** the change obeys the content rules, for example entries that balance or an account that is open. The rules apply to the data as it is after every earlier valid entry.

**Why every device agrees:** each check uses only earlier entries in the log. It does not use the clock of the device or other local data.

**Content rules version 7 (2026-12-17)** adds the types `group`, `head` and `move`, which earners keep, and `spend` and `refund`, which spenders also record. A spend or refund contains `amount_head` when the currency of its account and the currency of its head are different. The record of the workspace gets `month_day`, which is set one time: an update may add it while it is absent, and after that, no change can change it. The record also gets `ratio`, a list to which entries can only be added: each entry is a day and the share of every member, out of 10,000. The rules are in `client/src/content.ts`.

**Version 7, changed in place (2026-12-18),** before any copy of the app ran it, for the months of step 3:
- **A `head` gets `from`,** the day when the device that added the head added it. It is necessary, and it does not change. The first month of the head is the month that contains that day. Thus every device agrees on it, and the clock of the device does not change this, because no device uses `client_time` for validity.
- **A target gets `refill`,** which is necessary for targets. It is yes when money that is spent early is saved again, and no when the money that is put in counts. Other heads cannot have it set to yes. The month of the target (`by`) must be the month when the target is added, or a month after it.
- **A target gets `choices`,** the answers when the target is reached, or when its month passes and the target is short. It is a list that only gets more entries, and each change adds to the latest list. Thus, if two answers are sent at the same time, the second is refused (`already_answered`). Each entry has `month` (the first day of the month that it answers for) and `choice` (`pause`, `raise`, `stop`, `rest` or `more_time`). `raise` contains `target`, more than the last target. `more_time` contains `by`, after the last `by`, and `raise` may also contain `by`. Earners may add choices to a head that was used, and this is the only change that a used head accepts, other than a change to its group. Each device calculates from its own date if the app asks about a target. The rules examine only the list.

**Content rules version 8 (2026-12-18)** adds the income check of step 3:
- **The record of the workspace gets `expected`,** the expected income: a list of `{from, amount}`, where `from` is the first day of a month. It is set one time, and the month's day and the main currency must be set before it. A future version will add to the list. After the main currency is set, it cannot change (`already_set`).
- **`amount_main`,** an amount in the main currency of the workspace, is added to three types. These are a `head` (its amount, or the target of a target), a `move` with one end at "Not yet given to a budget head" (fixed, as the other fields of a move are), and `income`. It is necessary when the currency of the head or of the account is not the main currency (`missing_field`), and it is refused when it is the main currency (`bad_field`). A move between two heads does not have it.
- **A new type, `leftover`,** which earners keep: `month`, the first day of a month that ended, and `account`, the account that holds the money that stayed from that month. The two fields are fixed, and a leftover cannot be deleted. The account must exist and be open (`no_account`, `account_closed`). It must be in the main currency, and it must not be a card or a loan (`bad_field`). One for each month: a second for the same month is refused (`already_answered`). Thus, if two answers are sent at the same time, the second is refused.

**Content rules version 9 (2026-12-18)** adds the Home of step 3 and its members (D2, D3):
- **A `head` of the new kind `home`,** your Home head, in your own books. It has `household` (the ID of the household, fixed, and refused on all other kinds). Its `currency` and `minor` are fixed, as on all heads, and it has a name and a group. It has no plan: an amount, a target, shares and the other plan fields are refused (`bad_field`), and the month's day is not necessary for it. One for each household and currency (`already_set`). It cannot be deleted (`not_deletable`), and no head changes to or from this kind (`bad_field`).
- **A new type, `share`,** your share of the budget heads of a household for one of its months. Your own device writes it into your books. Its fields are `head` (your Home head) and `month` (the first day of the month of the household), which are fixed, and `amount`. It also has `heads`: each budget head of the household by `name`, with your part of it as `amount`. These parts add up to `amount` (`bad_field`). As an option, it has `amount_main`: its amount in the main currency of your books when the head is in a different currency, at the rate of the household (0: none). Its head must be a live Home head (`no_head`), and there is one for each head and month (`already_set`). It is updated when the month of the household changes, and its amount is the money of that month for your Home head.
- **The account of a member accepts the `spend` and `refund` of the household,** and also transfers (`member_account` before version 9).
- **The copy of the owner, `moved`, gets** `kind` (`transfer`, `spend` or `refund`, fixed), `spent_on` (the budget head of the household, only for a spend or refund), `head` (your Home head, which must be live: `no_head`) and `amount_head`. `amount_head` is in the currency of that head when it is different from the currency of the account (necessary then, and refused if not). A copy that names a head comes out of that head, signed as held: money given to the household lowers it, and money that comes back increases it.
- **A `head` with its own shares gets `reshared`:** a list of `{from, shares}` that only gets more entries, as the ratio of Home does. Each `from` is after the last `from` and after the `from` of the head, and every member is in it one time (`bad_shares`). A used head also accepts it, when the members change.


**Content rules version 10 (2026-12-18)** adds the long-term money of step 3: which accounts hold the money of a long-term head. A long-term head is a yearly, every-few-years or target head. An account can hold this money when it is the workspace's own account (not the account of a member), in the currency of the head, and not a card, a loan or an owed account. Every device calculates from entries the amount that an account holds for a head. This amount is not written:
- **A `transfer` gets `head`,** the long-term head that it is for (live and long-term, if not `no_head`). At least one side must be an account that can hold it (`bad_field`). It can be added to a transfer after the transfer is made, and changed, but not removed. The side that the transfer goes into gets the amount that it moves, if that account can hold the head. The side that the transfer goes out of loses at most the amount that that account holds for the head. The rest was money for the head that no account held at that time. Devices apply entries by date, `held` first.
- **A `spend` or `refund` on a long-term head,** from an account that can hold it, decreases or increases the amount that the account holds for that head. This amount may go below zero: then the head owes the account.
- **A new type, `held`,** the amount that an account had for a head before tallybound, which earners keep: `head`, `account` and `amount`, all fixed. It can be deleted and added again. There is one live `held` for each head and account (`already_set`). It has a random ID, so a deleted one can be added again. The account must exist, be open and be able to hold the head (`no_account`, `account_closed`, `bad_field`).
- **An account cannot close while it holds, or is owed, an amount for a head** (`holds_money`). A head cannot be deleted, or become monthly, while a transfer or a `held` names it (`head_used`).

**Content rules version 11 (2026-12-19)** adds the EMIs of step 3. A new type, `emi`, which spenders also record: one entry, one amount, as the bank shows it.
- **Its fields:** `loan` (fixed) and `account`. `amount` is in the currency of the two accounts, which must be the same. `principal` is the part that decreases the amount owed, no more than `amount`, and the rest is interest. `due` (fixed) is the day when the EMI that it pays became due. It is necessary on a loan with a schedule and refused on a loan without one (`missing_field`, `bad_field`), and there is one live `emi` for each loan and day (`already_set`). It also has `date` and `note`.
- **Paid, on a loan taken:** `head`, a live budget head (`no_head`), with `amount_head` when its currency is different, as for a spend. The account loses `amount`, the balance of the loan increases by `principal`, and the head loses `amount`. In the sum of Books, it counts as money that went out of the accounts, as the head counts it. Thus "Not yet given to a budget head" does not move.
- **Received, on a loan given:** no `head`. It has `whose`, a member (`missing_field`, `not_member`), and `amount_main` for the interest when the account is not in the main currency and there is some interest. The account gets `amount`, the balance of the loan decreases by `principal`, and the interest is income.
- **The accounts:** `loan` must be a loan. `account` must be one of the workspace's own accounts, open, and not a loan or an owed account (`bad_field`). It must not be the account of a member (`member_account`).
- **The device calculates the principal** when the EMI is recorded, from the amount that is left before its day, and keeps it. The person who records it may type the principal from the lender as an alternative. A change of terms after that does not change it.
- **The scopes of spenders get `emi`,** and when a different person changes or deletes your EMI, this alerts you, as for spends (`entry-changed`, `entry-deleted`).

**Content rules version 12 (2026-12-20)** adds the import of step 3. The device reads the file, and does not send or keep it. The data that is saved is the entries of the file, sealed as usual.
- **`import`** (spenders too, not deletable): `accounts` (fixed), 1 to 100 of the workspace's own accounts, each one time, live, open and not a loan (`no_account`, `account_closed`, `bad_field`). `rows` (fixed, positive) is the number of entries that it saved. `undone` is set one time when an earner undoes the import (`import:update`), and it is the number of those entries that the undo deleted, no more than `rows`. The name of the file is not kept (`bad_field`).
- **An entry that it adds names it:** `spend`, `refund`, `transfer` and `income` get `import` (fixed). On create, the import must exist and must not be undone (`no_import`), and one of the accounts of the entry must be in the accounts of the import (`bad_field`).
- **An imported spend may wait for its budget head:** from version 12, a `spend` without `head` is valid only when it names an import (`missing_field` if not) and has no `amount_head` (`bad_field`). It counts in no head until a person gives it one, with an ordinary edit. A refund must have one, as before.
- **`columns`** (spenders too, not deletable): how the app reads the bank files of an account, shared by the devices of every member. `account` (fixed, live, not a loan, one record for each account: `already_set`), `amounts` (`two`, `signed` or `drcr`), `names`, and `date_format` (`dmy`, `mdy` or `ymd`). `names` is a map of `date`, `out`, `in`, `amount`, `drcr` and `note` to the headings of the file, each of 1–60 characters. It contains the date and the columns that its `amounts` needs, an optional note, and no other columns (`missing_field`, `bad_field`). It is changed as a full record when the file of the bank changes.
- **Sent in batches:** devices send at most 500 entries of an import in each request, because the server accepts bodies of up to 5 MB. If a batch deletes more than one entry of a person, for example an undo of an import, it alerts that person one time (`entry-deleted`), not one time for each entry.

**Content rules version 13 (2026-12-20)** adds the stickers of step 3. The device calculates each sticker from the recorded data. No sticker is stored.
- **The switch:** the `workspace` record gets `stickers` (true or false, absent means on). It is the setting of the user, so it applies on all the devices of the user. It is valid only on the record of a personal workspace, the record without a name (`bad_field` on the record of a household).

**Content rules version 14 (2026-12-20)** comes from the third review.
- **`columns` gets `decimal`** (`dot` or `comma`, optional, absent means `dot`): how the bank files of the account write amounts, "1,234.50" or "1.234,50".
- **Long-term money's holdings, same-day order:** the amount that an account holds for a long-term head is folded in date order. From version 14, entries on the same day go in log order (the first accepted `create` of each record). Before version 14, held amounts went first, then transfers, spends, refunds and EMIs. The fold is in `content.ts`, and every check that uses it shares it.
- **A `leftover` names an account that does not owe money:** from version 14, an own-type account marked `owed` is refused (`bad_field`), as loans and cards were before.

**Content rules version 15 (2026-12-20)** adds a way to restore records, the first part of step 4.
- **A new action, `restore`:** a deleted record comes back as it was when it was deleted, with its fields as they were last changed. It has no fields, but the restore of a budget head has one: `from`. This is a day after its old `from`, usually the first day of the next month of the person who restores it. The head starts again empty from the month of that day, as a new head would (`missing_field` without it, `bad_field` for other fields or an earlier day). A `create` for a record that exists, deleted or not, is accepted and ignored as before, because recurring occurrences and copies use this. Thus, to restore a record, a new action was necessary.
- **The types that can be restored:** `transfer`, `income`, `spend`, `refund`, `emi`, `head` and `group` (`not_restorable` for other types, and before version 15). The record must exist and be deleted (`no_such_entity`, `not_deleted`).
- **Examined as a new record:** its fields go through the create checks of the type, as they are at the position of the restore in the log. (The answers of a target and the subsequent shares are not examined again, because they were examined when they came.) Thus the restore can be refused, with the code of that check. For example, a target whose month is before its new first month refuses it, and so do a closed or deleted account, a deleted budget head or group, and a head whose group is not there. If the group of a head was also deleted, the head is restored after its group, in two changes.
- **What follows it:** the copy of a household entry in the books of a member, and the holdings of a long-term head, are calculated from the entry. Thus they come back with it.

**Content rules version 16 (2026-12-20)** adds debts between members, the second part of step 4. A debt does not change the books of a person. A settling by transfer is also an ordinary transfer.
- **A new type, `debt`:** `paid_by` paid for `paid_for`, who owes it. Its fields are `amount` (more than zero), `currency` and `minor`, `date`, an optional `note`, `batch` (an ID that the parts recorded together share, optional, fixed) and `recorded_by`. The two persons are fixed and different (`same_member`), and on create, the two persons are current members (`not_member`). `recorded_by` is fixed, and on create it is the author of the change (`bad_field`). Its amount, date and note may change.
- **A new type, `settle`:** `paid_by` paid `paid_to` back. It has the same fields, with an optional fixed `transfer` in place of `batch`. Each of the two persons can be a person who left. With a transfer, the transfer must be a live `transfer` (`no_transfer`) that moved the same amount from an account in the same currency (`bad_field`). Devices record the transfer first.
- **The author counts:** the content rules now see who wrote the change. A person whose role may add a `debt` records debts between all pairs of members. Only one of its two persons, or an earner, creates or restores a `settle`. Only one of its two persons, the person who recorded it, or an earner changes or deletes a `debt` or `settle` (`not_allowed`). A restore keeps the original `recorded_by`. Every device reads the same author from the signed envelope, so the devices agree, as before.
- **If a live settling names a transfer,** that transfer cannot be deleted, and its accounts and amounts cannot change (`settles_debt`). This applies whatever version the change contains, because settlings exist only from version 16.
- **Restoring** also covers `debt` and `settle`.
- **Calculated on the device, not written:** the amount that each pair owes in each currency. Debts and settlings go oldest first (date, then log order). Each one first clears the amount that the other person still owes, oldest first, and the rest stays open. If no amount of a debt is left, the debt is Settled.

**Content rules version 17 (2026-12-21)** adds recurring entries, the third part of step 4.
- **A new type, `rule`:** it has these fields:
  - The entry that it posts: `kind` (spend, income, transfer or EMI) and `entry`, the fields of the entry without its date.
  - How often it posts: `every` 1 to 999 `unit`s (days, weeks, months or years), from `start`. A day from the 29th to the 31st falls on the last day of a shorter month, or `last_day` keeps the rule on the last day.
  - `weekends`: keep, the Friday before, or the Monday after.
  - `ask`: the rule waits for a yes.
  - `tz`: when its day starts.
  - Optional `once`: one-offs by date, skipped, or with different amounts, day or note.
  - `ends`: no date on or after it.
  - `failed`: the date and code that stopped it.
  - `follows`: the rule that it continues from.
  - The entry that it posts and how often it posts are fixed. A change from now on ends the rule, and starts a new rule that follows it.
  - On create, `entry` must be a valid new entry of its kind, with the date `start`.
  - An EMI rule asks first, and follows the schedule of its loan, not every and unit. It names only the loan, account, budget head, whose and note.
- **Who:** the control rules accept `rule` and `due` from each person whose role may add a spend, income, transfer or EMI (a mirror of the check of the server). Then the content rules refuse an author whose role may not add the kind of the rule (`not_allowed`).
- **An occurrence** is an entry that contains `rule` and `rule_due` (the date before any weekend move), the two fixed. On create, its ID must be the ID derived from the two (`wrong_entity_id`). Its rule must be live (`no_rule`) and make that date (`not_due`), and that date must not be skipped (`skipped`). Its fields must be the same as the fields that the rule posts on that day, with the one-off of that date (`not_as_rule`). For a rule that asks first, the fields are the confirmed fields, when its `due` exists and is not skipped, or on the first date of the rule. The `due` of an EMI is equal to its `rule_due`.
- **A new type, `due`:** `rule` and `rule_due`, fixed, under the ID derived from the two with its own tag. It is only for a rule that asks first and makes that date. `skipped` may be set, but no person may unset it. A `due` is not deletable.
- **IDs** are the first 16 bytes of BLAKE2b over the ID of the rule and "entry:" or "due:" with the date. Thus two copies of an occurrence are one record, and the second copy is ignored.
- **Restoring** also covers `rule`.

**Content rules version 18 (2026-12-21)** adds reminders, the fourth part of step 4: two fields on the own record of a personal workspace. These fields are refused on the record of a household (`bad_field`), as the stickers switch is. `remind_at` is the time when reminders come, "HH:MM". `remind_off` lists the kinds that are off, each one time: `waiting`, `day_before` and `emi`. The due dates of cards come with their own version.

**Content rules version 19 (2026-12-21)** adds the dates of cards, the last part of step 4.

- **The days of a card:** `statement_day` and `due_day` on an account, each 1 to 31, the two or none of them (`missing_field`), only on a card (`bad_field`). If a month does not have that day, the day is the last day of that month. A statement is due on the first due day after its statement date, in the same month or in the next month.
- **A statement record** (`statement`) for a card with days: `account` and `date` (fixed) and `minimum` (the minimum due, typed from the statement, 0 for none). Its ID is derived from the card and the date (`statement ID` under Byte layouts). Thus there is one record for each statement, and the number of devices that type it does not change this. The date must be the statement date of the card in its month (`not_due`), and the ID must be the derived ID (`wrong_entity_id`). It cannot be deleted. In a household, a person who may record transfers may write one, as the control rules say.
- **The amount that a statement owed, the amount paid and the amount left** are calculated from the log, and are not stored. Owed is the balance of the card at the end of the statement date. Paid is the transfers into the card with a date after that. Left is the difference.
- **Reminders:** `remind_off` may also list `card` from this version.

**Content rules version 20 (2026-12-22)** adds budget models and drafts, the first part of step 5. Every change to the money of the budget goes through a draft. When a draft is made live, the full budget from its month is saved.

- **A draft** (`draft`): `month` (the first day of a month, by the month's day of the workspace, `bad_field` if not), `reason`, `base` (the model that it was planned from, if there is one), and optional `expected` (0: as live) and `ratio` (shares, []: as live). `live` is set when the draft is made live. After that, the draft cannot change (`already_set`) or be deleted (`not_deletable`).
- **The budget head of a draft** (`draft_head`): `draft` and `head` (fixed, not a Home head: `no_head`), under an ID derived from the two (`draft head ID` under Byte layouts, `wrong_entity_id`), with some or all of `amount`, `every`, `target`, `by`, `shares`, `amount_main`, `note` and `answer` (the answer of a target: `choice`, with `target` and `by` as the choices of a head have them, {} for none).
- **A model** (`model`): `from`, `reason`, `draft`, `base`, `heads` (each budget head by its ID in hex, with the values that it gets from then, and the note and answer of a changed head), `ratio`, `expected` and `changed` (the heads that it changed, and `expected` or `ratio`), all fixed. A model is not deleted. A month reads the latest model from on or before its start. Before the first model, a month reads the fields of the records.
- **Who:** the control rules accept the three types from each person whose role may update a budget head (a mirror of the check of the server).
- **The name of a used budget head** may change, as its group could.

**Content rules version 21 (2026-12-22)** adds merge, split, pause and close for budget heads, the second part of step 5. These are more fields that the head of a draft or model may contain.

- **`stop`:** `how` is `merge`, `split` or `close`. A merge or split has `into`: heads with their `part` (1 to 10,000, and the parts add up to 10,000). A merge names one head. Each must be a live budget head, not a Home head and not the head itself (`no_head`), in its currency (`bad_field`). In a draft, {} is none.
- **`paused`:** true or false. Subsequent models keep it, as they keep an amount.
- **Calculated on the device, not written:** a head that stops has no months from the month of its model. The money that it had then goes into the heads named, by their parts. Its entries with a date from then count in the first head named. If the head is closed, a head is necessary for these entries. If a head is not at zero on the first day of the month of its close, the close does not occur.

**Content rules version 22 (2026-12-22)** adds what-if scenarios, the third part of step 5: a `scenario` record, only for earners, like a draft.

- **Fields:** `name` (text), `income` (a count, in the main currency), `places`: up to 60, each exactly one of `head`, `group` or `account` (a reference), with exactly one of `amount` (a count), `part` (1 to 10,000 of the income) or `rest` (true).
- **Checks:** each place one time, `rest` at most one time. A head must be live and not a Home head (`no_head`), a group must be live (`no_group`), and an account must be live (`no_account`).
- **Deletable,** and not shown in the Log. The projection is calculated on the device from the models and a draft. No data is written for it.

**Content rules version 23 (2026-12-22)** lets the month's day change, the fourth part of step 5, with two more fields on the record of the workspace. For the two fields, `month_day` must be set first (`missing_field`).

- **`days`:** up to 120 of {`from`: "YYYY-MM", the first month that it is for, and `day` (1 to 31) or `rule`: "last_working"}, oldest first. The last working day is the last Monday to Friday of the month before the month that it starts.
- **`early`:** up to 400 of {`month`: "YYYY-MM", and `on`: a date}, oldest first. That month starts on `on`, up to 7 days before its planned start.
- **Checks:** around each change and early start, each month starts after the month before it (`bad_field`). The device that writes it examines which months did not start yet.

**Content rules version 24 (2026-12-23)** adds tags, the main-currency amount of a spend and of a transfer, and saved views, the second part of step 6. The spender preset gets `view:create`, `view:update` and `view:delete`, on the server and on every device.

- **`tags`** on `spend`, `refund`, `transfer` and `income`: up to 30, each one time. Each tag has up to 50 characters of lower-case letters (from all scripts) and digits, in words that single hyphens join. `[]` removes all of them. The entry of a recurring rule may contain them, so each entry that the rule makes contains them.
- **The `amount_main` of a spend or refund:** necessary when its account is not in the main currency of the workspace, and if not, absent or 0. When its budget head is in the main currency, it is equal to `amount_head`. It is examined on a new spend or refund, and on a change to its `account`, `head`, `amount_head` or `amount_main`. It is not examined on a restore, on the entry of a recurring rule (the rule was examined when it was made), on the entry of an import, or on an imported spend that gets its first head. A spend or refund without it is not included in main-currency sums, and it is counted.
- **The `amount_main` of a transfer:** necessary when no side is in the main currency, and if not, absent or 0. It is examined as the `amount_main` of a spend is, on `from`, `to` and `amount_main`.
- **The `columns` of an import** may name a `tags` column.
- **`view`:** `name` (1–60 characters), `path` (the page: `/`, `/analytics/wide`, `/analytics/over`, `/analytics/pivot`, `/analytics/trends` or `/analytics/trends/` and an ID), `query` (its settings, the query string of the page, up to 2,000 characters), `who` (`me`, `all`, `roles` or `members`), `roles` (up to 50 presets or IDs of custom roles, only with `roles`), `members` (up to 200 user IDs of members, only with `members`: `not_member`), and `made_by`, the user ID of the author (`bad_field`), fixed. Its maker changes or deletes it. Each earner changes or deletes a view that is shared with other persons. No other person changes or deletes it (`not_allowed`). The device of every member holds every view, and shows each view to the persons that it names.

**Content rules version 25 (2026-12-23)** adds exports and the monthly reminder, the third part of step 6. Every preset gets `export:create`, viewers too, on the server and on every device.

- **`export`:** `kind` (`csv`, `json` or `db`), `day` (`YYYY-MM-DD`) and `made_by`, the user ID of the author (`bad_field`), all fixed. An export is not deleted. It is written when a person exports the full workspace on their device. The file stays on that device. If an export is made on or after the first day of a month, it ends the reminder of that month for every earner.
- **On your personal workspace's record** (only there: `bad_field`):
  - `my_exports`: up to 400 of {`workspace`, `kind`, `day`}, your own exports of all workspaces, newest last.
  - `export_remind`: up to 1,000 of {`workspace`, and `until` (a time in milliseconds) or `off`: true}, each workspace one time.
  - `my_auto_export`: up to 1,000 of {`workspace`, `every`, `to`}, each workspace one time.
  - `remind_off` may contain `export`, which stops the reminder for every workspace.
- **On the record of a workspace:** `auto_export`, {`every`: `off`, `week` or `month`, and `to`: `download`, `folder` or `bucket`}, kept for automated exports in a future version. At this time, nothing runs them.

**Content rules version 26 (2026-12-23)** adds the SQL console, the fourth part of step 6. The scope `console:create` lets a member use the console. Earners have it (`*`), and a custom role may get it. No data that is written to the copy of the console gets to the server at any time. The copy is made and run on the device.

- **`view` on the page of the console:** `path` may be `/analytics/sql`, a saved query, with its SQL in `query`, up to 8,000 characters (other views keep 2,000: `bad_field`). `vars`: up to 20 of {`name` (lower-case letters, digits and `_`, up to 40), `type` (`text`, `number` or `date`), `default` (up to 200 characters, optional)}, each name one time, only on a saved query (`bad_field`). To create or change one, `console:create` is necessary (`not_allowed`). Its maker may delete it without that scope.
- **`snippet`:** `name` (1–60 characters), `sql` (1–8,000 characters) and `made_by`, the user ID of the author (`bad_field`), fixed. Each person who has `console:create` creates, changes and deletes snippets. The server examines that scope, as it does for all records. If a server is installed without the console (`TALLYBOUND_SQL_CONSOLE` off), it refuses every snippet (`not_allowed`). To that server, saved queries are the same as all other views, so it keeps them. They show nothing without the console (since 2026-12-23, review C.3.6).

- **Console schema 1:** saved queries and snippets are synced records, and every member runs them against the tables of the console. Thus those tables are a contract of their own. They are defined one time in `client/src/exports.ts` (`SCHEMA`), and a test pins them. The same tables make the CSV export and the database copy. Schema 1 has `entries`, `accounts`, `heads`, `months`, `groups`, `entry_tags`, `members`, `currencies` and `changes`. Amounts are integers in minor units, each next to the column that names its currency. A column may be added to a table. But to rename or remove a table or column, or to change the type of a column, is schema 2, and it is noted here with the changes that saved queries must get (review C.3.1).

**Content rules version 27 (2026-12-23)** comes from the fourth review (A.23). A recurring rule with `last_day` must start on the last day of a month (`bad_field`). Before this version, a rule that was changed from now on could keep `last_day` from a start on the 15th, and post on the 31st. Changes under earlier versions keep the results that they had.

**Invalid changes are ignored everywhere.** The devices of the author list them under "needs attention".

**When a check finds a problem, a device does this:**
- **The workspace stops, as "Cannot verify. Syncing stopped"**, when:
  - A control entry breaks a rule, for example a `join` whose proof does not verify against the key of its invite.
  - A workspace key does not agree with its signed commitment.
  - There is a missing number in `seq`.
  - An entry cannot be decoded (bad base64, a missing field).
  - The `create` names a different workspace from the workspace in the request of the device, or it is not the `create` that an invite link named.
- **Ignored, but it keeps its position and is listed as an error of the server:** a data change that breaks rules 1 to 3, or that has the same `change_id` as a change that was accepted before.
- **Ignored, and listed under "needs attention" on the devices of its author:** a change that breaks the content rules (rule 4), or that the server refused when the device sent it.
- **A missing workspace key is withheld:** the keys of the device come with each page of the log, and the device reads them after the entries of that page. A rotation stores its keys with its entry. Thus a key that a page needs is always there, unless the server does not send it. In that case, the workspace stops as "Cannot verify".
- **"Check again"** makes the copy of the device again from the full log, after the workspace stopped. **"Check this workspace"** in Backups also replays the full log (see [Snapshots](#snapshots)).

**How the server uses rules 1 to 3:**
- **It refuses** entries that break them, with a stable code (`not_allowed`, `stale_epoch`, `device_seq_gap` and other codes). The full list is in `rules-v1.json`. Thus a correct server does not store such an entry.
- **The device uses the number again:** `device_seq` counts only accepted changes. After a refusal, the next change of the device uses the number of the refused change, and the device signs again all subsequent unsent changes.
- **If a device finds such an entry in the log,** the server did not obey the rules. The device ignores the entry, but the entry holds its position in the numbering.
- **Rule 4** (content) is only for devices: the server cannot read content.

**Rules versions:**
- **A `rules` number that is newer than the app knows:** the device does not apply more changes, and it tells the user to update the app.
  - **It examines this immediately after rule 1 and before rule 2.** Newer rules may give a role more scopes. Thus, if an app examined the role first, it would think that a newer change shows an error of the server, and it would ignore that change permanently.
  - **After rule 1,** so only a change that the device of a member really signed can stop a device. The server cannot stop a workspace with a false change that it made.
- **The minimum of the server:** the server refuses changes whose `rules` is below a configured minimum. Older apps can read, but they must update before they write.
- **The maximum of the server:** the server refuses changes whose `rules` is newer than the app that it serves knows (`rules_too_new`). If not, a member could write a change with a false future version and stop every device permanently.

### Detecting tampering by the server

| Server action | Detected? |
|---|---|
| It changes a change, its envelope or its signature | Yes: the signature does not verify |
| It adds its own change, member or device | Yes: there is no valid signature from a member, and no `join` signed with the key of an invite |
| It sends an old change again | Yes: the `change_id` is a repeat |
| It removes one change from a device, and the subsequent changes from that device to the same workspace come | Yes: a gap in the `device_seq` of that device. The app shows that the change "comes after a change from the same device, and that change is missing" |
| It moves an entry before or after a membership or device event, to change if the entry is valid | Partly: it can only select from the orders that agree with the `device_seq` and `seen_seq` of each device, but in those orders, it selects |
| It withholds all entries after a point, or shows different histories to different members | Not in v1 (see Limits) |

### Field history

Edit history comes directly from the log: every valid change to an entity, in `seq` order, with its author and device. When a person deletes an entity, that is also a change, so the entity can be restored (`restore`, content rules version 15). A `create` that was ignored is not part of its history. Devices show names (accounts, budget heads, groups, persons) as they were at each change. A restored record names them by ID, so it shows the names of today.

---

## Snapshots

- **What a snapshot is:**
  - The SQLite file of the workspace on the device at a given `seq`: every change with its verdict, the state, and the key of each epoch.
  - The current workspace key encrypts it, with secretstream (see "Snapshot file" above).
  - The device that made it signs it. The signature is over the hash of the encrypted file, the `seq` and the epoch.
- **Who makes them, and when (since step 7):** the device of an earner or of a spender makes them. The device does this if it applied the log from the start, or from a snapshot that it checked. Each device makes its own snapshot at the end of a sync that worked, in the background. It does this when its last snapshot is 7 days old, or when the epoch changed after its last snapshot. If a device started from a snapshot, that snapshot counts as its last snapshot. No device makes a snapshot before the log holds 500 changes. If a file is larger than the limit of the server (200 MB), the device does not upload it. The device records this in Status and tries again after 7 days. The devices of viewers hold no saved copy, thus they never upload a snapshot.
- **Who starts from one:** a new device starts from a snapshot, and a viewer's device starts from a snapshot each time it opens the workspace. They do this when the latest snapshot holds 500 or more changes that the device then does not replay. If a viewer's device last opened the workspace before the `seq` of the snapshot, it replays the log instead. Thus, it still gets the information about what occurred after its last visit. "Check again" and "Check this workspace" always replay the full log.
- **How a device checks one before using it:**
  1. It gets only the control entries of the log (`GET …/log?kind=control&after=0`, in pages, as for the log). It does a check of these entries in the same way as when it applies the log.
  2. From these entries, it makes sure of two things. The device of the snapshot was a current device of a member who could write at the `seq` of the snapshot. The log has a key commitment for the epoch of the snapshot.
  3. It does a check of the hash, and then of the signature of the device. It does these checks on the file as the file came to it. It does not use the hash that the server gives for the file.
  4. It opens the file and makes sure of these items:
     - The file holds the log up to that `seq`.
     - The control entries in the file are the same as the control entries of the log up to that point, with no difference.
     - The keys in the file match the commitments.

- **Checking a workspace (since step 7, PR 2):** "Check this workspace" in Backups replays the full log into a second copy. An earner's device also does this one time each month, for each workspace that has more than 500 changes. Then the device compares the second copy, table by table, with the copy on this device. It also compares the second copy with the latest snapshot, after it applies the log to the snapshot up to the same `seq`. If the copy on the device is different, the second copy replaces it. If the snapshot is different, the device that does the check immediately uploads a new snapshot to replace it. In the two cases, that device shows the problem until a person closes it. It also sends an alert to every other earner (type `snapshot`, with an `action` that ends with `:differed`).

  A device does not use a snapshot from a newer app (with more schema steps than this app knows), and this is not a fault. A device also does not use a snapshot that fails one of the checks. In that case, the device replays the log as before, records in Status which snapshot failed and why, and sends one alert to every other earner (type `snapshot`, below).
- **The rest of the log is kept.** The server keeps every change, thus history and audits are possible without snapshots.
- **Limit:** a new device trusts the contents of the snapshot. Thus, the device of a malicious member can upload an incorrect snapshot. Any device that has the full log can do a check of a snapshot: it builds the state again itself. "Check this workspace" in Backups does this.

---

## Key rotation

**When it happens:** when a member leaves or is removed, when a person reports a device as lost or stolen (under D7), and when an earner selects "rotate now".

**A rotation is due** after a `remove`, a `leave`, a `replace-keys`, or a `revoke-device` that reports a lost device, until the next `rotate`. The device of each earner makes a due rotation immediately when it syncs, and it does not matter who caused the rotation. Thus, when a member who is not an earner leaves or replaces their keys, an earner's device rotates the keys for that member. For a due rotation, a new password check is not necessary (D6), because the rotation only gives protection. But "rotate now" is still a sensitive action. The events that make a rotation due also cancel each invite that was open (see Inviting someone).

1. **An earner's device makes the next epoch's key.** It seals that key to the exchange key of each member who remains, and posts a `rotate` entry. The device of any earner can do this, and this includes the device of the earner who removes the member.
2. **New changes use the new epoch.**
3. **Offline work still lands.** If the author encrypted changes with the old epoch before the author saw the rotation, these changes are accepted (rule 3 above). Log entries always keep the key that encrypted them. Only snapshots are encrypted again, and the next snapshot uses the new epoch.
4. **Queued recurring entries:** the device that does the rotation writes them again under the new epoch (D5).
5. **Old epochs stay readable** to the members who remain. Under D8, new members also receive them.

**The departed member** keeps all the data that their devices had before. It is not possible to prevent this, and the app tells you this when you remove a member. The server tells only that person, through their account, when they left or were removed. It gives the time when the entry got to the server, and which of the two events it was. A removed member cannot read the log to find the entry themselves (since 2026-12-18, and their Home head shows the day).

---

## Recurring entries released by the server

- **When a rule is saved,** the device writes the occurrences that are due in the next 60 days as usual changes, which are fully signed and encrypted. Each occurrence also has a `release_at` time, which is not encrypted.
- **The server holds them** in a queue. At the `release_at` time, it gives each occurrence its `seq` and appends it to the log, as if the occurrence arrived at that time.
- **IDs:** the device derives the `entity_id` of each occurrence from the rule ID and the due date. Its `change_id` is new, as for all changes. If a device sends the occurrence first, while it is offline, the released copy is a `create` for an entity that exists at that time. Devices ignore that copy.
- **Queued changes have no `device_seq`**, thus changes in the queue that are withdrawn or not released yet never look like gaps.
- **Editing or deleting the rule** withdraws its items in the queue and puts new items in the queue. A withdrawal is a simple request, and the server can still release a withdrawn item. But that item has no effect, because each device accepts an occurrence only if its rule still makes that date with those fields. The device uses the rule as it is when the occurrence gets to the server (content rules version 17). A signed withdrawal is not necessary.
- **At most 1,000 waiting** for each member and workspace. The server refuses more (429, `too_many_queued`). Each run releases a maximum of 50 for each workspace, thus one workspace cannot make the others wait. If the log of a workspace fails the check of the server, the server does not include that workspace for one hour (since 2026-12-20).
- **Checking happens at release,** as for all other changes. The server drops the items in the queue of a revoked device. Every device ignores an occurrence that fails the checks at release (for example, because its author left). In the two cases, the next device of an earner that syncs puts them in the queue again under its own name. It uses new change IDs and the same entity IDs. When a member leaves, the rotation writes the items of that member in the queue again before release (D5).
- **"Ask first" rules** release a `due` record on the day, not the entry. Thus, no balance changes until a member confirms the entry with a usual change under the ID of the occurrence, or skips it.
- **Who queues** (since version 17): each device whose member may add that kind of entry. The device does this at each sync, for the next 60 days, and it sets the release of each item to 00:05 on its day in the time zone of the rule. A device can write a copy in the queue before the last change to the rule. In that case, the device of its author, or the device of an earner, withdraws that copy and puts it in the queue again. If a date goes past and nobody sent an entry for it, the first such device that syncs then writes the entry, if it still passes the checks. If not, that device stops the rule, and tells which date and why. If the server still lists a copy 2 hours after its release time, that copy will not be released. The device withdraws it and writes the entry itself (since 2026-12-23, review A.18). The devices count the 60 days in UTC, thus devices in different time zones agree on the last date in the queue (review A.19).
- **Alerts** that an occurrence in the queue owes a member (a spend from their card): the device seals them when it puts the occurrence in the queue. They are sent on its day, under IDs derived from its change. Each alert names the change (`change_id`). Thus, the server drops them when the change is withdrawn (by any person who may withdraw it), or when the change is dropped at release (since 2026-12-23, review A.24). They do not count in the 30 for each hour. If one of these alerts fails to go, the device withdraws its occurrence. Thus, the next sync puts the two in the queue again (review A.25).

---

## Push notifications

**With D4:**
1. **The device writes reminders ahead of time.** It seals each reminder to the notification public key of each member that the reminder is for. The message has no text (see "Signed, and no text", below).
2. **The server stores** the ciphertext and the send time.
3. **At the send time,** the server encrypts the ciphertext again with standard Web Push encryption, for each push subscription of the member, and sends it.
4. **The app's background worker** holds no keys. It gives the sealed message to an open tallybound tab, which opens it and writes the words. If no tallybound tab is open, the worker shows a fixed text (next paragraphs).

**Signed, and no text.** A sealed box does not tell who sealed it, and notification public keys are readable. Thus, the server can seal a notification of its own ("Your bank needs you to sign in again"). Also, a member can seal any words. Thus, the sealed message has no text. It has only the user ID of the sender, the time, and what happened (the workspace, the type and ID of the record, and the action). It also has the identity-key signature of the sender over `"tallybound/alert/v1" ‖ canonical CBOR {from, to, at, workspace, type, action, entity}`.

The background worker holds no keys. It gives the sealed message to an open tallybound tab, which opens it. The tab does a check of the signature with the identity key of the sender in the log of that workspace (the sender must be a member there now). The tab refuses a message that is more than two days old, and it writes the words from its own copy of the record. If the tab does not have the record yet, the words are "{Name} added an entry with one of your accounts. Open tallybound to see which." A message that fails a check shows the general text. If no tab is open, the worker shows a fixed text for a sealed message ("There is news from one of your workspaces. Open tallybound to see it.", since step 7. Before step 7, the text named a payment, but most sealed messages are not about a payment) (built 2026-12-18, step 3, and the recipient writes the text since 2026-12-20). The server accepts a maximum of 30 alerts from a sender in each hour (429). It counts only the alerts that pass its checks (since 2026-12-23), and it counts no alerts for an occurrence in the queue (see Recurring entries).

**What the sender controls (since 2026-12-23, review A.15).** The words start with the display name of the sender, in quotes (“Partner”). The name stops before its first punctuation mark. Thus, a name cannot look like the words of the app. The action is the action that the log of the recipient has from that sender for that record. Until the log has it, the words are general ("made a change to an entry"). A `remind` counts only when it comes from you. The device shows each alert only one time: it keeps the hash of the alert for 2 days, which is the maximum age of an alert. Thus, if a server sends an alert again, this has no effect.

**Alerts members send each other (since version 9).** A member can let the household use an account. A household spend, refund or transfer with that account sends an alert to that member, but not if that member made it. This occurs when the entry is added ("Partner paid ₹340.00 for Cabs from your Credit card", "Partner moved ₹35,000.00 from your Savings to Joint savings"), changed or deleted. The device that made the change seals what happened (not the words, which the owner's device writes). It seals this to the notification key of the owner, from the device certificate of the owner in the log of the household. Then it puts the alert in the queue, to send immediately after the change gets to the server. If a device records a change offline, the alert goes when the device sends the change. Notifications in the app lists it from the owner's copy of the log, not from the push, thus it is there even if the push never arrives.

**A snapshot that did not check out (since step 7).** The device that found it sends an alert to every other earner in the workspace, one time for each snapshot. The alert has type `snapshot`. Its `action` has the `seq` of the snapshot, the time when the server received the snapshot, and the cause. The cause is `"seq:ms:bad"`, or `"seq:ms:differed"` when a check found that the snapshot did not match the log. Its `entity` is the device that made the snapshot. The device of the recipient writes the words, and names the member of that device from its own copy ("Home's saved copy didn't check out", or "didn't match its log". "Made by “Partner”'s device on 20 Dec. Your devices use the log."). It lists the alert in Notifications, and the alert opens Backups. It is not possible to do a check of the alert against the log, because the alert tells only what the device of a different member found.

**Debts between members (since version 16)** send an alert, in the same way, to the two persons that a `debt` or `settle` names, but not to the person who wrote it. The device that wrote it seals the alert, thus the server knows only that one member sent an alert to a different member. The device of the recipient writes the words from its copy: "Partner paid ₹750.00 for you", "Partner settled ₹1,250.00 with you", "Partner recorded that you paid ₹500.00 for them", and when a person changes, deletes or restores a debt, "Partner deleted a debt of ₹750.00 between you and Housemate".

**Your own reminders (since version 18).** The devices of each member write the reminders of that member, sealed to that member, at each sync, for the next 60 days. These are the reminders:
- An entry that waits for a yes, on its day.
- An entry that a rule adds by itself, on the day before.
- An EMI that no rule pays, 3 days before and on the day (in a household, to its earners).
- From version 19, the statement of a card while some of it is still to pay, 3 days before and on its due day (in a household, to each person who may record transfers).

In a household, the reminders of a rule go to the person who made the rule. The server sends each reminder at the time that the member selected in Settings (09:00 until then), in the time zone of the device that wrote it. If that time is in the past, the server sends it immediately. Its message is the same signed message without words as an alert. It has type `remind`, the kind, date and timing in `action`, and the rule or loan as `entity`. Thus, the device that opens it writes the words from its copy, as the data is at that time ("Rent: recorded"). Its ID is derived from the workspace, the record, the kind, the date and the timing. Thus, a device sends it again only when its time changes, and any device of the member withdraws a reminder that is no longer due. Reminders to yourself do not count in the 30 for each hour that a sender may send to others. A maximum of 2,000 reminders that are not sent yet may wait for each member (`too_many_reminders`).

**Alerts for what the server can see.** The server can read control entries, devices and join requests. Thus, it sends these alerts itself, as a type with no other content. The app's background worker shows a fixed text for each type. For a type that it does not know, it shows a general text ("Something changed in tallybound. Open it to see what."). The cause is that an app that did not reload may get the types of a newer server. The server sends each alert when its change commits:

| Type | When | To |
|---|---|---|
| `join-waiting` | A person asks to join | The workspace's earners |
| `member-joined` | A `join` gets to the server | The workspace's other members |
| `let-in` | A `join` gets to the server | The person who got access |
| `invite-cancelled` | A request that waits is canceled (`cancel-invite`, or an entry that cancels every open invite) | The person who asked |
| `device-waiting` | A new device starts to wait for approval | The account |
| `device-signed-out` | A device is revoked, by request or signed entry, the first that gets to the server | The account |
| `role-changed` | A `role` entry, signed by a different person | That member |
| `removed` | A `remove` entry | That member |
| `entry-changed` | An update to a `transfer`, `income`, `spend`, `refund` or `emi` (spends and refunds since 2026-12-17, EMIs since 2026-12-19), by a person who did not add it (the author of the first change of the entity) | The person who added it, while that person is still a member |
| `entry-deleted` | A person deletes one, with the same condition | The person who added it, while that person is still a member |
| `entry-restored` | A person restores one, with the same condition (since 2026-12-20) | The person who added it, while that person is still a member |

Some problems only a device can see, after it decrypts (a change that did not count, a stored change that fails a check). These problems get no alert: the device records them when it next syncs. The server cannot do a check of content rules. Thus, `entry-changed`, `entry-deleted` and `entry-restored` can come for a change that devices then refuse. The text tells only that one of your entries changed, and the notification of the device tells which entry.

**Constraints:**
- Browsers make each push show a visible notification, thus no push is ever silent.
- The payload must not be larger than the limit of the push services, which is at least 4 KB. Reminder texts are short.

---

## Writing across two workspaces

- **Pay-from (D2):**
  1. The person who records the household entry writes it.
  2. The account owner's device writes the mirror into their personal workspace when it next syncs.
  3. The `entity_id` of the mirror is derived from the `entity_id` of the household entry. Thus, if two of the owner's devices both write the mirror, devices ignore the second one. The `entity_id` is `crypto_generichash(16, household ID ‖ entry ID ‖ since, kdf(UMK, 1, "ib_copy_"))`, where `since` (8 bytes, big-endian) is the seq of the change from which the entry last named the account. When an entry moves off the account, its copy is deleted. If the entry then moves back, the copy is a new one. The devices keep the copies the same as the household entry. A copy changes when the entry changes. A copy is deleted when the entry is deleted or no longer names the account. Step 2 copies transfers. From version 9, spends and refunds are also copied, and each copy comes out of the owner's Home head.
- **Member shares (D3):** the device of each member writes the share of that member into their personal workspace, one share each month for each currency, with derived entity IDs. The device derives these IDs as for a mirror, from the ID of the household, its month and the currency, with the UMK as the key. A share changes when the month of the household changes, as a mirror does.
- **Derived IDs for D3** (pinned in `client/test/formats.test.ts`): `crypto_generichash(16, scope ‖ label, kdf(UMK, 1, "ib_home_"))`, with the label as UTF-8:
  - Your Home head for a currency: the scope is the ID of the household, and the label is `head <currency>` (`head INR`).
  - The "Households" group: the scope is 16 zero bytes, and the label is `group households`. There is one group for all your households.
  - The share of a month: the scope is the ID of the household, and the label is `share <month's first day> <currency>` (`share 2026-12-01 INR`).

  If an ID was used before in your personal workspace (written, then deleted), the device does not use it again. It writes that item with a random ID. Devices find these items by what they are, not by their IDs. Thus, a key replacement (D7), which changes the UMK, does not write them two times.
- **Why the mirror is still checkable:** the mirror names the household and its entry by ID. Thus, a device that holds the two workspaces can make sure that they match. The mirror has no hash: a device that holds the two workspaces calculates the copy again and compares it (changed 2026-12-14, step 2).

---

## Sessions and sensitive actions

- **Sessions:**
  - The server stores them in a server-side session, behind an HttpOnly, Secure, SameSite=Lax cookie, with Django's CSRF protection.
  - The server extends a session, with no message, each time the session is used. A session ends after about 6 months without use. This agrees with the decision.
- **Sensitive actions (D6):** for these actions, it is necessary to give the password or a passkey in the last 5 minutes:
  - To invite a person, and to approve a new device.
  - To revoke a device.
  - To see or replace the recovery code.
  - To change the password.
  - To remove a member, to leave a shared workspace, or to change a role.
  - To rotate keys, but not when a rotation is due (to cancel an invite, a check is also not necessary, because this only removes access).
  - To delete a workspace.
- **The app lock** (an optional PIN or passkey prompt) only hides the app until you unlock it. It does not encrypt anything. The password is necessary for each of these changes (since 2026-12-20):
  - To turn the app lock on or off.
  - To change the PIN.
  - To change how the app lock opens, or when it locks.

---

## Limits we document instead of fixing

1. **The served code (T3).** The person who runs the server can serve a changed app. This is the honest limit of any web app with on-device encryption.
2. **Withholding and split views (T2c).**
   - The server can stop sending changes after a point, or show different histories to different members.
   - Devices find gaps in the changes of one device, but they do not find a full branch that the server does not send.
   - In a subsequent version, it is possible to let the devices of members compare their latest `seq` and a hash of the log with each other.
3. **Metadata.** This limit includes all the items in the "can see" list above.
4. **A malicious member.** They can read the data that they have access to. They can also upload an incorrect snapshot ("Check this workspace" finds it).
5. **A stolen, unlocked device.** The device lock is the protection. D6 and D7 limit what a thief can do.
6. **Offline password guessing.** Any person with the data of the server can guess passwords, at the cost of one Argon2id calculation for each guess. This is why there is a minimum strength.
7. **Invite links.** The first person who opens an unused invite link gets the seat. Only the link holds the secret of the invite. Thus, no person can use an open invite from the log, and this includes members. These events cancel every open invite: a removal, a departure, a move off earner, a lost device or replaced keys. Thus, a departed member, or a member who is no longer an earner, who saw a link cannot come back through it.
8. **A false "revoked".** If a server says that a device was revoked, the device erases its copy, and this includes the changes that it did not send. This has no effect on the account and on all the data that was synced before. A revoked device has no session to read the signed `revoke-device` entry with. Thus, it accepts what the server tells it.
9. **Workspaces that the server says you are in.** A device trusts the list of the workspaces of the account that the server gives. It fully verifies each workspace. But a server can build a workspace of its own, and let the account into it with an invite that the server made itself. To join with a link is safe, because the link names the workspace.
10. **Sign-in limits and usernames.** The server limits password sign-in attempts for each username and address, and for each username. The limit for each username counts only wrong passwords. Devices that the account has (not new devices) can go past this limit (since 2026-12-20), if they prove that they are such devices. `/salt` returns a one-time `challenge`, and `/signin` accepts `device_proof` {`challenge`, `signature`}, which is the signature of the device key (see the byte layouts). A device ID alone is not sufficient, because it is in every household log that the device is in (since 2026-12-23, review A.13). Thus, a few addresses that guess passwords can stop password sign-in for the new devices of a username for one hour. They cannot stop the devices that the username has, and a passkey still works. While sign-ups are open, a sign-up tells if a username is in use. It tells this only after the slow password hash, and a maximum of 10 times each hour for each address.

---

## To verify during the build

**Checked on the server (step 1b):**
- **Canonical CBOR:** the bytes of the server match `spec/vectors/wire-v1.json`. Argon2id and the key derivation also match independent implementations (argon2-cffi, and Python's own BLAKE2b).
- **Two writers:** the web process and the worker can both append at the same time, and sequence numbers stay without gaps (tested with two processes on one SQLite file).
- **Backups:** Litestream records the data that the two processes write. A data volume was erased and then restored from the backup, and it matched, entry for entry.

**Checked in the client (step 1c-1):**
- **Canonical CBOR in the client:** the client uses cborg, with its RFC 8949 options. The client does a type check of decoded bytes and encodes them again, and the result must match exactly. The client passes the two vector files, and the formats that only devices read.
- **SQLite's WebAssembly build:** it saves to the private file system from a worker in Chromium, Firefox and WebKit (Playwright's builds), with no cross-origin isolation headers. WebKit refuses it in private windows. In that case, devices keep all the data in memory.
- **The app's CSP:** all the items load with `script-src 'self' 'wasm-unsafe-eval'`, no item needs `eval`, and libsodium's WebAssembly has no slower fallback that it can accidentally use.
- **libsodium in a service worker:** it runs there, under the same CSP, and IndexedDB also runs there, in all three engines.

**Still to check, on real phones (step 1c-2).** Each item gets a check before the code that uses it is merged:

- **Argon2id on a phone:**
  - Measure the time of the settings in the libsodium build on a mid-range Android phone and an iPhone. The target is about 1 s. This was done on an iPhone. The Android times are estimates from a Chromium that was made slower, and from benchmarks. A test on a real Android phone is still to do.
  - Find the memory limit of the build. This was done on an iPhone: 1 GiB works, and 2 GiB is refused.
- **Push on an iPhone home-screen app:** checked on a real iPhone on 2026-12-25. The background worker holds no keys, and it does not read IndexedDB. A sealed alert shows its words only when a tallybound window is open to read it. Otherwise, the worker shows the fixed text for a sealed message.
- **Push payload size:** test it in Chrome, Firefox and Safari.
- **The private file system in real Safari,** on a Mac and an iPhone (WebKit on Linux is not Safari).
