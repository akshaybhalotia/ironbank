"""Generate spec/vectors/wire-v1.json, the byte-exact contract shared by the server and the client.

Run once when the wire format changes (never to make a failing test pass):
    bin/run python3 -m tools.make_vectors
Inputs are fixed, so the output is reproducible except for the sealed box, which is random by design and
is checked by opening it.
"""

import json
from pathlib import Path

from nacl import bindings, public, signing

from ironbank import wire

OUT = Path(__file__).resolve().parents[2] / "spec" / "vectors" / "wire-v1.json"


def h(b: bytes) -> str:
    return b.hex()


def seed(n: int) -> bytes:
    return bytes([n]) * 32


def main():
    vectors = {"format": "ironbank wire vectors v1", "note": "All byte strings are hex. Labels are ASCII."}

    # Password stretching and split. Production settings are 64 MiB and 3 passes; these are small to keep tests fast.
    password, salt = "correct horse battery staple", bytes(range(16))
    ops, mem = 2, 8 * 1024 * 1024
    stretched = wire.stretch_password(password, salt, ops, mem)
    auth_key, password_key = wire.split_password(stretched)
    vectors["password"] = {
        "password": password,
        "salt": h(salt),
        "opslimit": ops,
        "memlimit": mem,
        "algorithm": "argon2id13",
        "stretched": h(stretched),
        "auth_key": h(auth_key),
        "password_key": h(password_key),
        "kdf_contexts": {"auth_key": "ib_auth_", "password_key": "ib_unlck"},
        "kdf_subkey_id": 1,
    }

    # Recovery code
    raw = bytes(range(100, 120))
    code = wire.recovery_code_text(raw)
    vectors["recovery"] = {
        "bytes": h(raw),
        "code": code,
        "code_lowercase_no_hyphens": code.replace("-", "").lower(),
        "recovery_key": h(wire.recovery_key(code)),
    }

    # A data change
    device_key = signing.SigningKey(seed(1))
    workspace_key, nonce = seed(2), bytes(range(24))
    envelope_fields = {
        "v": 1,
        "rules": 1,
        "change_id": bytes.fromhex("0190f3a2b4c47d8e9f00112233445566"),
        "workspace_id": bytes.fromhex("11111111111111111111111111111111"),
        "entity_type": "spend",
        "entity_id": bytes.fromhex("22222222222222222222222222222222"),
        "action": "create",
        "author": bytes.fromhex("33333333333333333333333333333333"),
        "device_id": bytes.fromhex("44444444444444444444444444444444"),
        "device_seq": 1,
        "epoch": 0,
        "seen_seq": 2,
        "client_time": 1796000000000,
    }
    envelope = wire.encode(envelope_fields)
    payload = wire.encode(
        {"amount_minor": 184250, "currency": "INR", "head_id": bytes.fromhex("55" * 16), "note": "Weekly vegetables"}
    )
    ciphertext = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(payload, envelope, nonce, workspace_key)
    signing_input = wire.change_signing_input(envelope, nonce, ciphertext)
    vectors["change"] = {
        "device_signing_seed": h(seed(1)),
        "device_signing_public": h(bytes(device_key.verify_key)),
        "workspace_key": h(workspace_key),
        "nonce": h(nonce),
        "envelope_fields": {k: (h(v) if isinstance(v, bytes) else v) for k, v in envelope_fields.items()},
        "envelope_bytes_fields": [k for k, v in envelope_fields.items() if isinstance(v, bytes)],
        "envelope": h(envelope),
        "payload": h(payload),
        "ciphertext": h(ciphertext),
        "signing_input": h(signing_input),
        "signature": h(device_key.sign(signing_input).signature),
    }

    # A control entry: create
    identity_key = signing.SigningKey(seed(3))
    exchange_key = public.PrivateKey(seed(4))
    body_fields = {
        "v": 1,
        "type": "create",
        "workspace_id": envelope_fields["workspace_id"],
        "kind": "personal",
        "signer": envelope_fields["author"],
        "time": 1796000000000,
        "identity_pk": bytes(identity_key.verify_key),
        "exchange_pk": bytes(exchange_key.public_key),
        "key_commitment": wire.key_commitment(envelope_fields["workspace_id"], 0, workspace_key),
    }
    body = wire.encode(body_fields)
    vectors["key_commitment"] = {
        "workspace_id": h(envelope_fields["workspace_id"]),
        "epoch": 0,
        "key": h(workspace_key),
        "commitment": h(wire.key_commitment(envelope_fields["workspace_id"], 0, workspace_key)),
    }
    vectors["control"] = {
        "identity_signing_seed": h(seed(3)),
        "exchange_secret": h(seed(4)),
        "body_fields": {k: (h(v) if isinstance(v, bytes) else v) for k, v in body_fields.items()},
        "body_bytes_fields": [k for k, v in body_fields.items() if isinstance(v, bytes)],
        "body": h(body),
        "hash": h(wire.control_hash(body)),
        "signing_input": h(wire.control_signing_input(body)),
        "signature": h(identity_key.sign(wire.control_signing_input(body)).signature),
    }

    # Invite join MAC and device pairing MAC
    invite_secret = seed(5)[:16]
    vectors["join_mac"] = {
        "invite_secret": h(invite_secret),
        "identity_pk": h(bytes(identity_key.verify_key)),
        "exchange_pk": h(bytes(exchange_key.public_key)),
        "mac": h(wire.join_mac(invite_secret, bytes(identity_key.verify_key), bytes(exchange_key.public_key))),
    }
    pairing_secret = seed(6)[:15]
    vectors["pairing_mac"] = {
        "pairing_secret": h(pairing_secret),
        "payload": h(bytes(exchange_key.public_key)),
        "mac": h(wire.pairing_mac(pairing_secret, bytes(exchange_key.public_key))),
    }

    # Wrapping a workspace key to a member's exchange key (random each time; check by opening)
    sealed = public.SealedBox(exchange_key.public_key).encrypt(workspace_key)
    vectors["sealed_box"] = {
        "recipient_secret": h(seed(4)),
        "recipient_public": h(bytes(exchange_key.public_key)),
        "sealed": h(sealed),
        "opens_to": h(workspace_key),
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(vectors, indent=2) + "\n")
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
