"""A stand-in for a real device in tests: makes keys, signs control entries and
encrypts changes as the client will."""

import hashlib
import json
import os
import time
import uuid

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from nacl import bindings, public, signing

from ironbank import wire

# protocol.md's minimum, the cheapest the server takes
MIN_KDF = {"opslimit": 3, "memlimit": 64 * 1024 * 1024}


def post(client, path, data):
    return client.post(f"/api/v1/{path}", data, content_type="application/json")


def stale_reauth(client):
    """The session's last password check is too old for a sensitive action
    (D6)."""
    session = client.session
    session["reauth_at"] = time.time() - 3600
    session.save()


def ms(dt) -> int:
    return int(dt.timestamp() * 1000)


def invite_key(secret: bytes) -> signing.SigningKey:
    """The signing key an invite link's secret gives."""
    return signing.SigningKey(wire.invite_seed(secret))


class Member:
    """One user with one device. Tracks, per workspace, the last control hash
    and its own device_seq."""

    def __init__(self, username: str, device_name: str = "Work laptop"):
        self.username = username
        # chosen by the device: it signs the create entry before the account
        # exists
        self.user_id = uuid.uuid4()
        self.identity = signing.SigningKey.generate()
        self.exchange = public.PrivateKey.generate()
        self.notify = public.PrivateKey.generate()
        self.device_id = uuid.uuid4()
        self.device_sign = signing.SigningKey.generate()
        self.device_exchange = public.PrivateKey.generate()
        self.device_name = device_name
        self.auth_key = os.urandom(32)
        self.prev: dict[uuid.UUID, bytes] = {}
        self.device_seq: dict[uuid.UUID, int] = {}
        self.keys: dict[uuid.UUID, dict[int, bytes]] = {}

    # --- entries ---

    def control(self, workspace_id: uuid.UUID, entry_type: str, **fields) -> dict:
        body = {
            "v": 1,
            "type": entry_type,
            "workspace_id": workspace_id.bytes,
            "signer": self.user_id.bytes,
            "time": int(time.time() * 1000),
            **fields,
        }
        if entry_type != "create":
            body["prev"] = self.prev[workspace_id]
        body_bytes = wire.encode(body)
        self.prev[workspace_id] = wire.control_hash(body_bytes)
        sig = self.identity.sign(wire.control_signing_input(body_bytes)).signature
        return {
            "kind": "control",
            "body": wire.b64e(body_bytes),
            "signature": wire.b64e(sig),
        }

    def create_entry(self, workspace_id, kind="personal") -> dict:
        return self.control(
            workspace_id,
            "create",
            kind=kind,
            key_commitment=wire.key_commitment(
                workspace_id.bytes, 0, self.keys[workspace_id][0]
            ),
            identity_pk=bytes(self.identity.verify_key),
            exchange_pk=bytes(self.exchange.public_key),
        )

    def device_entry(self, workspace_id) -> dict:
        return self.control(
            workspace_id,
            "device",
            device_id=self.device_id.bytes,
            sign_pk=bytes(self.device_sign.verify_key),
            exchange_pk=bytes(self.device_exchange.public_key),
            notify_pk=bytes(self.notify.public_key),
            name=self.device_name,
        )

    def rotate_entry(self, workspace_id, epoch: int, key: bytes) -> dict:
        return self.control(
            workspace_id,
            "rotate",
            epoch=epoch,
            key_commitment=wire.key_commitment(workspace_id.bytes, epoch, key),
        )

    def revoke_entry(self, workspace_id, lost=False) -> dict:
        return self.control(
            workspace_id, "revoke-device", device_id=self.device_id.bytes, lost=lost
        )

    def change(
        self,
        workspace_id,
        *,
        entity_type="spend",
        action="create",
        entity_id=None,
        payload=None,
        epoch=None,
        seen_seq=0,
        device_seq=None,
        sign_with=None,
        queued=False,
        rules=1,
    ) -> dict:
        epoch = max(self.keys[workspace_id]) if epoch is None else epoch
        env = {
            "v": 1,
            "rules": rules,
            "change_id": uuid.uuid4().bytes,
            "workspace_id": workspace_id.bytes,
            "entity_type": entity_type,
            "entity_id": (entity_id or uuid.uuid4()).bytes,
            "action": action,
            "author": self.user_id.bytes,
            "device_id": self.device_id.bytes,
            "epoch": epoch,
            "seen_seq": seen_seq,
            "client_time": int(time.time() * 1000),
        }
        if not queued:
            env["device_seq"] = (
                device_seq
                if device_seq is not None
                else self.device_seq.get(workspace_id, 0) + 1
            )
            self.device_seq[workspace_id] = env["device_seq"]
        envelope = wire.encode(env)
        nonce = os.urandom(24)
        plaintext = wire.encode(
            payload or {"amount_minor": 184250, "note": "Weekly vegetables"}
        )
        ciphertext = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            plaintext, envelope, nonce, self.keys[workspace_id][epoch]
        )
        sig = (
            (sign_with or self.device_sign)
            .sign(wire.change_signing_input(envelope, nonce, ciphertext))
            .signature
        )
        return {
            "kind": "change",
            "envelope": wire.b64e(envelope),
            "nonce": wire.b64e(nonce),
            "ciphertext": wire.b64e(ciphertext),
            "signature": wire.b64e(sig),
        }

    def join_proof(
        self, workspace_id: uuid.UUID, invite_id: uuid.UUID, secret: bytes
    ) -> bytes:
        """This member's join request, signed with the invite link's key."""
        signed = wire.join_signing_input(
            workspace_id.bytes,
            invite_id.bytes,
            self.user_id.bytes,
            bytes(self.identity.verify_key),
            bytes(self.exchange.public_key),
        )
        return invite_key(secret).sign(signed).signature

    def seal_for(self, member: Member, key: bytes) -> str:
        return wire.b64e(public.SealedBox(member.exchange.public_key).encrypt(key))

    def wrapped(self, member: Member, epoch: int, key: bytes) -> dict:
        """A workspace key sealed to `member`, as sent alongside entries."""
        return {
            "epoch": epoch,
            "user_id": str(member.user_id),
            "sealed": self.seal_for(member, key),
        }

    def invite_and_join(
        self, workspace_id: uuid.UUID, joiner: Member, role: str, expires: int = 1
    ) -> list[dict]:
        """An invite, and `joiner`'s join through it, both signed by this
        member (an earner)."""
        invite_id, secret = uuid.uuid4(), os.urandom(16)
        invite_pk = bytes(invite_key(secret).verify_key)
        invite = self.control(
            workspace_id,
            "invite",
            invite_id=invite_id.bytes,
            role=role,
            expires=expires,
            invite_pk=invite_pk,
        )
        join = self.control(
            workspace_id,
            "join",
            invite_id=invite_id.bytes,
            member=joiner.user_id.bytes,
            identity_pk=bytes(joiner.identity.verify_key),
            exchange_pk=bytes(joiner.exchange.public_key),
            proof=joiner.join_proof(workspace_id, invite_id, secret),
        )
        return [invite, join]

    # --- requests ---

    def device_payload(self) -> dict:
        return {
            "id": str(self.device_id),
            "sign_pk": wire.b64e(bytes(self.device_sign.verify_key)),
            "exchange_pk": wire.b64e(bytes(self.device_exchange.public_key)),
            "name": self.device_name,
        }

    def household_payload(self, workspace_id: uuid.UUID, key: bytes) -> dict:
        """A new household, with this member as its earner and `key` for epoch
        0."""
        self.keys[workspace_id] = {0: key}
        entries = [
            self.create_entry(workspace_id, "household"),
            self.device_entry(workspace_id),
        ]
        return {
            "id": str(workspace_id),
            "entries": entries,
            "wrapped_keys": [self.wrapped(self, 0, key)],
        }

    def signin_payload(self, device: Member | None = None) -> dict:
        """Signing in with this member's password, from `device` (another
        Member standing for a second device)."""
        return {
            "username": self.username,
            "auth_key": wire.b64e(self.auth_key),
            "device": (device or self).device_payload(),
        }

    def proven_signin_payload(self, client) -> dict:
        """signin_payload from this member's own device, with the salt call's
        challenge signed (review A.13)."""
        challenge = wire.b64d(
            post(client, "salt", {"username": self.username}).json()["challenge"]
        )
        sig = self.device_sign.sign(
            wire.signin_device_signing_input(
                challenge, self.device_id.bytes, self.username
            )
        ).signature
        return {
            **self.signin_payload(),
            "device_proof": {
                "challenge": wire.b64e(challenge),
                "signature": wire.b64e(sig),
            },
        }

    def reauth(self, client):
        """Confirm this member's password on `client`, as sensitive actions
        need (D6)."""
        return post(client, "reauth", {"auth_key": wire.b64e(self.auth_key)})

    def signup_payload(self, personal_id: uuid.UUID | None = None) -> dict:
        personal_id = personal_id or uuid.uuid4()
        self.personal_id = personal_id
        key = os.urandom(32)
        self.keys[personal_id] = {0: key}
        entries = [self.create_entry(personal_id), self.device_entry(personal_id)]
        return {
            "user_id": str(self.user_id),
            "username": self.username,
            "kdf": {"salt": wire.b64e(os.urandom(16)), **MIN_KDF},
            "auth_key": wire.b64e(self.auth_key),
            "identity_pk": wire.b64e(bytes(self.identity.verify_key)),
            "exchange_pk": wire.b64e(bytes(self.exchange.public_key)),
            "notify_pk": wire.b64e(bytes(self.notify.public_key)),
            "private_bundle": wire.b64e(os.urandom(120)),
            "umk_by_password": wire.b64e(os.urandom(72)),
            "umk_by_recovery": wire.b64e(os.urandom(72)),
            "device": self.device_payload(),
            "personal_workspace": {
                "id": str(personal_id),
                "entries": entries,
                "wrapped_key": self.seal_for(self, key),
            },
        }


class SoftAuthenticator:
    """A minimal WebAuthn authenticator (ES256, "none" attestation) for
    tests."""

    def __init__(self, rp_id="localhost", origin="http://localhost:3000"):
        self.rp_id, self.origin = rp_id, origin
        self.rp_hash = hashlib.sha256(rp_id.encode()).digest()
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(16)
        self.count = 0

    def _client_data(self, kind, options):
        return json.dumps(
            {
                "type": kind,
                "challenge": options["challenge"],
                "origin": self.origin,
                "crossOrigin": False,
            }
        ).encode()

    def create(self, options: dict) -> dict:
        nums = self.key.public_key().public_numbers()
        cose = cbor2.dumps(
            {
                1: 2,
                3: -7,
                -1: 1,
                -2: nums.x.to_bytes(32, "big"),
                -3: nums.y.to_bytes(32, "big"),
            }
        )
        auth_data = (
            self.rp_hash
            + bytes([0x45])
            + (0).to_bytes(4, "big")
            + bytes(16)
            + len(self.credential_id).to_bytes(2, "big")
            + self.credential_id
            + cose
        )
        attestation = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
        cid = wire.b64e(self.credential_id)
        return {
            "id": cid,
            "rawId": cid,
            "type": "public-key",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": wire.b64e(
                    self._client_data("webauthn.create", options)
                ),
                "attestationObject": wire.b64e(attestation),
            },
        }

    def get(self, options: dict, user_handle: bytes = b"") -> dict:
        self.count += 1
        auth_data = self.rp_hash + bytes([0x05]) + self.count.to_bytes(4, "big")
        client_data = self._client_data("webauthn.get", options)
        sig = self.key.sign(
            auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256())
        )
        cid = wire.b64e(self.credential_id)
        return {
            "id": cid,
            "rawId": cid,
            "type": "public-key",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": wire.b64e(client_data),
                "authenticatorData": wire.b64e(auth_data),
                "signature": wire.b64e(sig),
                "userHandle": wire.b64e(user_handle),
            },
        }
