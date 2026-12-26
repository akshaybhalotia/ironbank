"""Be a device in tests.

The test helpers make keys, sign control entries and encrypt changes as the
client will do it.
"""

import hashlib
import json
import os
import time
import uuid

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from nacl import bindings, public, signing

from tallybound import wire

# The minimum of protocol.md. The server does not accept lower values.
MIN_KDF = {"opslimit": 3, "memlimit": 256 * 1024 * 1024}


def post(client, path, data):
    """Send a JSON ``POST`` request to the API.

    :param client: The test client of Django.
    :param path: The path after ``/api/v1/``.
    :param data: The JSON body.
    :returns: The response.
    """
    return client.post(f"/api/v1/{path}", data, content_type="application/json")


def stale_reauth(client):
    """Move the last password check of the session out of the time limit for a
    sensitive action (D6).

    :param client: The test client of Django.
    """
    session = client.session
    session["reauth_at"] = time.time() - 3600
    session.save()


def ms(dt) -> int:
    """Change a datetime into milliseconds since 1970.

    :param dt: The datetime.
    :returns: The milliseconds.
    """
    return int(dt.timestamp() * 1000)


def invite_key(secret: bytes) -> signing.SigningKey:
    """Get the signing key that the secret of an invite link gives.

    :param secret: The secret from the link.
    :returns: The signing key.
    """
    return signing.SigningKey(wire.invite_seed(secret))


class Member:
    """Be one user with one device.

    For each workspace, the member keeps the last control hash and the
    ``device_seq`` of its device.
    """

    def __init__(self, username: str, device_name: str = "Work laptop"):
        """Make the keys and the IDs of a new user and its device.

        :param username: The username.
        :param device_name: The name of the device, as the user sees it.
        """
        self.username = username
        # The device selects the user ID, because the device signs the
        # ``create`` entry before the server makes the account.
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
        """Make a control entry, signed with the identity key of this member.

        Each entry after ``create`` contains the hash of the previous entry as
        ``prev``.

        :param workspace_id: The ID of the workspace.
        :param entry_type: The type of the entry, for example ``invite``.
        :param fields: The other fields of the body.
        :returns: The entry, as the API accepts it.
        """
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
        """Make the ``create`` entry of a workspace, with the key commitment
        for epoch 0.

        :param workspace_id: The ID of the workspace.
        :param kind: ``personal`` or ``household``.
        :returns: The entry.
        """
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
        """Make the ``device`` entry that adds the device of this member to a
        workspace.

        :param workspace_id: The ID of the workspace.
        :returns: The entry.
        """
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
        """Make a ``rotate`` entry for a new workspace key.

        :param workspace_id: The ID of the workspace.
        :param epoch: The epoch of the new key.
        :param key: The new key.
        :returns: The entry.
        """
        return self.control(
            workspace_id,
            "rotate",
            epoch=epoch,
            key_commitment=wire.key_commitment(workspace_id.bytes, epoch, key),
        )

    def revoke_entry(self, workspace_id, lost=False) -> dict:
        """Make a ``revoke-device`` entry for the device of this member.

        :param workspace_id: The ID of the workspace.
        :param lost: The value of ``lost`` in the entry.
        :returns: The entry.
        """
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
        """Make a change, encrypted and signed as the client will do it.

        :param workspace_id: The ID of the workspace.
        :param entity_type: The type of the entity, for example ``spend``.
        :param action: The action, for example ``create``.
        :param entity_id: The ID of the entity. A new ID if None.
        :param payload: The content to encrypt. A spend if None.
        :param epoch: The epoch of the key. The maximum epoch if None.
        :param seen_seq: The last seq that the device saw.
        :param device_seq: The ``device_seq``. The next one if None.
        :param sign_with: The key that signs the change. The device key if
            None.
        :param queued: If ``True``, the change has no ``device_seq``, as a
            queued change.
        :param rules: The content-rules version.
        :returns: The change, as the API accepts it.
        """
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
        """Sign the join request of this member with the key of the invite
        link.

        :param workspace_id: The ID of the workspace.
        :param invite_id: The ID of the invite.
        :param secret: The secret from the invite link.
        :returns: The signature.
        """
        signed = wire.join_signing_input(
            workspace_id.bytes,
            invite_id.bytes,
            self.user_id.bytes,
            bytes(self.identity.verify_key),
            bytes(self.exchange.public_key),
        )
        return invite_key(secret).sign(signed).signature

    def seal_for(self, member: Member, key: bytes) -> str:
        """Seal a key to the exchange key of a member.

        :param member: The member who gets the key.
        :param key: The key.
        :returns: The sealed key, as base64url.
        """
        return wire.b64e(public.SealedBox(member.exchange.public_key).encrypt(key))

    def wrapped(self, member: Member, epoch: int, key: bytes) -> dict:
        """Make a workspace key sealed to ``member``, as the client sends it
        with entries.

        :param member: The member who gets the key.
        :param epoch: The epoch of the key.
        :param key: The workspace key.
        :returns: The wrapped key, as the API accepts it.
        """
        return {
            "epoch": epoch,
            "user_id": str(member.user_id),
            "sealed": self.seal_for(member, key),
        }

    def invite_and_join(
        self, workspace_id: uuid.UUID, joiner: Member, role: str, expires: int = 1
    ) -> list[dict]:
        """Make an invite and the join of ``joiner`` through it.

        This member (an earner) signs the two entries.

        :param workspace_id: The ID of the workspace.
        :param joiner: The member who joins.
        :param role: The role that the invite gives.
        :param expires: The value of ``expires`` in the invite entry.
        :returns: The invite entry and the join entry.
        """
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
        """Give the device of this member, as the API accepts it.

        :returns: The ID, the public keys and the name of the device.
        """
        return {
            "id": str(self.device_id),
            "sign_pk": wire.b64e(bytes(self.device_sign.verify_key)),
            "exchange_pk": wire.b64e(bytes(self.device_exchange.public_key)),
            "name": self.device_name,
        }

    def household_payload(self, workspace_id: uuid.UUID, key: bytes) -> dict:
        """Make the request body for a new household.

        This member is the earner of the household, and ``key`` is the key for
        epoch 0.

        :param workspace_id: The ID of the household.
        :param key: The workspace key.
        :returns: The body.
        """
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
        """Make the request body to sign in with the password of this member.

        :param device: The device that signs in: a different ``Member`` that
            is an other device. The device of this member if None.
        :returns: The body.
        """
        return {
            "username": self.username,
            "auth_key": wire.b64e(self.auth_key),
            "device": (device or self).device_payload(),
        }

    def proven_signin_payload(self, client) -> dict:
        """Make ``signin_payload`` from the device of this member, with the
        challenge of the salt request signed (review A.13).

        :param client: The test client of Django.
        :returns: The body.
        """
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
        """Do the password check again for this member on ``client``, because
        it is necessary for sensitive actions (D6).

        :param client: The test client of Django.
        :returns: The response.
        """
        return post(client, "reauth", {"auth_key": wire.b64e(self.auth_key)})

    def signup_payload(self, personal_id: uuid.UUID | None = None) -> dict:
        """Make the request body for a new account with a personal workspace.

        :param personal_id: The ID of the personal workspace. A new ID if None.
        :returns: The body.
        """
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
    """Be a small WebAuthn authenticator for tests (ES256, "none"
    attestation)."""

    def __init__(self, rp_id="localhost", origin="http://localhost:3000"):
        """Make a new credential key.

        :param rp_id: The ID of the relying party.
        :param origin: The origin of the page.
        """
        self.rp_id, self.origin = rp_id, origin
        self.rp_hash = hashlib.sha256(rp_id.encode()).digest()
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(16)
        self.count = 0

    def _client_data(self, kind, options):
        """Make the client data for a WebAuthn operation.

        :param kind: ``webauthn.create`` or ``webauthn.get``.
        :param options: The options from the server.
        :returns: The client data, as JSON bytes.
        """
        return json.dumps(
            {
                "type": kind,
                "challenge": options["challenge"],
                "origin": self.origin,
                "crossOrigin": False,
            }
        ).encode()

    def create(self, options: dict) -> dict:
        """Make a new passkey, as ``navigator.credentials.create`` does.

        :param options: The registration options from the server.
        :returns: The credential, as the API accepts it.
        """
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
        """Sign in with the passkey, as ``navigator.credentials.get`` does.

        Each time, this method increases the signature count.

        :param options: The options from the server.
        :param user_handle: The value for ``userHandle``.
        :returns: The assertion, as the API accepts it.
        """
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
