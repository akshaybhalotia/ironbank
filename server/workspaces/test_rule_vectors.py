"""Test the server with the rule vectors of the server and the client.

The results of the server must agree with ``spec/vectors/rules-v1.json``.
The results of the client will also agree with this file.
"""

import json
import uuid
from pathlib import Path

import cbor2
from django.test import TestCase, override_settings

from . import log as wslog
from . import projection
from .models import LogEntry, Workspace

RULES = json.loads(
    (
        Path(__file__).resolve().parents[2] / "spec" / "vectors" / "rules-v1.json"
    ).read_text()
)
BYTE_FIELDS = ("body", "envelope", "nonce", "ciphertext", "signature")


def decoded(entry):
    """Decode the hex fields of one entry of the vectors.

    :param entry: The entry, as the vectors hold it.
    :returns: The entry, with bytes for the fields in ``BYTE_FIELDS``.
    """
    return {k: (bytes.fromhex(v) if k in BYTE_FIELDS else v) for k, v in entry.items()}


# The vectors use the rules of the server and the client, with the console on.
# An install without the console also does not accept snippets.
@override_settings(SQL_CONSOLE=True)
class RuleVectorTests(TestCase):
    """Test the rules of the server against the rule vectors."""

    def test_derived_scopes_match(self):
        self.assertEqual(
            {t: list(x) for t, x in projection.DERIVED.items()}, RULES["derived_scopes"]
        )

    def test_role_presets_match(self):
        self.assertEqual(
            {r: sorted(s) for r, s in projection.ROLE_PRESETS.items()},
            RULES["role_presets"],
        )

    def test_pure_rules_match(self):
        for scenario in RULES["scenarios"]:
            got = projection.evaluate([decoded(e) for e in scenario["entries"]])
            for i, (entry, code) in enumerate(
                zip(scenario["entries"], got, strict=True)
            ):
                with self.subTest(
                    scenario=scenario["name"], entry=i + 1, note=entry["note"]
                ):
                    self.assertEqual(code, entry["expect"])

    def test_server_append_path_matches(self):
        """Test the vectors with the append function of the server.

        In the vectors, a refused entry keeps its position in the Log. This is
        as if a bad server kept it. Thus, when the server does not accept an
        entry, the test keeps it without a check and continues. The test keeps
        a refused control entry as a change row. This is because the server
        stops at a control entry in the database that is not correct.
        """
        from accounts.models import User

        for scenario in RULES["scenarios"]:
            entries = [decoded(e) for e in scenario["entries"]]
            # Make an account for each person in the entries. Then each
            # membership has a user.
            for e in entries:
                # Use the decoder of the library without checks, because the
                # vectors have some entries that are not correct for the test.
                fields = cbor2.loads(e.get("body") or e["envelope"])
                for who in (
                    fields.get("signer"),
                    fields.get("member"),
                    fields.get("author"),
                ):
                    if who:
                        User.objects.get_or_create(
                            id=uuid.UUID(bytes=who),
                            defaults={
                                "username": f"u{uuid.UUID(bytes=who).hex[-20:]}",
                                "kdf_salt": b"",
                                "kdf_opslimit": 3,
                                "kdf_memlimit": 1,
                                "identity_pk": b"",
                                "exchange_pk": b"",
                                "notify_pk": b"",
                                "private_bundle": b"",
                                "umk_by_recovery": b"",
                            },
                        )
            creates = [
                cbor2.loads(e["body"]) for e in entries if e["kind"] == "control"
            ]
            creates = [c for c in creates if c.get("type") == "create"]
            ws_id, kind = (
                uuid.UUID(bytes=creates[0]["workspace_id"]),
                creates[0]["kind"],
            )
            for i, e in enumerate(entries):
                with self.subTest(
                    scenario=scenario["name"],
                    entry=i + 1,
                    note=scenario["entries"][i]["note"],
                ):
                    body = e.get("body") or e["envelope"]
                    incoming = wslog.Incoming(
                        e["kind"],
                        body,
                        e["signature"],
                        e.get("nonce"),
                        e.get("ciphertext"),
                        queued=e.get("queued", False),
                    )
                    exists = Workspace.objects.filter(id=ws_id).exists()
                    try:
                        wslog.append(
                            ws_id,
                            [incoming],
                            create=None if exists else kind,
                            reauthed=True,
                        )
                        verdict = "accept"
                    except wslog.Rejected as err:
                        verdict = err.code
                        ws, _ = Workspace.objects.get_or_create(
                            id=ws_id, defaults={"kind": kind}
                        )
                        ws.last_seq += 1
                        ws.save()
                        LogEntry.objects.create(
                            workspace=ws,
                            seq=ws.last_seq,
                            kind=LogEntry.CHANGE,
                            body=body,
                            nonce=e.get("nonce"),
                            ciphertext=e.get("ciphertext"),
                            signature=e["signature"],
                        )
                    self.assertEqual(verdict, scenario["entries"][i]["expect"])

    def test_a_stored_invalid_control_entry_stops_the_server(self):
        # If the server ignores the entry, the subsequent entries get the error
        # ``prev_mismatch``. Also, the removed members become active again.
        with self.assertRaises(projection.Damaged):
            projection.replay([(1, b"not cbor", b"\0" * 64)])
