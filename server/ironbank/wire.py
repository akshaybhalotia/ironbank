"""The wire format from protocol.md: canonical CBOR, signing inputs, hashes and
MACs.

The shared test vectors in spec/vectors/wire-v1.json pin every byte here; the
client must produce the same bytes. Signed bytes are always checked exactly as
received, never re-encoded first.
"""

import base64

import cbor2
from nacl import exceptions as nacl_exceptions
from nacl import hashlib as nacl_hashlib
from nacl import signing
from nacl.pwhash import argon2id

CHANGE_LABEL = b"ironbank/change/v1"
CONTROL_LABEL = b"ironbank/control/v1"
CONTROL_HASH_LABEL = b"ironbank/control-hash/v1"
INVITE_KEY_LABEL = b"ironbank/invite-key/v1"
JOIN_LABEL = b"ironbank/join/v1"
PAIRING_KEY_LABEL = b"ironbank/pairing-key/v1"
PAIRING_MAC_LABEL = b"ironbank/pairing/v1"
REPLACE_KEYS_LABEL = b"ironbank/replace-keys/v1"
SNAPSHOT_LABEL = b"ironbank/snapshot/v1"
SIGNIN_DEVICE_LABEL = b"ironbank/signin-device/v1"
KEY_COMMITMENT_LABEL = b"ironbank/key-commitment/v1"


class WireError(ValueError):
    """Bytes that don't follow the wire format."""


# --- base64url, no padding (JSON transport for bytes)
#     ---------------------------------------------------


def b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def b64d(text: str) -> bytes:
    if not isinstance(text, str):
        raise WireError("expected base64url text")
    try:
        return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (ValueError, TypeError) as e:
        raise WireError("bad base64url") from e


# --- canonical CBOR (RFC 8949 §4.2.1 core deterministic encoding)
#     ----------------------------------------
# Allowed: maps with text keys, text, byte strings, integers within ±(2^53 - 1)
# (exact in JavaScript too), booleans, arrays. No floats, tags, null or
# indefinite lengths.


def _check_types(value, depth=0):
    if depth > 8:
        raise WireError("nested too deep")
    if isinstance(value, bool) or isinstance(value, (bytes, str)):
        return
    if isinstance(value, int):
        if not -(2**53 - 1) <= value <= 2**53 - 1:
            raise WireError("integer out of range")
        return
    if isinstance(value, list):
        for v in value:
            _check_types(v, depth + 1)
        return
    if isinstance(value, dict):
        for k, v in value.items():
            if not isinstance(k, str):
                raise WireError("map keys must be text")
            _check_types(v, depth + 1)
        return
    raise WireError(f"type not allowed: {type(value).__name__}")


def encode(value) -> bytes:
    _check_types(value)
    return cbor2.dumps(value, canonical=True)


def decode(data: bytes) -> dict:
    """Decode canonical CBOR, refusing anything that isn't byte-for-byte
    canonical."""
    try:
        value = cbor2.loads(data)
    except Exception as e:  # cbor2 raises several error types
        raise WireError("not CBOR") from e
    if not isinstance(value, dict):
        raise WireError("expected a map")
    _check_types(value)
    if cbor2.dumps(value, canonical=True) != data:
        raise WireError("not canonical CBOR")
    return value


# --- hashes and MACs (BLAKE2b)
# ----------------------------------------------------------------------------


def blake2b(data: bytes, key: bytes = b"", size: int = 32) -> bytes:
    return nacl_hashlib.blake2b(data, digest_size=size, key=key).digest()


# --- key derivation, as libsodium does it
#     -----------------------------------------------------------------
# The client does these with libsodium.js; they live here so the shared vectors
# can be generated and checked.


def kdf_derive(
    master_key: bytes, subkey_id: int, context: bytes, size: int = 32
) -> bytes:
    """libsodium crypto_kdf_derive_from_key: BLAKE2b keyed with the master key,
    id in the salt, context as personal."""
    if len(master_key) != 32 or len(context) != 8:
        raise WireError("kdf needs a 32-byte key and an 8-byte context")
    salt = subkey_id.to_bytes(8, "little") + bytes(8)
    person = context + bytes(8)
    return nacl_hashlib.blake2b(
        b"", digest_size=size, key=master_key, salt=salt, person=person
    ).digest()


def stretch_password(password: str, salt: bytes, opslimit: int, memlimit: int) -> bytes:
    """crypto_pwhash with Argon2id 1.3, 32 bytes."""
    return argon2id.kdf(
        32, password.encode("utf-8"), salt, opslimit=opslimit, memlimit=memlimit
    )


def split_password(stretched: bytes) -> tuple[bytes, bytes]:
    """(auth_key, password_key): the first is sent to sign in, the second never
    leaves the device."""
    return kdf_derive(stretched, 1, b"ib_auth_"), kdf_derive(stretched, 1, b"ib_unlck")


CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def recovery_code_bytes(code: str) -> bytes:
    """32 Crockford base32 characters -> 20 bytes. Case, spaces and hyphens are
    ignored; I/L read as 1, O as 0."""
    cleaned = (
        code.upper()
        .replace("-", "")
        .replace(" ", "")
        .translate(str.maketrans("ILO", "110"))
    )
    if len(cleaned) != 32 or any(c not in CROCKFORD for c in cleaned):
        raise WireError("a recovery code is 32 characters")
    n = 0
    for c in cleaned:
        n = (n << 5) | CROCKFORD.index(c)
    return n.to_bytes(20, "big")


def crockford_text(raw: bytes) -> str:
    n, size = int.from_bytes(raw, "big"), len(raw) * 8 // 5
    chars = "".join(CROCKFORD[(n >> (5 * i)) & 31] for i in reversed(range(size)))
    return "-".join(chars[i : i + 4] for i in range(0, size, 4))


def recovery_code_text(raw: bytes) -> str:
    if len(raw) != 20:
        raise WireError("a recovery code holds 20 bytes")
    return crockford_text(raw)


def recovery_key(code: str) -> bytes:
    master = blake2b(b"ironbank/recovery/v1" + recovery_code_bytes(code))
    return kdf_derive(master, 1, b"ib_recov")


def control_hash(body: bytes) -> bytes:
    return blake2b(CONTROL_HASH_LABEL + body)


def invite_seed(invite_secret: bytes) -> bytes:
    """The invite's Ed25519 seed. Only the link holds the secret; the log holds
    just the public key."""
    return blake2b(INVITE_KEY_LABEL + invite_secret)


def join_signing_input(
    workspace_id: bytes,
    invite_id: bytes,
    member: bytes,
    identity_pk: bytes,
    exchange_pk: bytes,
) -> bytes:
    return JOIN_LABEL + workspace_id + invite_id + member + identity_pk + exchange_pk


def pairing_mac(pairing_secret: bytes, payload: bytes) -> bytes:
    key = blake2b(PAIRING_KEY_LABEL + pairing_secret)
    return blake2b(PAIRING_MAC_LABEL + payload, key=key)


# --- signatures (Ed25519)
# ---------------------------------------------------------------------------------


def change_signing_input(envelope: bytes, nonce: bytes, ciphertext: bytes) -> bytes:
    return CHANGE_LABEL + envelope + nonce + ciphertext


def control_signing_input(body: bytes) -> bytes:
    return CONTROL_LABEL + body


def replace_keys_proof_input(
    workspace_id: bytes, old_identity_pk: bytes, identity_pk: bytes, exchange_pk: bytes
) -> bytes:
    return (
        REPLACE_KEYS_LABEL + workspace_id + old_identity_pk + identity_pk + exchange_pk
    )


def key_commitment(workspace_id: bytes, epoch: int, key: bytes) -> bytes:
    """Signed into create and rotate entries, so a device can tell a genuine
    workspace key from a planted one."""
    return blake2b(KEY_COMMITMENT_LABEL + workspace_id + epoch.to_bytes(4, "big") + key)


def snapshot_signing_input(
    workspace_id: bytes, seq: int, epoch: int, blob_hash: bytes
) -> bytes:
    """blob_hash is BLAKE2b-256 of the encrypted snapshot file."""
    return (
        SNAPSHOT_LABEL
        + workspace_id
        + seq.to_bytes(8, "big")
        + epoch.to_bytes(4, "big")
        + blob_hash
    )


def signin_device_signing_input(
    challenge: bytes, device_id: bytes, username: str
) -> bytes:
    """What a device signs to show sign-in it holds its key (review A.13): the
    salt call's one-time challenge."""
    return SIGNIN_DEVICE_LABEL + challenge + device_id + username.encode()


def verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    try:
        signing.VerifyKey(public_key).verify(message, signature)
        return True
    except nacl_exceptions.BadSignatureError, nacl_exceptions.ValueError, TypeError:
        return False
