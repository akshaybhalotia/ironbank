"""Test the server with the wire vectors of the server and the client.

The server must make each byte the same as the vectors. The client runs the
same file in 1c.
"""

import hashlib
import json
from pathlib import Path

from argon2.low_level import Type, hash_secret_raw
from django.test import SimpleTestCase
from nacl import bindings, public, signing
from nacl.exceptions import CryptoError

from tallybound import wire

VECTORS = json.loads(
    (
        Path(__file__).resolve().parents[3] / "spec" / "vectors" / "wire-v1.json"
    ).read_text()
)


def fields(section, name):
    """Read the fields of one item from the vectors, with the bytes decoded.

    :param section: The part of the vectors, for example ``"change"``.
    :param name: The name of the item, for example ``"envelope"``.
    :returns: The fields. The fields that hold bytes are bytes, not hex.
    """
    raw, byte_keys = (
        VECTORS[section][f"{name}_fields"],
        set(VECTORS[section][f"{name}_bytes_fields"]),
    )
    return {k: (bytes.fromhex(v) if k in byte_keys else v) for k, v in raw.items()}


class PasswordTests(SimpleTestCase):
    """Test how the server stretches and divides the password."""

    v = VECTORS["password"]

    def test_stretch_matches_vector(self):
        got = wire.stretch_password(
            self.v["password"],
            bytes.fromhex(self.v["salt"]),
            self.v["opslimit"],
            self.v["memlimit"],
        )
        self.assertEqual(got.hex(), self.v["stretched"])

    def test_stretch_matches_an_independent_argon2id(self):
        # argon2-cffi is a different library. The Argon2id of libsodium
        # uses one lane.
        got = hash_secret_raw(
            self.v["password"].encode(),
            bytes.fromhex(self.v["salt"]),
            time_cost=self.v["opslimit"],
            memory_cost=self.v["memlimit"] // 1024,
            parallelism=1,
            hash_len=32,
            type=Type.ID,
            version=19,
        )
        self.assertEqual(got.hex(), self.v["stretched"])

    def test_split_matches_vector(self):
        auth_key, password_key = wire.split_password(bytes.fromhex(self.v["stretched"]))
        self.assertEqual(auth_key.hex(), self.v["auth_key"])
        self.assertEqual(password_key.hex(), self.v["password_key"])
        self.assertNotEqual(auth_key, password_key)

    def test_kdf_matches_python_blake2b(self):
        # Calculate ``crypto_kdf_derive_from_key`` of libsodium again with the
        # standard library.
        master = bytes.fromhex(self.v["stretched"])
        expected = hashlib.blake2b(
            b"",
            digest_size=32,
            key=master,
            salt=(1).to_bytes(8, "little") + bytes(8),
            person=b"ib_auth_" + bytes(8),
        ).digest()
        self.assertEqual(wire.kdf_derive(master, 1, b"ib_auth_"), expected)

    def test_kdf_context_must_be_8_bytes(self):
        with self.assertRaises(wire.WireError):
            wire.kdf_derive(bytes(32), 1, b"ib-auth")


class RecoveryTests(SimpleTestCase):
    """Test the recovery code and the key that it gives."""

    v = VECTORS["recovery"]

    def test_round_trip_and_key(self):
        self.assertEqual(
            wire.recovery_code_text(bytes.fromhex(self.v["bytes"])), self.v["code"]
        )
        self.assertEqual(
            wire.recovery_code_bytes(self.v["code"]).hex(), self.v["bytes"]
        )
        self.assertEqual(
            wire.recovery_key(self.v["code"]).hex(), self.v["recovery_key"]
        )

    def test_forgiving_input(self):
        self.assertEqual(
            wire.recovery_key(self.v["code_lowercase_no_hyphens"]).hex(),
            self.v["recovery_key"],
        )
        confusable = self.v["code"].replace("1", "l").replace("0", "O")
        self.assertEqual(wire.recovery_key(confusable).hex(), self.v["recovery_key"])

    def test_wrong_length(self):
        with self.assertRaises(wire.WireError):
            wire.recovery_code_bytes(self.v["code"][:-1])


class ChangeTests(SimpleTestCase):
    """Test the envelope, the ciphertext and the signature of a change."""

    v = VECTORS["change"]

    def test_envelope_is_canonical_cbor(self):
        envelope = wire.encode(fields("change", "envelope"))
        self.assertEqual(envelope.hex(), self.v["envelope"])
        self.assertEqual(wire.decode(envelope), fields("change", "envelope"))

    def test_ciphertext_binds_the_envelope(self):
        envelope, nonce, key = (
            bytes.fromhex(self.v[k]) for k in ("envelope", "nonce", "workspace_key")
        )
        ciphertext = bindings.crypto_aead_xchacha20poly1305_ietf_encrypt(
            bytes.fromhex(self.v["payload"]), envelope, nonce, key
        )
        self.assertEqual(ciphertext.hex(), self.v["ciphertext"])
        tampered = envelope[:-1] + bytes([envelope[-1] ^ 1])
        with self.assertRaises(CryptoError):
            bindings.crypto_aead_xchacha20poly1305_ietf_decrypt(
                ciphertext, tampered, nonce, key
            )

    def test_signature(self):
        signing_input = wire.change_signing_input(
            *(bytes.fromhex(self.v[k]) for k in ("envelope", "nonce", "ciphertext"))
        )
        self.assertEqual(signing_input.hex(), self.v["signing_input"])
        key = signing.SigningKey(bytes.fromhex(self.v["device_signing_seed"]))
        self.assertEqual(key.sign(signing_input).signature.hex(), self.v["signature"])
        public_key = bytes.fromhex(self.v["device_signing_public"])
        self.assertTrue(
            wire.verify(public_key, signing_input, bytes.fromhex(self.v["signature"]))
        )
        self.assertFalse(
            wire.verify(
                public_key, signing_input + b"x", bytes.fromhex(self.v["signature"])
            )
        )


class ControlTests(SimpleTestCase):
    """Test the body, the hash and the signature of a control message."""

    v = VECTORS["control"]

    def test_body_hash_and_signature(self):
        body = wire.encode(fields("control", "body"))
        self.assertEqual(body.hex(), self.v["body"])
        self.assertEqual(wire.control_hash(body).hex(), self.v["hash"])
        key = signing.SigningKey(bytes.fromhex(self.v["identity_signing_seed"]))
        self.assertEqual(
            key.sign(wire.control_signing_input(body)).signature.hex(),
            self.v["signature"],
        )


class KeyCommitmentTests(SimpleTestCase):
    """Test the commitment to a workspace key."""

    def test_commitment(self):
        v = VECTORS["key_commitment"]
        got = wire.key_commitment(
            bytes.fromhex(v["workspace_id"]), v["epoch"], bytes.fromhex(v["key"])
        )
        self.assertEqual(got.hex(), v["commitment"])
        self.assertNotEqual(
            got,
            wire.key_commitment(
                bytes.fromhex(v["workspace_id"]), 1, bytes.fromhex(v["key"])
            ),
        )


class MacTests(SimpleTestCase):
    """Test the join proof and the MAC of a pairing."""

    def test_join_proof(self):
        v = VECTORS["join_proof"]
        invite_key = signing.SigningKey(
            wire.invite_seed(bytes.fromhex(v["invite_secret"]))
        )
        self.assertEqual(bytes(invite_key.verify_key).hex(), v["invite_pk"])
        signed = wire.join_signing_input(
            *(
                bytes.fromhex(v[k])
                for k in (
                    "workspace_id",
                    "invite_id",
                    "member",
                    "identity_pk",
                    "exchange_pk",
                )
            )
        )
        self.assertEqual(signed.hex(), v["signing_input"])
        self.assertEqual(invite_key.sign(signed).signature.hex(), v["proof"])

    def test_pairing_mac(self):
        v = VECTORS["pairing_mac"]
        self.assertEqual(
            wire.pairing_mac(
                bytes.fromhex(v["pairing_secret"]), bytes.fromhex(v["payload"])
            ).hex(),
            v["mac"],
        )


class SealedBoxTests(SimpleTestCase):
    """Test that the server can open the sealed box of the vectors."""

    def test_opens(self):
        v = VECTORS["sealed_box"]
        box = public.SealedBox(public.PrivateKey(bytes.fromhex(v["recipient_secret"])))
        self.assertEqual(box.decrypt(bytes.fromhex(v["sealed"])).hex(), v["opens_to"])


class CanonicalTests(SimpleTestCase):
    """Test that the encoder and the decoder accept only canonical CBOR."""

    def test_refuses_non_canonical_bytes(self):
        import cbor2

        # The keys are not in the canonical order.
        loose = cbor2.dumps({"rules": 1, "v": 1})
        with self.assertRaises(wire.WireError):
            wire.decode(loose)

    def test_refuses_floats_and_null(self):
        for bad in ({"a": 1.5}, {"a": None}, {1: "x"}):
            with self.assertRaises(wire.WireError):
                wire.encode(bad)

    def test_bytes_round_trip_untouched(self):
        envelope = bytes.fromhex(VECTORS["change"]["envelope"])
        self.assertEqual(wire.encode(wire.decode(envelope)), envelope)
