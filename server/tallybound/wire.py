"""Encode the wire format of protocol.md: canonical CBOR, signing inputs,
hashes and MACs.

The test vectors in spec/vectors/wire-v1.json show each byte of this format.
The client and the server use the same vectors. The client must make the same
bytes. The server always examines signed bytes as it received them, with no
change. It does not encode them again before the check.
"""

import base64

import cbor2
from nacl import exceptions as nacl_exceptions
from nacl import hashlib as nacl_hashlib
from nacl import signing
from nacl.pwhash import argon2id

CHANGE_LABEL = b"tallybound/change/v1"
CONTROL_LABEL = b"tallybound/control/v1"
CONTROL_HASH_LABEL = b"tallybound/control-hash/v1"
INVITE_KEY_LABEL = b"tallybound/invite-key/v1"
JOIN_LABEL = b"tallybound/join/v1"
PAIRING_KEY_LABEL = b"tallybound/pairing-key/v1"
PAIRING_MAC_LABEL = b"tallybound/pairing/v1"
REPLACE_KEYS_LABEL = b"tallybound/replace-keys/v1"
SNAPSHOT_LABEL = b"tallybound/snapshot/v1"
SIGNIN_DEVICE_LABEL = b"tallybound/signin-device/v1"
KEY_COMMITMENT_LABEL = b"tallybound/key-commitment/v1"


class WireError(ValueError):
    """An error for bytes that do not follow the wire format."""


# --- base64url without padding (the form of bytes in JSON) -------------------


def b64e(data: bytes) -> str:
    """Encode bytes as base64url text without padding.

    :param data: The bytes.
    :returns: The text.
    """
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def b64d(text: str) -> bytes:
    """Decode base64url text, with or without padding.

    :param text: The text.
    :returns: The bytes.
    :raises WireError: If the value is not text, or is not correct base64url.
    """
    if not isinstance(text, str):
        raise WireError("the value must be base64url text")
    try:
        return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except (ValueError, TypeError) as e:
        raise WireError("the base64url text is not correct") from e


# --- canonical CBOR (RFC 8949 §4.2.1, core deterministic encoding) ----------
# These types are permitted: maps with text keys, text, byte strings, integers
# from -(2^53 - 1) to 2^53 - 1, booleans and arrays. These integers are also
# accurate in JavaScript. Floats, tags, null and indefinite lengths are not
# permitted.


def _check_types(value, depth=0):
    """Make sure that a value contains only the types that are permitted in
    the wire format.

    :param value: The value.
    :param depth: The level of the value in the structure. The maximum is 8.
    :raises WireError: If a type is not permitted, an integer is out of range,
        a map key is not text, or the structure has too many levels.
    """
    if depth > 8:
        raise WireError("the value has too many levels")
    if isinstance(value, (bool, bytes, str)):
        return
    if isinstance(value, int):
        if not -(2**53 - 1) <= value <= 2**53 - 1:
            raise WireError("the integer is out of range")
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
    raise WireError(f"this type is not permitted: {type(value).__name__}")


def encode(value) -> bytes:
    """Encode a value as canonical CBOR.

    The type check raises ``WireError`` if the value has a type that is not
    permitted.

    :param value: The value.
    :returns: The CBOR bytes.
    """
    _check_types(value)
    return cbor2.dumps(value, canonical=True)


def decode(data: bytes) -> dict:
    """Decode canonical CBOR, and do not accept bytes that are not canonical
    byte for byte.

    :param data: The CBOR bytes.
    :returns: The map.
    :raises WireError: If the bytes are not CBOR or not a map, if they have a
        type that is not permitted, or if they are not canonical.
    """
    try:
        value = cbor2.loads(data)
    except Exception as e:  # cbor2 raises many types of errors
        raise WireError("the data is not CBOR") from e
    if not isinstance(value, dict):
        raise WireError("the data must be a map")
    _check_types(value)
    if cbor2.dumps(value, canonical=True) != data:
        raise WireError("the data is not canonical CBOR")
    return value


# --- hashes and MACs (BLAKE2b) -----------------------------------------------


def blake2b(data: bytes, key: bytes = b"", size: int = 32) -> bytes:
    """Calculate a BLAKE2b hash, or a MAC if there is a key.

    :param data: The bytes.
    :param key: The key for a MAC. Empty for a hash.
    :param size: The length of the result, in bytes.
    :returns: The hash or the MAC.
    """
    return nacl_hashlib.blake2b(data, digest_size=size, key=key).digest()


# --- key derivation, as libsodium does it -----------------------------------
# The client does these steps with libsodium.js. They are also here because
# the server must generate and examine the test vectors.


def kdf_derive(
    master_key: bytes, subkey_id: int, context: bytes, size: int = 32
) -> bytes:
    """Make a subkey as libsodium ``crypto_kdf_derive_from_key`` does.

    This is BLAKE2b with the master key as the key, the subkey ID in the salt,
    and the context as the personalization.

    :param master_key: The master key, 32 bytes.
    :param subkey_id: The ID of the subkey.
    :param context: The context, 8 bytes.
    :param size: The length of the subkey, in bytes.
    :returns: The subkey.
    :raises WireError: If the master key is not 32 bytes, or the context is
        not 8 bytes.
    """
    if len(master_key) != 32 or len(context) != 8:
        raise WireError("kdf must have a 32-byte key and an 8-byte context")
    salt = subkey_id.to_bytes(8, "little") + bytes(8)
    person = context + bytes(8)
    return nacl_hashlib.blake2b(
        b"", digest_size=size, key=master_key, salt=salt, person=person
    ).digest()


def stretch_password(password: str, salt: bytes, opslimit: int, memlimit: int) -> bytes:
    """Stretch a password with ``crypto_pwhash``: Argon2id 1.3, 32 bytes.

    :param password: The password.
    :param salt: The salt.
    :param opslimit: The number of operations for Argon2id.
    :param memlimit: The memory for Argon2id, in bytes.
    :returns: The stretched password, 32 bytes.
    """
    return argon2id.kdf(
        32, password.encode("utf-8"), salt, opslimit=opslimit, memlimit=memlimit
    )


def split_password(stretched: bytes) -> tuple[bytes, bytes]:
    """Divide a stretched password into ``auth_key`` and ``password_key``.

    The device sends ``auth_key`` to sign in. ``password_key`` does not go out
    of the device.

    :param stretched: The stretched password.
    :returns: ``(auth_key, password_key)``.
    """
    return kdf_derive(stretched, 1, b"ib_auth_"), kdf_derive(stretched, 1, b"ib_unlck")


CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def recovery_code_bytes(code: str) -> bytes:
    """Change a recovery code of 32 Crockford base32 characters into 20 bytes.

    The function ignores case, spaces and hyphens. It reads I and L as 1, and
    O as 0.

    :param code: The recovery code.
    :returns: The 20 bytes.
    :raises WireError: If the code does not have 32 correct characters.
    """
    cleaned = (
        code.upper()
        .replace("-", "")
        .replace(" ", "")
        .translate(str.maketrans("ILO", "110"))
    )
    if len(cleaned) != 32 or any(c not in CROCKFORD for c in cleaned):
        raise WireError("a recovery code has 32 characters")
    n = 0
    for c in cleaned:
        n = (n << 5) | CROCKFORD.index(c)
    return n.to_bytes(20, "big")


def crockford_text(raw: bytes) -> str:
    """Write bytes as Crockford base32 text, in groups of 4 characters with
    hyphens between them.

    :param raw: The bytes.
    :returns: The text.
    """
    n, size = int.from_bytes(raw, "big"), len(raw) * 8 // 5
    chars = "".join(CROCKFORD[(n >> (5 * i)) & 31] for i in reversed(range(size)))
    return "-".join(chars[i : i + 4] for i in range(0, size, 4))


def recovery_code_text(raw: bytes) -> str:
    """Write a recovery code as text.

    :param raw: The recovery code, 20 bytes.
    :returns: The text: 32 characters in groups of 4.
    :raises WireError: If the code is not 20 bytes.
    """
    if len(raw) != 20:
        raise WireError("a recovery code holds 20 bytes")
    return crockford_text(raw)


def recovery_key(code: str) -> bytes:
    """Get the recovery key from a recovery code.

    :param code: The recovery code, as text.
    :returns: The key, 32 bytes.
    """
    master = blake2b(b"tallybound/recovery/v1" + recovery_code_bytes(code))
    return kdf_derive(master, 1, b"ib_recov")


def control_hash(body: bytes) -> bytes:
    """Calculate the hash of the body of a control entry.

    :param body: The body, as CBOR bytes.
    :returns: The hash. The next entry contains it as ``prev``.
    """
    return blake2b(CONTROL_HASH_LABEL + body)


def invite_seed(invite_secret: bytes) -> bytes:
    """Get the Ed25519 seed of an invite from its secret.

    Only the link of the invite contains the secret. The log contains only the
    public key.

    :param invite_secret: The secret from the link.
    :returns: The seed.
    """
    return blake2b(INVITE_KEY_LABEL + invite_secret)


def join_signing_input(
    workspace_id: bytes,
    invite_id: bytes,
    member: bytes,
    identity_pk: bytes,
    exchange_pk: bytes,
) -> bytes:
    """Make the bytes that a join request signs with the key of the invite.

    :param workspace_id: The ID of the workspace.
    :param invite_id: The ID of the invite.
    :param member: The user ID of the person who joins.
    :param identity_pk: The identity public key of the person who joins.
    :param exchange_pk: The exchange public key of the person who joins.
    :returns: The bytes to sign.
    """
    return JOIN_LABEL + workspace_id + invite_id + member + identity_pk + exchange_pk


def pairing_mac(pairing_secret: bytes, payload: bytes) -> bytes:
    """Calculate the MAC of a pairing payload.

    :param pairing_secret: The secret that the two devices know.
    :param payload: The exchange key of the new device, or the sealed UMK in
        the other direction.
    :returns: The MAC.
    """
    key = blake2b(PAIRING_KEY_LABEL + pairing_secret)
    return blake2b(PAIRING_MAC_LABEL + payload, key=key)


# --- signatures (Ed25519) ----------------------------------------------------


def change_signing_input(envelope: bytes, nonce: bytes, ciphertext: bytes) -> bytes:
    """Make the bytes that a device signs for a change.

    :param envelope: The envelope, as CBOR bytes.
    :param nonce: The nonce.
    :param ciphertext: The encrypted payload.
    :returns: The bytes to sign.
    """
    return CHANGE_LABEL + envelope + nonce + ciphertext


def control_signing_input(body: bytes) -> bytes:
    """Make the bytes that a member signs for a control entry.

    :param body: The body of the entry, as CBOR bytes.
    :returns: The bytes to sign.
    """
    return CONTROL_LABEL + body


def replace_keys_proof_input(
    workspace_id: bytes, old_identity_pk: bytes, identity_pk: bytes, exchange_pk: bytes
) -> bytes:
    """Make the bytes that the new identity key signs, to show that a member
    replaced its keys.

    :param workspace_id: The ID of the workspace.
    :param old_identity_pk: The previous identity public key.
    :param identity_pk: The new identity public key.
    :param exchange_pk: The new exchange public key.
    :returns: The bytes to sign.
    """
    return (
        REPLACE_KEYS_LABEL + workspace_id + old_identity_pk + identity_pk + exchange_pk
    )


def key_commitment(workspace_id: bytes, epoch: int, key: bytes) -> bytes:
    """Calculate the commitment to a workspace key.

    The ``create`` and ``rotate`` entries contain it in their signed body.
    Thus a device can tell a correct workspace key from an incorrect key that a
    different person put there.

    :param workspace_id: The ID of the workspace.
    :param epoch: The epoch of the key.
    :param key: The workspace key.
    :returns: The commitment.
    """
    return blake2b(KEY_COMMITMENT_LABEL + workspace_id + epoch.to_bytes(4, "big") + key)


def snapshot_signing_input(
    workspace_id: bytes, seq: int, epoch: int, blob_hash: bytes
) -> bytes:
    """Make the bytes that a device signs when it sends a snapshot to the
    server.

    :param workspace_id: The ID of the workspace.
    :param seq: The seq of the log that the snapshot includes.
    :param epoch: The epoch of the key that encrypts the snapshot.
    :param blob_hash: The BLAKE2b-256 hash of the encrypted snapshot file.
    :returns: The bytes to sign.
    """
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
    """Make the bytes that a device signs at sign-in, to show that it holds its
    key (review A.13).

    :param challenge: The one-time challenge from the salt request.
    :param device_id: The ID of the device.
    :param username: The username.
    :returns: The bytes to sign.
    """
    return SIGNIN_DEVICE_LABEL + challenge + device_id + username.encode()


def verify(public_key: bytes, message: bytes, signature: bytes) -> bool:
    """Examine an Ed25519 signature.

    :param public_key: The public key.
    :param message: The signed bytes.
    :param signature: The signature.
    :returns: ``True`` if the signature is correct for the message and the key.
    """
    try:
        signing.VerifyKey(public_key).verify(message, signature)
        return True
    except nacl_exceptions.BadSignatureError, nacl_exceptions.ValueError, TypeError:
        return False
