"""A stand-in for a real device in tests: makes keys, signs control entries and encrypts changes as the client will."""

import os
import time
import uuid

from nacl import bindings, public, signing

from ironbank import wire

FAST_KDF = {"opslimit": 3, "memlimit": 64 * 1024 * 1024}


def b64(b: bytes) -> str:
    return wire.b64e(b)


def invite_key(secret: bytes) -> signing.SigningKey:
    """The signing key an invite link's secret gives."""
    return signing.SigningKey(wire.invite_seed(secret))


class Member:
    """One user with one device. Tracks, per workspace, the last control hash and its own device_seq."""

    def __init__(self, username: str, device_name: str = "Work laptop"):
        self.username = username
        self.user_id = uuid.uuid4()  # chosen by the device: it signs the create entry before the account exists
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
        return {"kind": "control", "body": b64(body_bytes), "signature": b64(sig)}

    def create_entry(self, workspace_id, kind="personal") -> dict:
        return self.control(
            workspace_id,
            "create",
            kind=kind,
            key_commitment=wire.key_commitment(workspace_id.bytes, 0, self.keys[workspace_id][0]),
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
            workspace_id, "rotate", epoch=epoch, key_commitment=wire.key_commitment(workspace_id.bytes, epoch, key)
        )

    def revoke_entry(self, workspace_id, lost=False) -> dict:
        return self.control(workspace_id, "revoke-device", device_id=self.device_id.bytes, lost=lost)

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
            env["device_seq"] = device_seq if device_seq is not None else self.device_seq.get(workspace_id, 0) + 1
            self.device_seq[workspace_id] = env["device_seq"]
        envelope = wire.encode(env)
        nonce = os.urandom(24)
        plaintext = wire.encode(payload or {"amount_minor": 184250, "note": "Weekly vegetables"})
        ciphertext = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            plaintext, envelope, nonce, self.keys[workspace_id][epoch]
        )
        sig = (sign_with or self.device_sign).sign(wire.change_signing_input(envelope, nonce, ciphertext)).signature
        return {
            "kind": "change",
            "envelope": b64(envelope),
            "nonce": b64(nonce),
            "ciphertext": b64(ciphertext),
            "signature": b64(sig),
        }

    def join_proof(self, workspace_id: uuid.UUID, invite_id: uuid.UUID, secret: bytes) -> bytes:
        """This member's join request, signed with the invite link's key."""
        signed = wire.join_signing_input(
            workspace_id.bytes, invite_id.bytes, bytes(self.identity.verify_key), bytes(self.exchange.public_key)
        )
        return invite_key(secret).sign(signed).signature

    def seal_for(self, member: Member, key: bytes) -> str:
        return b64(public.SealedBox(member.exchange.public_key).encrypt(key))

    # --- requests ---

    def device_payload(self) -> dict:
        return {
            "id": str(self.device_id),
            "sign_pk": b64(bytes(self.device_sign.verify_key)),
            "exchange_pk": b64(bytes(self.device_exchange.public_key)),
            "name": self.device_name,
        }

    def signup_payload(self, personal_id: uuid.UUID | None = None) -> dict:
        personal_id = personal_id or uuid.uuid4()
        self.personal_id = personal_id
        key = os.urandom(32)
        self.keys[personal_id] = {0: key}
        entries = [self.create_entry(personal_id), self.device_entry(personal_id)]
        return {
            "user_id": str(self.user_id),
            "username": self.username,
            "kdf": {"salt": b64(os.urandom(16)), **FAST_KDF},
            "auth_key": b64(self.auth_key),
            "identity_pk": b64(bytes(self.identity.verify_key)),
            "exchange_pk": b64(bytes(self.exchange.public_key)),
            "notify_pk": b64(bytes(self.notify.public_key)),
            "private_bundle": b64(os.urandom(120)),
            "umk_by_password": b64(os.urandom(72)),
            "umk_by_recovery": b64(os.urandom(72)),
            "device": self.device_payload(),
            "personal_workspace": {"id": str(personal_id), "entries": entries, "wrapped_key": self.seal_for(self, key)},
        }


class SoftAuthenticator:
    """A minimal WebAuthn authenticator (ES256, "none" attestation) for tests."""

    def __init__(self, rp_id="localhost", origin="http://localhost:3000"):
        import hashlib

        from cryptography.hazmat.primitives.asymmetric import ec

        self.rp_id, self.origin = rp_id, origin
        self.rp_hash = hashlib.sha256(rp_id.encode()).digest()
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(16)
        self.count = 0

    def _client_data(self, kind, options):
        import json

        return json.dumps({"type": kind, "challenge": options["challenge"], "origin": self.origin, "crossOrigin": False}).encode()

    def create(self, options: dict) -> dict:
        import cbor2

        nums = self.key.public_key().public_numbers()
        cose = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: nums.x.to_bytes(32, "big"), -3: nums.y.to_bytes(32, "big")})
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
        cid = b64(self.credential_id)
        return {
            "id": cid,
            "rawId": cid,
            "type": "public-key",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": b64(self._client_data("webauthn.create", options)),
                "attestationObject": b64(attestation),
            },
        }

    def get(self, options: dict, user_handle: bytes = b"") -> dict:
        import hashlib

        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ec

        self.count += 1
        auth_data = self.rp_hash + bytes([0x05]) + self.count.to_bytes(4, "big")
        client_data = self._client_data("webauthn.get", options)
        sig = self.key.sign(auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        cid = b64(self.credential_id)
        return {
            "id": cid,
            "rawId": cid,
            "type": "public-key",
            "clientExtensionResults": {},
            "response": {
                "clientDataJSON": b64(client_data),
                "authenticatorData": b64(auth_data),
                "signature": b64(sig),
                "userHandle": b64(user_handle),
            },
        }
