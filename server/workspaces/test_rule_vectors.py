"""The shared rule vectors: the server's verdicts must match
spec/vectors/rules-v1.json, as the client's will."""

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
    return {k: (bytes.fromhex(v) if k in BYTE_FIELDS else v) for k, v in entry.items()}


# the shared rules; an install without the console also refuses snippets
@override_settings(SQL_CONSOLE=True)
class RuleVectorTests(TestCase):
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
        """Feed each entry to the real append. In the vectors a refused entry
        still holds its place in the log (as if a misbehaving server had stored
        it), so when the server refuses one, the test stores it raw and carries
        on. A refused control entry is stored as a change row: the server stops
        at an invalid stored control entry."""
        from accounts.models import User

        for scenario in RULES["scenarios"]:
            entries = [decoded(e) for e in scenario["entries"]]
            # accounts for everyone who appears, so memberships have users to
            # point at
            for e in entries:
                # plain decode: some entries are malformed on purpose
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
        # Skipping it would leave later entries failing prev_mismatch and
        # removed members active again.
        with self.assertRaises(projection.Damaged):
            projection.replay([(1, b"not cbor", b"\0" * 64)])
