"""Generate ``spec/vectors/rules-v1.json``, the rule vectors.

The file holds sample Logs of workspaces. It tells if each entry is correct
(protocol.md, "Validity").

The server (Python) and each device (TypeScript) must give the same results
as this file. A person writes the correct results of each scenario. If the
Python rules do not agree, the script stops. Thus the file records the
correct results. All the inputs are constant: keys, IDs, times and nonces.

Run the script with this command::

    bin/run python3 -m tools.make_rule_vectors
"""

import json
import uuid
from pathlib import Path

import cbor2
from nacl import bindings, public, signing

from tallybound import wire
from workspaces import projection

OUT = Path(__file__).resolve().parents[2] / "spec" / "vectors" / "rules-v1.json"
T0 = 1796000000000


class Actor:
    """A member with one device. A number gives all the keys of the member."""

    def __init__(self, n: int):
        """Make the IDs and the keys of the member from a number.

        :param n: The number of the member. Each member has a different number.
        """
        self.user_id = uuid.UUID(int=n << 64 | 1).bytes
        self.device_id = uuid.UUID(int=n << 64 | 2).bytes
        self.identity = signing.SigningKey(bytes([n, 1]) * 16)
        self.exchange = public.PrivateKey(bytes([n, 2]) * 16)
        self.notify = public.PrivateKey(bytes([n, 3]) * 16)
        self.device_sign = signing.SigningKey(bytes([n, 4]) * 16)
        self.device_exchange = public.PrivateKey(bytes([n, 5]) * 16)


class Log:
    """The Log of one scenario, with the correct result of each entry."""

    def __init__(self, workspace_n: int):
        """Make an empty Log for a workspace.

        :param workspace_n: The number of the workspace. It gives the workspace
            ID and the keys.
        """
        self.n = workspace_n
        self.ws = uuid.UUID(int=workspace_n << 96).bytes
        self.entries, self.expect, self.notes = [], [], []
        self.prev = None
        self.device_seq = {}
        self.counter = 0
        self.keys = {0: bytes([workspace_n, 9]) * 16}

    def _next(self):
        """Increase the counter of the Log by one.

        The counter makes times, nonces and IDs that are different for each
        entry.

        :returns: The new value of the counter.
        """
        self.counter += 1
        return self.counter

    def control(
        self,
        actor: Actor,
        entry_type: str,
        expect="accept",
        note="",
        signer_key=None,
        prev=None,
        raw=False,
        **fields,
    ):
        """Sign a control entry and add it to the Log.

        :param actor: The member that signs the entry.
        :param entry_type: The type of the entry, for example ``"invite"``.
        :param expect: The result that the entry must get: ``"accept"`` or an
            error code.
        :param note: The note for the entry. An empty note gives the type.
        :param signer_key: The signing key. None gives the identity key of the
            actor.
        :param prev: The hash of the previous control entry. None gives the
            hash of the last accepted control entry.
        :param raw: ``True`` to encode the body without the type checks of
            ``wire``.
        :param fields: More fields for the body.
        :returns: The encoded body of the entry.
        """
        body = {
            "v": 1,
            "type": entry_type,
            "workspace_id": self.ws,
            "signer": actor.user_id,
            "time": T0 + self._next(),
            **fields,
        }
        if entry_type != "create":
            body["prev"] = prev if prev is not None else self.prev
        # With ``raw``, use canonical CBOR without the type checks of ``wire``.
        # This shows the bodies that the devices and the server do not accept.
        body_bytes = cbor2.dumps(body, canonical=True) if raw else wire.encode(body)
        sig = (
            (signer_key or actor.identity)
            .sign(wire.control_signing_input(body_bytes))
            .signature
        )
        self.entries.append({"kind": "control", "body": body_bytes, "signature": sig})
        self.expect.append(expect)
        self.notes.append(note or entry_type)
        if expect == "accept":
            self.prev = wire.control_hash(body_bytes)
        return body_bytes

    def create(self, actor, kind="household", expect="accept", note=""):
        """Add the entry that makes the workspace.

        :param actor: The member that makes the workspace.
        :param kind: The type of workspace, ``"household"`` or ``"personal"``.
        :param expect: The result that the entry must get.
        :param note: The note for the entry.
        :returns: The encoded body of the entry.
        """
        return self.control(
            actor,
            "create",
            expect,
            note,
            kind=kind,
            key_commitment=wire.key_commitment(self.ws, 0, self.keys[0]),
            identity_pk=bytes(actor.identity.verify_key),
            exchange_pk=bytes(actor.exchange.public_key),
        )

    def rotate(self, actor, epoch, expect="accept", note="", **kw):
        """Add an entry that rotates the workspace key to a new epoch.

        :param actor: The member that signs the entry.
        :param epoch: The new epoch. The Log makes a key for it if necessary.
        :param expect: The result that the entry must get.
        :param note: The note for the entry.
        :param kw: More fields for the body.
        :returns: The encoded body of the entry.
        """
        key = self.keys.setdefault(epoch, bytes([self.n, 10 + epoch]) * 16)
        return self.control(
            actor,
            "rotate",
            expect,
            note,
            epoch=epoch,
            key_commitment=wire.key_commitment(self.ws, epoch, key),
            **kw,
        )

    def device(self, actor, expect="accept", note="", name="Work laptop", **kw):
        """Add an entry that certifies the device of a member.

        :param actor: The member that signs the entry and has the device.
        :param expect: The result that the entry must get.
        :param note: The note for the entry.
        :param name: The name of the device.
        :param kw: More fields for the body.
        :returns: The encoded body of the entry.
        """
        return self.control(
            actor,
            "device",
            expect,
            note,
            device_id=actor.device_id,
            sign_pk=bytes(actor.device_sign.verify_key),
            exchange_pk=bytes(actor.device_exchange.public_key),
            notify_pk=bytes(actor.notify.public_key),
            name=name,
            **kw,
        )

    @staticmethod
    def invite_key(invite_n):
        """Make the signing key that the secret of an invite link gives.

        :param invite_n: The number of the invite.
        :returns: The signing key.
        """
        return signing.SigningKey(wire.invite_seed(bytes([invite_n]) * 16))

    def invite(self, earner, invite_n, role="viewer", expect="accept", note=""):
        """Add an invite entry that expires after 7 days.

        :param earner: The member that signs the invite.
        :param invite_n: The number of the invite. It gives the ID and the key.
        :param role: The role of the invite.
        :param expect: The result that the entry must get.
        :param note: The note for the entry.
        :returns: The encoded body of the entry.
        """
        invite_id = uuid.UUID(int=invite_n).bytes
        invite_pk = bytes(self.invite_key(invite_n).verify_key)
        return self.control(
            earner,
            "invite",
            expect,
            note,
            invite_id=invite_id,
            role=role,
            expires=T0 + 7 * 86400000,
            invite_pk=invite_pk,
        )

    def join(
        self,
        earner,
        joiner,
        invite_n,
        expect="accept",
        note="",
        proof_key=None,
        as_member=None,
    ):
        """Add a join entry that lets a person in with an invite.

        :param earner: The member that signs the entry.
        :param joiner: The person that joins, who signs the proof.
        :param invite_n: The number of the invite.
        :param expect: The result that the entry must get.
        :param note: The note for the entry.
        :param proof_key: The key that signs the proof. None gives the key of
            the invite.
        :param as_member: The member that the entry names. None gives the
            joiner.
        :returns: The encoded body of the entry.
        """
        invite_id = uuid.UUID(int=invite_n).bytes
        identity_pk, exchange_pk = (
            bytes(joiner.identity.verify_key),
            bytes(joiner.exchange.public_key),
        )
        signed = wire.join_signing_input(
            self.ws, invite_id, joiner.user_id, identity_pk, exchange_pk
        )
        return self.control(
            earner,
            "join",
            expect,
            note,
            invite_id=invite_id,
            member=(as_member or joiner).user_id,
            identity_pk=identity_pk,
            exchange_pk=exchange_pk,
            proof=(proof_key or self.invite_key(invite_n)).sign(signed).signature,
        )

    def cancel(self, actor, invite_n, expect="accept", note=""):
        """Add an entry that cancels an invite.

        :param actor: The member that signs the entry.
        :param invite_n: The number of the invite.
        :param expect: The result that the entry must get.
        :param note: The note for the entry.
        :returns: The encoded body of the entry.
        """
        return self.control(
            actor,
            "cancel-invite",
            expect,
            note,
            invite_id=uuid.UUID(int=invite_n).bytes,
        )

    def admit(self, earner, joiner, role, invite_n):
        """Add the invite, the join and the device of a new member.

        :param earner: The member that invites and lets in the joiner.
        :param joiner: The new member.
        :param role: The role of the new member.
        :param invite_n: The number of the invite.
        """
        self.invite(earner, invite_n, role)
        self.join(earner, joiner, invite_n)
        self.device(joiner)

    def change(
        self,
        actor,
        expect="accept",
        note="",
        entity_type="spend",
        action="create",
        entity_id=None,
        epoch=None,
        seen_seq=None,
        device_seq=None,
        sign_with=None,
        queued=False,
        tamper=False,
        extra=None,
    ):
        """Encrypt and sign a change, and add it to the Log.

        :param actor: The member that writes the change.
        :param expect: The result that the entry must get.
        :param note: The note for the entry. An empty note gives the type and
            the action.
        :param entity_type: The type of the item that the change is about.
        :param action: The action, for example ``"create"``.
        :param entity_id: The ID of the item. None gives a new ID.
        :param epoch: The epoch of the key. None gives the highest epoch.
        :param seen_seq: The last position that the author saw. None gives the
            number of entries in the Log.
        :param device_seq: The number of the change on its device. None gives
            the next number.
        :param sign_with: The signing key. None gives the device key of the
            actor.
        :param queued: ``True`` for a queued change, which has no
            ``device_seq``.
        :param tamper: ``True`` to change one bit of the signature.
        :param extra: More fields for the envelope.
        """
        n = self._next()
        epoch = max(self.keys) if epoch is None else epoch
        env = {
            "v": 1,
            "rules": 1,
            "change_id": uuid.UUID(int=0xC0 << 120 | self.n << 32 | n).bytes,
            "workspace_id": self.ws,
            "entity_type": entity_type,
            "entity_id": entity_id
            or uuid.UUID(int=0xE0 << 120 | self.n << 32 | n).bytes,
            "action": action,
            "author": actor.user_id,
            "device_id": actor.device_id,
            "epoch": epoch,
            "seen_seq": len(self.entries) if seen_seq is None else seen_seq,
            "client_time": T0 + n,
        }
        env.update(extra or {})
        if not queued:
            last = self.device_seq.get(actor.device_id, 0)
            env["device_seq"] = last + 1 if device_seq is None else device_seq
        envelope = wire.encode(env)
        nonce = n.to_bytes(24, "big")
        ciphertext = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            wire.encode({"amount_minor": 100 * n}), envelope, nonce, self.keys[epoch]
        )
        sig = (
            (sign_with or actor.device_sign)
            .sign(wire.change_signing_input(envelope, nonce, ciphertext))
            .signature
        )
        if tamper:
            sig = bytes([sig[0] ^ 1]) + sig[1:]
        self.entries.append(
            {
                "kind": "change",
                "envelope": envelope,
                "nonce": nonce,
                "ciphertext": ciphertext,
                "signature": sig,
                "queued": queued,
            }
        )
        self.expect.append(expect)
        self.notes.append(note or f"{entity_type}:{action}")
        if expect == "accept" and not queued:
            self.device_seq[actor.device_id] = env["device_seq"]


def scenarios():
    """Make all the scenarios, each with its Log and its correct results.

    :returns: For each scenario, its name, the text about it and its Log.
    """
    earner, joiner, other = Actor(1), Actor(2), Actor(3)
    out = []

    def done(name, description, log):
        """Add a scenario to the result.

        :param name: The name of the scenario.
        :param description: The text that tells about the scenario.
        :param log: The Log of the scenario.
        """
        out.append((name, description, log))

    log = Log(1)
    log.create(earner, "personal")
    log.device(earner)
    log.change(earner)
    log.change(earner, "bad_signature", "tampered signature", tamper=True)
    log.change(earner, "device_seq_gap", "skips a device_seq", device_seq=5)
    log.change(
        earner, note="the next change reuses the number a rejected one would have taken"
    )
    log.change(earner, "seen_seq_ahead", seen_seq=99)
    done(
        "personal_basics",
        "A personal workspace: create, a device, changes; bad signatures, gaps and "
        "future seen_seq are refused.",
        log,
    )

    log = Log(2)
    log.control(
        earner,
        "invite",
        "create_not_first",
        invite_id=b"\1" * 16,
        role="viewer",
        expires=1,
        invite_pk=b"\0" * 32,
        prev=b"\0" * 32,
    )
    log.create(earner)
    log.create(earner, "household", "create_not_first", "a second create")
    done(
        "create_first",
        "The first entry must be create, and there is only one create.",
        log,
    )

    log = Log(3)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "spender", 31)
    log.change(joiner, note="a spender records a spend")
    log.change(joiner, entity_type="transfer", note="a spender records a transfer")
    log.change(joiner, entity_type="emi", note="a spender records an EMI")
    log.change(joiner, entity_type="import", note="a spender imports")
    log.change(
        joiner, entity_type="columns", note="a spender says how a bank's file is read"
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="import",
        action="update",
        note="undoing an import is an earner's",
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="income",
        note="a spender can't record income",
    )
    log.change(
        joiner,
        action="restore",
        note="a spender restores a spend: the create scope (version 15)",
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="income",
        action="restore",
        note="nor restore income it can't add",
    )
    log.change(joiner, "malformed", action="undelete", note="no other action")
    log.change(joiner, entity_type="debt", note="a spender records a debt (version 16)")
    log.change(joiner, entity_type="settle", note="and a settling")
    log.change(
        joiner,
        entity_type="rule",
        note="a spender sets up a recurring rule: it may add spends (version 17)",
    )
    log.change(
        joiner,
        entity_type="due",
        action="update",
        note="and confirms or skips an occurrence waiting for a yes",
    )
    log.change(
        joiner,
        entity_type="statement",
        note="a spender types a card's minimum due: it may pay the card (version 19)",
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="draft",
        note="a spender can't plan the budget (version 20)",
    )
    log.change(earner, entity_type="model", note="an earner makes a draft live")
    log.change(
        joiner,
        "not_allowed",
        entity_type="scenario",
        note="nor keep a what-if (version 22)",
    )
    log.change(earner, entity_type="scenario", note="an earner keeps a what-if")
    log.change(
        joiner,
        "not_allowed",
        entity_type="snippet",
        note="a spender has no SQL console (version 26)",
    )
    log.control(
        joiner,
        "invite",
        "earners_only",
        invite_id=b"\2" * 16,
        role="viewer",
        expires=1,
        invite_pk=b"\0" * 32,
    )
    log.control(earner, "role", member=joiner.user_id, role="viewer")
    log.change(joiner, "not_allowed", note="now a viewer: no writes")
    log.change(
        joiner,
        "not_allowed",
        entity_type="rule",
        note="nor recurring rules: a viewer may add no entry",
    )
    log.change(
        joiner, "not_allowed", entity_type="statement", note="nor a card's statement"
    )
    log.change(
        joiner,
        entity_type="export",
        note="a viewer records an export it made (version 25)",
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="export",
        action="delete",
        note="but can't delete one",
    )
    log.control(earner, "leave", "last_earner", note="the last earner can't leave")
    log.control(
        other,
        "remove",
        "not_a_member",
        member=joiner.user_id,
        note="an outsider signs a control entry",
    )
    done(
        "roles_and_scopes",
        "Invite, join, roles: what spenders, viewers and outsiders may do.",
        log,
    )

    log = Log(4)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "spender", 41)
    log.control(joiner, "revoke-device", device_id=joiner.device_id, lost=False)
    log.change(
        joiner, "device_not_current", note="a revoked device's changes are refused"
    )
    log.control(earner, "remove", member=joiner.user_id)
    log.control(
        earner, "remove", "not_a_member", member=joiner.user_id, note="removing twice"
    )
    done("revoke_and_remove", "A revoked device and a removed member can't write.", log)

    log = Log(5)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "spender", 51)
    before = len(log.entries)
    log.rotate(earner, 1)
    log.change(
        joiner,
        epoch=0,
        seen_seq=before,
        note="old key, made offline before the rotation: accepted",
    )
    log.change(
        joiner,
        "stale_epoch",
        epoch=0,
        note="old key after seeing the rotation: refused",
    )
    log.change(joiner, note="new key")
    log.rotate(earner, 3, "epoch_step", "epochs go up by one")
    done("rotation", "Key rotation, and offline work made before it.", log)

    log = Log(6)
    log.create(earner, "personal")
    log.device(earner)
    log.control(
        earner,
        "invite",
        "personal_viewers_only",
        invite_id=b"\3" * 16,
        role="spender",
        expires=1,
        invite_pk=b"\0" * 32,
    )
    log.control(
        earner,
        "invite",
        invite_id=b"\4" * 16,
        role="viewer",
        expires=1,
        invite_pk=b"\0" * 32,
    )
    log.control(earner, "leave", "owner_stays")
    done(
        "personal_workspace",
        "A personal workspace takes viewers only, and its owner can't leave.",
        log,
    )

    log = Log(7)
    log.create(earner)
    log.device(earner)
    log.rotate(earner, 1, "prev_mismatch", prev=b"\5" * 32)
    new_identity, new_exchange = (
        signing.SigningKey(b"\7" * 32),
        public.PrivateKey(b"\x08" * 32),
    )
    proof = new_identity.sign(
        wire.replace_keys_proof_input(
            log.ws,
            bytes(earner.identity.verify_key),
            bytes(new_identity.verify_key),
            bytes(new_exchange.public_key),
        )
    ).signature
    phone_id, phone_sign = (
        uuid.UUID(int=7 << 64 | 9).bytes,
        signing.SigningKey(b"\x0d" * 32),
    )
    phone = {
        "device_id": phone_id,
        "sign_pk": bytes(phone_sign.verify_key),
        "exchange_pk": bytes(public.PrivateKey(b"\x0e" * 32).public_key),
        "notify_pk": bytes(public.PrivateKey(b"\x0f" * 32).public_key),
        "name": "Phone",
    }
    log.control(earner, "device", note="a second device", **phone)
    replacing = {
        "identity_pk": bytes(new_identity.verify_key),
        "exchange_pk": bytes(new_exchange.public_key),
    }
    log.control(
        earner,
        "replace-keys",
        "bad_proof",
        proof=b"\0" * 64,
        keep=earner.device_id,
        **replacing,
    )
    nobody = b"\x09" * 16
    log.control(
        earner,
        "replace-keys",
        "not_own_device",
        "keep names no device of theirs",
        proof=proof,
        keep=nobody,
        **replacing,
    )
    log.control(
        earner,
        "replace-keys",
        note="keeps this one; the phone goes",
        proof=proof,
        keep=earner.device_id,
        **replacing,
    )
    log.rotate(earner, 1, "bad_signature", "signed with the replaced identity key")
    log.rotate(
        earner, 1, note="signed with the new identity key", signer_key=new_identity
    )
    other_key = bytes(signing.SigningKey(b"\x10" * 32).verify_key)
    again = {"signer_key": new_identity}
    log.control(
        earner,
        "device",
        "duplicate_id",
        "another key can't take its id",
        **again,
        **{**phone, "sign_pk": other_key},
    )
    log.control(
        earner,
        "device",
        note="the phone, signed for again under the new key",
        **again,
        **phone,
    )
    log.control(earner, "device", "duplicate_id", "and only once", **again, **phone)
    done(
        "chain_and_key_replacement",
        "Entries chain by hash; replacing keys needs a proof from the new key and "
        "revokes the signer's other certificates,"
        " whose devices may certify again under the new key.",
        log,
    )

    log = Log(8)
    log.create(earner)
    log.device(earner)
    log.change(earner, queued=True, note="a released recurring entry has no device_seq")
    log.change(earner, note="the device's own counter is unaffected")
    done("queued_release", "Recurring entries released by the server.", log)

    log = Log(9)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "viewer", 91)
    income_role = uuid.UUID(int=0x99).bytes
    log.control(
        earner,
        "define-role",
        role_id=income_role,
        scopes=["income:create", "income:update"],
        name_box=b"\0" * 40,
    )
    log.control(
        earner,
        "define-role",
        "duplicate_id",
        role_id=income_role,
        scopes=[],
        name_box=b"\0" * 40,
    )
    log.control(
        earner,
        "define-role",
        "malformed",
        role_id=uuid.UUID(int=0x98).bytes,
        scopes=["*"],
        name_box=b"x",
        note="custom roles can't grant everything",
    )
    log.control(earner, "role", member=joiner.user_id, role=income_role.hex())
    log.change(joiner, entity_type="income", note="the custom role allows income")
    log.change(joiner, "not_allowed", note="but not spends")
    log.change(
        joiner,
        "not_allowed",
        entity_type="snippet",
        note="nor SQL snippets: no console (version 26)",
    )
    console_role = uuid.UUID(int=0x97).bytes
    log.control(
        earner,
        "define-role",
        role_id=console_role,
        scopes=["console:create"],
        name_box=b"\0" * 40,
    )
    log.control(earner, "role", member=joiner.user_id, role=console_role.hex())
    log.change(
        joiner,
        entity_type="snippet",
        note="a custom role with the console saves a snippet",
    )
    log.control(earner, "role", "unknown_role", member=joiner.user_id, role="treasurer")
    done(
        "custom_roles",
        "Earners define roles from entity:action scopes; members get exactly those.",
        log,
    )

    log = Log(10)
    log.create(earner, "personal")
    log.device(earner)
    log.invite(earner, 101)
    log.join(earner, joiner, 101)
    log.control(
        earner,
        "role",
        "personal_viewers_only",
        member=joiner.user_id,
        role="spender",
        note="a personal workspace's guests stay viewers",
    )
    log.control(
        earner,
        "role",
        "personal_viewers_only",
        member=earner.user_id,
        role="viewer",
        note="and its owner stays the earner",
    )
    done("personal_roles", "Roles in a personal workspace can't change.", log)

    log = Log(11)
    log.create(earner)
    log.device(earner)
    log.control(
        earner,
        "join",
        "invite_unusable",
        invite_id=b"\6" * 16,
        member=joiner.user_id,
        identity_pk=bytes(joiner.identity.verify_key),
        exchange_pk=bytes(joiner.exchange.public_key),
        proof=b"\0" * 64,
        note="no such invite",
    )
    log.admit(earner, joiner, "spender", 111)
    log.control(
        earner,
        "invite",
        invite_id=b"\7" * 16,
        role="viewer",
        expires=1,
        invite_pk=b"\0" * 32,
    )
    log.control(
        earner,
        "join",
        "already_a_member",
        invite_id=b"\7" * 16,
        member=joiner.user_id,
        identity_pk=bytes(joiner.identity.verify_key),
        exchange_pk=bytes(joiner.exchange.public_key),
        proof=b"\0" * 64,
    )
    log.control(
        earner,
        "revoke-device",
        "not_own_device",
        device_id=joiner.device_id,
        lost=True,
        note="members revoke only their own devices",
    )
    log.control(earner, "promote", "unknown_type", member=joiner.user_id)
    log.control(
        earner, "rotate", "malformed", epoch=1, note="a rotation must commit to its key"
    )
    log.control(
        earner, "rotate", "unknown_version", v=2, epoch=1, key_commitment=b"\0" * 32
    )
    log.control(
        earner,
        "rotate",
        "wrong_workspace",
        workspace_id=b"\1" * 16,
        epoch=1,
        key_commitment=b"\0" * 32,
    )
    done(
        "membership_errors",
        "Joining with no invite, joining twice, someone else's device, unknown entry "
        "types.",
        log,
    )

    log = Log(12)
    log.create(
        earner, "household", "malformed", "a create must commit to the first key"
    )
    done(
        "malformed_create",
        "A create without its key commitment.",
        _without_commitment(log, earner),
    )

    log = Log(13)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "viewer", 131)
    log.change(
        joiner,
        entity_type="profile",
        entity_id=joiner.user_id,
        note="a viewer sets their own display name",
    )
    log.change(
        joiner,
        entity_type="profile",
        action="update",
        entity_id=joiner.user_id,
        note="and changes it",
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="profile",
        entity_id=earner.user_id,
        note="but not someone else's",
    )
    log.change(
        earner,
        "not_allowed",
        entity_type="profile",
        entity_id=joiner.user_id,
        note="nor can an earner set theirs",
    )
    log.change(
        joiner,
        "not_allowed",
        entity_type="profile",
        action="delete",
        entity_id=joiner.user_id,
        note="names are changed, not deleted",
    )
    log.change(
        earner,
        entity_type="profile",
        entity_id=earner.user_id,
        note="an earner sets their own",
    )
    log.control(earner, "remove", member=joiner.user_id)
    log.change(
        joiner,
        "not_allowed",
        entity_type="profile",
        action="update",
        entity_id=joiner.user_id,
        note="not after leaving",
    )
    done(
        "profiles",
        "Each member writes only their own display name (entity type profile, entity "
        "id = their user id).",
        log,
    )

    log = Log(14)
    log.create(earner)
    log.device(
        earner,
        "malformed",
        "61 characters (emoji): one too many",
        name="\N{NOTEBOOK}" * 61,
    )
    log.device(
        earner,
        note="60 emoji: lengths count characters, not UTF-16 units",
        name="\N{NOTEBOOK}" * 60,
    )
    log.change(
        earner,
        "malformed",
        entity_type="spend\n",
        note="a trailing newline isn't part of a name",
    )
    log.control(
        earner,
        "define-role",
        "malformed",
        role_id=b"\x0e" * 16,
        scopes=["spend:create\n"],
        name_box=b"x",
        note="nor of a scope",
    )
    log.control(
        earner,
        "invite",
        invite_id=b"\x0e" * 16,
        role="viewer",
        expires=2**53 - 1,
        invite_pk=b"\0" * 32,
        note="the largest integer",
    )
    log.control(
        earner,
        "invite",
        "malformed",
        invite_id=b"\x0f" * 16,
        role="viewer",
        expires=2**53,
        invite_pk=b"\0" * 32,
        raw=True,
        note="one past it",
    )
    log.control(
        earner,
        "invite",
        "malformed",
        invite_id=b"\x10" * 16,
        role="viewer",
        expires=1.0,
        invite_pk=b"\0" * 32,
        raw=True,
        note="a float, even a whole one",
    )
    log.control(
        earner,
        "rotate",
        "unknown_version",
        v=True,
        epoch=1,
        key_commitment=b"\0" * 32,
        note="true isn't version 1",
    )
    log.change(earner, "unknown_version", extra={"v": True}, note="nor in a change")
    done(
        "encoding_edges",
        "Where Python and JavaScript could disagree: text lengths, line ends, integer "
        "size, floats.",
        log,
    )

    # Each of these cancels all the open invites: a removal, a member that
    # leaves, a lost device or replaced keys (protocol.md, "Inviting someone").
    a, b, c, d = Actor(4), Actor(5), Actor(6), Actor(7)
    log = Log(15)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "spender", 151)
    log.invite(earner, 152, note="an invite left open")
    log.control(
        earner, "remove", member=joiner.user_id, note="removing a member cancels it"
    )
    log.join(
        earner,
        a,
        152,
        "invite_unusable",
        "the removed member can't come back through it",
    )
    log.rotate(earner, 1)
    log.admit(earner, other, "earner", 154)
    log.invite(earner, 155, note="open when an earner leaves")
    log.control(other, "leave")
    log.rotate(earner, 2)
    log.join(earner, a, 155, "invite_unusable", "cancelled by the leave")
    log.admit(earner, a, "spender", 156)
    log.invite(earner, 157, note="open when a device is reported lost")
    a_phone = uuid.UUID(int=4 << 64 | 9).bytes
    a_keys = {
        "exchange_pk": bytes(a.device_exchange.public_key),
        "notify_pk": bytes(a.notify.public_key),
        "name": "Phone",
    }
    log.control(
        a,
        "device",
        device_id=a_phone,
        sign_pk=bytes(signing.SigningKey(b"\x11" * 32).verify_key),
        **a_keys,
    )
    log.control(a, "revoke-device", device_id=a_phone, lost=True)
    log.rotate(earner, 3)
    log.join(earner, b, 157, "invite_unusable", "cancelled by the lost device")
    log.invite(earner, 158, note="open when keys are replaced")
    new_identity, new_exchange = (
        signing.SigningKey(b"\x0b" * 32),
        public.PrivateKey(b"\x0c" * 32),
    )
    log.control(
        a,
        "replace-keys",
        identity_pk=bytes(new_identity.verify_key),
        exchange_pk=bytes(new_exchange.public_key),
        proof=new_identity.sign(
            wire.replace_keys_proof_input(
                log.ws,
                bytes(a.identity.verify_key),
                bytes(new_identity.verify_key),
                bytes(new_exchange.public_key),
            )
        ).signature,
        keep=a.device_id,
    )
    log.rotate(earner, 4)
    log.join(earner, b, 158, "invite_unusable", "cancelled by the key replacement")
    log.invite(earner, 159, note="a fresh invite after all that")
    log.join(earner, b, 159, note="works")
    done(
        "invites_cancelled",
        "Removals, departures, lost devices and replaced keys cancel open invites; "
        "new ones work.",
        log,
    )

    log = Log(16)
    log.create(earner)
    log.device(earner)
    log.admit(earner, joiner, "spender", 161)
    log.invite(earner, 162, note="open during a rotation")
    log.rotate(earner, 1, note="a rotation doesn't cancel it")
    log.join(earner, d, 162, note="still open after the rotation: it works")
    log.invite(earner, 163, note="open while things are refused or harmless")
    log.control(earner, "leave", "last_earner", note="a refused leave cancels nothing")
    log.rotate(earner, 5, "epoch_step", "a refused rotation cancels nothing")
    log.control(
        joiner,
        "revoke-device",
        device_id=joiner.device_id,
        lost=False,
        note="a device signed out, not lost",
    )
    log.join(
        earner,
        c,
        163,
        "bad_proof",
        "signed by a member's own key, not the link's",
        proof_key=joiner.identity,
    )
    log.join(
        earner,
        c,
        163,
        "bad_proof",
        "the link's key, but made for another account",
        as_member=b,
    )
    log.join(earner, c, 163, note="still open: with the link's key it works")
    log.control(earner, "remove", member=d.user_id, note="a rotation is now due")
    log.invite(
        earner,
        164,
        note="inviting needs no rotation first: the log never holds the secret",
    )
    done(
        "invites_kept",
        "Rotations, refused entries and devices signed out cancel nothing; invites "
        "need no rotation first; joins need the link.",
        log,
    )

    # All earners can cancel an invite. If an earner gets a different role,
    # this cancels all the open invites, as when an earner leaves.
    log = Log(17)
    log.create(earner)
    log.device(earner)
    log.admit(earner, other, "earner", 171)
    log.invite(earner, 172, note="made by the first earner")
    log.cancel(other, 172, note="another earner cancels it")
    log.join(earner, a, 172, "invite_unusable", "a cancelled invite can't be joined")
    log.cancel(earner, 172, "invite_unusable", "or cancelled again")
    log.invite(other, 173, note="made by the second earner")
    log.control(
        earner,
        "role",
        member=other.user_id,
        role="spender",
        note="its maker stops being an earner: open invites are cancelled",
    )
    log.join(earner, a, 173, "invite_unusable", "so the link they saw can't be used")
    log.cancel(other, 173, "invite_unusable", "and there's nothing left to cancel")
    log.invite(earner, 174, note="made by the first earner")
    log.control(
        earner,
        "role",
        member=other.user_id,
        role="viewer",
        note="between other roles cancels nothing",
    )
    log.cancel(other, 174, "earners_only", "a viewer can't cancel an invite")
    log.invite(earner, 175, note="a second open invite")
    log.cancel(earner, 174, note="cancelling one invite")
    log.join(earner, a, 175, note="leaves the others open")
    log.cancel(earner, 175, "invite_unusable", "a used invite can't be cancelled")
    log.cancel(earner, 179, "invite_unusable", "nor one that doesn't exist")
    done(
        "invite_cancelled",
        "An earner cancels one invite, the others staying open; moving an earner off "
        "earner cancels them all.",
        log,
    )
    return out


def _without_commitment(log, actor):
    """Sign the first entry of the scenario again, without ``key_commitment``.

    This shows that the field is necessary.

    :param log: The Log of the scenario.
    :param actor: The member that made the workspace.
    :returns: The same Log, with the changed first entry.
    """
    body = wire.decode(log.entries[0]["body"])
    del body["key_commitment"]
    body_bytes = wire.encode(body)
    log.entries[0] = {
        "kind": "control",
        "body": body_bytes,
        "signature": actor.identity.sign(
            wire.control_signing_input(body_bytes)
        ).signature,
    }
    return log


CODES = {
    "malformed": (
        "Bytes or fields that don't follow the format (missing, wrong size or type, "
        "non-canonical CBOR)"
    ),
    "unknown_version": "A protocol version this code doesn't know",
    "unknown_type": "A control entry type this code doesn't know",
    "create_not_first": "The log must start with exactly one create",
    "wrong_workspace": "The entry names another workspace",
    "prev_mismatch": (
        "A control entry's prev isn't the hash of the previous control entry"
    ),
    "bad_signature": "The signature doesn't verify with the signer's current key",
    "bad_proof": (
        "A key replacement's proof doesn't verify with the new key, or a join's with "
        "the invite's key"
    ),
    "not_a_member": "The signer, author or target isn't a current member",
    "already_a_member": "Joining someone who is already a member",
    "earners_only": "Only an earner may do this",
    "unknown_role": "A role that's neither a preset nor a defined custom role",
    "personal_viewers_only": (
        "A personal workspace has its owner as earner and only viewers besides"
    ),
    "owner_stays": "A personal workspace's owner can't leave or be removed",
    "invite_unusable": (
        "Joining with, or cancelling, an invite that doesn't exist, was used, or was "
        "cancelled"
    ),
    "duplicate_id": "An invite, role or device id that's already taken",
    "not_own_device": "Revoking a device that isn't one of the signer's own",
    "epoch_step": "A rotation must raise the epoch by exactly one",
    "last_earner": "The entry would leave the workspace without an earner",
    "device_not_current": "The change's device isn't a current device of its author",
    "not_allowed": "The author's role doesn't allow this entity type and action",
    "seen_seq_ahead": "seen_seq is at or beyond this entry's own position",
    "stale_epoch": (
        "The key epoch wasn't current when the author last synced, and isn't current "
        "now"
    ),
    "device_seq_gap": (
        "device_seq must be one more than that device's last accepted change here"
    ),
}


def main():
    """Make the scenarios, compare them with the rules, and write the file.

    :raises SystemExit: If an error code has no scenario, or if a scenario
        uses a code that ``CODES`` does not list. Also if the rules do not
        agree with a scenario.
    """
    data = {
        "alerted_entry_types": list(projection.ALERTED_ENTRY_TYPES),
        # Write all the scopes of each preset role. Thus the client and the
        # server cannot become different (review C.1.8).
        "role_presets": {
            role: sorted(scopes) for role, scopes in projection.ROLE_PRESETS.items()
        },
        # Write the records that a different scope controls. Thus the screens
        # and rules of the client cannot become different from the server
        # (review C.2.1).
        "derived_scopes": {t: list(x) for t, x in projection.DERIVED.items()},
        "codes": CODES,
        "format": "tallybound rule vectors v1",
        "note": (
            "Bytes are hex. Apply entries in order with seq = index + 1; an "
            "invalid entry is ignored and the rest carry on. expect is 'accept' "
            "or the rejection code. Content rules (rule 4) are not covered here, "
            "and nor is the server's own policy refusal rules_too_old (a minimum "
            "content-rules version)."
        ),
        "scenarios": [],
    }
    built = scenarios()
    used = {x for _, _, log in built for x in log.expect if x != "accept"}
    if used != set(CODES):
        raise SystemExit(
            f"codes without a case: {sorted(set(CODES) - used)}; cases without a "
            f"code: {sorted(used - set(CODES))}"
        )
    for name, description, log in built:
        got = projection.evaluate(log.entries)
        if got != log.expect:
            for i, (g, w, note) in enumerate(
                zip(got, log.expect, log.notes, strict=True)
            ):
                if g != w:
                    print(f"{name} #{i + 1} ({note}): expected {w}, Python says {g}")
            raise SystemExit(
                "the rules and the scenario do not agree. Correct one of them, then "
                "write the vectors again."
            )
        data["scenarios"].append(
            {
                "name": name,
                "description": description,
                "entries": [
                    {
                        **{
                            k: (v.hex() if isinstance(v, bytes) else v)
                            for k, v in e.items()
                        },
                        "expect": x,
                        "note": note,
                    }
                    for e, x, note in zip(
                        log.entries, log.expect, log.notes, strict=True
                    )
                ],
            }
        )
    OUT.write_text(json.dumps(data, indent=1) + "\n")
    entries = sum(len(s["entries"]) for s in data["scenarios"])
    print(f"wrote {OUT}: {len(data['scenarios'])} scenarios, {entries} entries")


if __name__ == "__main__":
    main()
