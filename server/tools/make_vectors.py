"""Generate ``spec/vectors/wire-v1.json``, the wire vectors.

The server and the client must make each byte the same as this file.

Run this script one time when the wire format changes. Do not run it to
correct a test that fails::

    bin/run python3 -m tools.make_vectors

The inputs are constant. Thus each run gives the same output. The sealed box is
the exception, because it is always random. The tests open the sealed box
to check it.
"""

import json
from pathlib import Path

from nacl import bindings, public, signing

from tallybound import wire

OUT = Path(__file__).resolve().parents[2] / "spec" / "vectors" / "wire-v1.json"


def h(b: bytes) -> str:
    """Write bytes as hex.

    :param b: The bytes.
    :returns: The hex text.
    """
    return b.hex()


def seed(n: int) -> bytes:
    """Make a constant seed of 32 bytes, for keys that must not change.

    :param n: The value of each byte.
    :returns: The 32 bytes.
    """
    return bytes([n]) * 32


def main():
    """Calculate all the vectors and write them to ``OUT``."""
    vectors = {
        "format": "tallybound wire vectors v1",
        "note": "All byte strings are hex. Labels are ASCII.",
    }

    # Stretch and divide the password. The settings of the app are 256 MiB and
    # 3 passes. These values are small, because the tests must be fast.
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

    # The recovery code
    raw = bytes(range(100, 120))
    code = wire.recovery_code_text(raw)
    vectors["recovery"] = {
        "bytes": h(raw),
        "code": code,
        "code_lowercase_no_hyphens": code.replace("-", "").lower(),
        "recovery_key": h(wire.recovery_key(code)),
    }

    # A change to the data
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
        {
            "amount_minor": 184250,
            "currency": "INR",
            "head_id": bytes.fromhex("55" * 16),
            "note": "Weekly vegetables",
        }
    )
    ciphertext = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
        payload, envelope, nonce, workspace_key
    )
    signing_input = wire.change_signing_input(envelope, nonce, ciphertext)
    vectors["change"] = {
        "device_signing_seed": h(seed(1)),
        "device_signing_public": h(bytes(device_key.verify_key)),
        "workspace_key": h(workspace_key),
        "nonce": h(nonce),
        "envelope_fields": {
            k: (h(v) if isinstance(v, bytes) else v) for k, v in envelope_fields.items()
        },
        "envelope_bytes_fields": [
            k for k, v in envelope_fields.items() if isinstance(v, bytes)
        ],
        "envelope": h(envelope),
        "payload": h(payload),
        "ciphertext": h(ciphertext),
        "signing_input": h(signing_input),
        "signature": h(device_key.sign(signing_input).signature),
    }

    # A control entry of the type "create"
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
        "key_commitment": wire.key_commitment(
            envelope_fields["workspace_id"], 0, workspace_key
        ),
    }
    body = wire.encode(body_fields)
    vectors["key_commitment"] = {
        "workspace_id": h(envelope_fields["workspace_id"]),
        "epoch": 0,
        "key": h(workspace_key),
        "commitment": h(
            wire.key_commitment(envelope_fields["workspace_id"], 0, workspace_key)
        ),
    }
    vectors["control"] = {
        "identity_signing_seed": h(seed(3)),
        "exchange_secret": h(seed(4)),
        "body_fields": {
            k: (h(v) if isinstance(v, bytes) else v) for k, v in body_fields.items()
        },
        "body_bytes_fields": [
            k for k, v in body_fields.items() if isinstance(v, bytes)
        ],
        "body": h(body),
        "hash": h(wire.control_hash(body)),
        "signing_input": h(wire.control_signing_input(body)),
        "signature": h(identity_key.sign(wire.control_signing_input(body)).signature),
    }

    # The signing key of an invite, from the secret of the link, and the join
    # request that it signs. Then the MAC of a device pairing.
    invite_secret, invite_id = seed(5)[:16], bytes.fromhex("55" * 16)
    invite_key = signing.SigningKey(wire.invite_seed(invite_secret))
    workspace_id = envelope_fields["workspace_id"]
    member = envelope_fields["author"]
    join_input = wire.join_signing_input(
        workspace_id,
        invite_id,
        member,
        bytes(identity_key.verify_key),
        bytes(exchange_key.public_key),
    )
    vectors["join_proof"] = {
        "invite_secret": h(invite_secret),
        "invite_pk": h(bytes(invite_key.verify_key)),
        "workspace_id": h(workspace_id),
        "invite_id": h(invite_id),
        "member": h(member),
        "identity_pk": h(bytes(identity_key.verify_key)),
        "exchange_pk": h(bytes(exchange_key.public_key)),
        "signing_input": h(join_input),
        "proof": h(invite_key.sign(join_input).signature),
    }
    pairing_secret = seed(6)[:15]
    vectors["pairing_mac"] = {
        "pairing_secret": h(pairing_secret),
        "payload": h(bytes(exchange_key.public_key)),
        "mac": h(wire.pairing_mac(pairing_secret, bytes(exchange_key.public_key))),
    }

    # A workspace key, sealed to the exchange key of a member. The box is
    # different each time. Thus the tests open it to check it.
    sealed = public.SealedBox(exchange_key.public_key).encrypt(workspace_key)
    vectors["sealed_box"] = {
        "recipient_secret": h(seed(4)),
        "recipient_public": h(bytes(exchange_key.public_key)),
        "sealed": h(sealed),
        "opens_to": h(workspace_key),
    }

    vectors["client_formats"] = client_formats()

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(vectors, indent=2) + "\n")
    print(f"wrote {OUT}")


def _aead_box(key: bytes, nonce: bytes, message: bytes, ad: bytes) -> bytes:
    """Seal a message in the box that each client-only format uses.

    A client-only format is a format that only the devices read.

    The box is ``nonce ‖ XChaCha20-Poly1305(key, nonce, message, ad)``.

    :param key: The key of 32 bytes.
    :param nonce: The nonce of 24 bytes.
    :param message: The message to seal.
    :param ad: The associated data.
    :returns: The nonce, then the ciphertext.
    """
    return nonce + bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
        message, ad, nonce, key
    )


def client_formats():
    """Calculate the vectors of the formats that only devices read.

    See protocol.md, "Formats only devices read". The server keeps these
    formats as bytes that it cannot read.

    :returns: The vectors for each format.
    """
    user_id, workspace_id = bytes.fromhex("33" * 16), bytes.fromhex("11" * 16)
    umk, password_key, recovery_key = seed(20), seed(21), seed(22)
    workspace_key, epoch = seed(23), 2
    nonce = bytes(range(100, 124))
    out: dict = {
        "note": (
            "Every box is nonce (24 bytes) ‖ XChaCha20-Poly1305 ciphertext, "
            "with the associated data shown."
        )
    }

    for name, key, label in (
        ("umk_by_password", password_key, b"tallybound/umk-by-password/v1"),
        ("umk_by_recovery", recovery_key, b"tallybound/umk-by-recovery/v1"),
    ):
        ad = label + user_id
        out[name] = {
            "user_id": h(user_id),
            "key": h(key),
            "umk": h(umk),
            "nonce": h(nonce),
            "ad": h(ad),
        }
        out[name]["box"] = h(_aead_box(key, nonce, umk, ad))

    bundle_fields = {
        "v": 1,
        "identity_seed": seed(24),
        "exchange_sk": seed(25),
        "notify_sk": seed(26),
        "recovery_code": seed(27)[:20],
    }
    plain, ad = wire.encode(bundle_fields), b"tallybound/key-bundle/v1" + user_id
    out["key_bundle"] = {
        "user_id": h(user_id),
        "umk": h(umk),
        "fields": {
            k: (h(v) if isinstance(v, bytes) else v) for k, v in bundle_fields.items()
        },
        "plaintext": h(plain),
        "nonce": h(nonce),
        "ad": h(ad),
        "box": h(_aead_box(umk, nonce, plain, ad)),
    }

    role_id, role_name = bytes.fromhex("66" * 16), "Bill payer"
    ad = b"tallybound/role-name/v1" + workspace_id + role_id
    out["role_name_box"] = {
        "workspace_id": h(workspace_id),
        "role_id": h(role_id),
        "epoch": epoch,
        "workspace_key": h(workspace_key),
        "name": role_name,
        "nonce": h(nonce),
        "ad": h(ad),
        "box": h(
            epoch.to_bytes(4, "big")
            + _aead_box(workspace_key, nonce, role_name.encode(), ad)
        ),
    }

    secret, create_hash, pairing_secret, exchange_pk = (
        seed(28)[:16],
        seed(29),
        seed(30)[:15],
        seed(31),
    )
    out["invite_link"] = {
        "workspace_id": "11111111-1111-1111-1111-111111111111",
        "invite_id": "55555555-5555-5555-5555-555555555555",
        "secret": h(secret),
        "create_hash": h(create_hash),
        "path": (
            "/join/11111111-1111-1111-1111-111111111111"
            "/55555555-5555-5555-5555-555555555555"
        ),
        "fragment": f"{wire.b64e(secret)}.{wire.b64e(create_hash)}",
    }
    out["pairing_link"] = {
        "secret": h(pairing_secret),
        "exchange_pk": h(exchange_pk),
        "path": "/pair",
        "fragment": f"{wire.b64e(pairing_secret)}.{wire.b64e(exchange_pk)}",
        "code": wire.crockford_text(pairing_secret),
    }
    return out


if __name__ == "__main__":
    main()
