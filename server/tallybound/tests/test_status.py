"""Test the status of the server, its version history and its hashes."""

import json
import tempfile
from pathlib import Path
from unittest import mock

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone

from accounts.models import Device, ServerVersion
from tallybound import about, serve, settings, treehash
from tallybound.testing import Member, post

RELEASE = {
    "version": "v1.4.0",
    "commit": "9105d66" + "0" * 33,
    "built": "2026-12-24T10:00:00+00:00",
    "image": "ghcr.io/owner/tallybound",
    "repo": "owner/tallybound",
}


class StatusTests(TestCase):
    """Test the report of the code that the server runs.

    Only a device that is signed in gets the report (build.md, "Verifiable
    builds").
    """

    def setUp(self):
        cache.clear()
        about.build.cache_clear()
        about.client_sha256.cache_clear()
        self.addCleanup(about.build.cache_clear)
        self.addCleanup(about.client_sha256.cache_clear)
        self.member = Member("first-user")
        self.laptop = self.client_class()
        post(self.laptop, "signup", self.member.signup_payload())

    def build_file(self, data):
        """Write a temporary ``build.json`` and make the server read it.

        :param data: The data of the build, as the release writes it.
        """
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "build.json"
        path.write_text(json.dumps(data))
        patch = mock.patch.object(about, "BUILD_FILE", path)
        patch.start()
        self.addCleanup(patch.stop)

    def test_signed_out_its_refused_and_health_says_only_ok(self):
        self.assertEqual(self.client.get("/api/v1/status").status_code, 401)
        self.assertEqual(self.client.get("/api/v1/health").json(), {"ok": True})

    def test_a_signed_out_device_is_refused(self):
        Device.objects.filter(id=self.member.device_id).update(
            revoked_at=timezone.now()
        )
        # The server signs out the device when the device sends a request.
        self.assertEqual(self.laptop.get("/api/v1/status").status_code, 401)

    def test_a_release_says_what_it_is_and_where_to_check_its_image(self):
        self.build_file(RELEASE)
        with mock.patch.dict(
            "os.environ", {about.STARTED: "2026-01-05T11:00:00+00:00"}
        ):
            about.record_version()
            s = self.laptop.get("/api/v1/status").json()
        self.assertEqual(
            (s["version"], s["commit"], s["built"]),
            (RELEASE["version"], RELEASE["commit"], RELEASE["built"]),
        )
        self.assertEqual(
            s["image"],
            {
                # The release tags images without the "v" of the version.
                "name": "ghcr.io/owner/tallybound:1.4.0",
                "find_digest": (
                    "docker buildx imagetools inspect ghcr.io/owner/tallybound:1.4.0"
                ),
                "verify": (
                    "gh attestation verify oci://ghcr.io/owner/tallybound:1.4.0 "
                    "--repo owner/tallybound"
                ),
            },
        )
        self.assertEqual(s["started"], "2026-01-05T11:00:00+00:00")
        self.assertGreater(s["uptime_s"], 0)
        self.assertEqual(
            s["deployments"],
            [
                {
                    "version": "v1.4.0",
                    "commit": RELEASE["commit"],
                    "first_started": "2026-01-05T11:00:00+00:00",
                }
            ],
        )
        self.assertEqual(s["migrations"]["accounts"], "0002_serverversion")
        self.assertEqual(set(s["migrations"]), {"accounts", "workspaces", "push"})

    def test_a_local_build_says_dev_and_offers_no_image(self):
        self.build_file({})
        s = self.laptop.get("/api/v1/status").json()
        self.assertEqual((s["version"], s["commit"], s["image"]), ("dev", None, None))

    def test_each_version_is_recorded_once_when_it_first_starts(self):
        for version, started in (
            ("v1.3.0", "2026-12-01T09:00:00+00:00"),
            ("v1.4.0", "2026-12-20T09:00:00+00:00"),
            ("v1.4.0", "2026-12-24T09:00:00+00:00"),
        ):
            self.build_file(RELEASE | {"version": version})
            about.build.cache_clear()
            with mock.patch.dict("os.environ", {about.STARTED: started}):
                about.record_version()
        rows = self.laptop.get("/api/v1/status").json()["deployments"]
        self.assertEqual(
            [(r["version"], r["first_started"][:10]) for r in rows],
            [("v1.4.0", "2026-12-20"), ("v1.3.0", "2026-12-01")],
        )
        self.assertEqual(
            ServerVersion.objects.count(),
            2,
            "a restart on the same version isn't a deployment",
        )

    def test_the_server_records_its_version_and_start_as_it_starts(self):
        self.build_file(RELEASE)
        with (
            mock.patch.dict("os.environ", {}),
            mock.patch.object(serve, "_setup"),
            mock.patch("django.core.management.call_command"),
            mock.patch.object(serve, "litestream_config", return_value=None),
            mock.patch.object(serve, "app"),
        ):
            serve.serve()
            started = about.started()
        self.assertLess((timezone.now() - started).total_seconds(), 60)
        self.assertEqual(
            list(ServerVersion.objects.values_list("version", "first_started")),
            [("v1.4.0", started)],
        )

    def test_the_service_workers_hash_and_the_list_the_page_may_reach(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertIsNone(treehash.sw_sha256(root))
            (root / "sw.js").write_text("one")
            self.assertEqual(
                treehash.sw_sha256(root),
                "7692c3ad3540bb803c020b3aee66cd8887123234ea0c6e7143c0add73ff431ed",
            )
            with override_settings(CLIENT_DIR=root):
                about.sw_sha256.cache_clear()
                self.addCleanup(about.sw_sha256.cache_clear)
                self.assertEqual(
                    self.laptop.get("/api/v1/status").json()["sw_sha256"],
                    treehash.sw_sha256(root),
                )
            listed = root / "release-list.txt"
            self.assertIsNone(
                settings.release_list_origin(listed), "no file: nothing more allowed"
            )
            for text, origin in (
                (
                    "https://owner.github.io/tallybound/releases.json\n",
                    "https://owner.github.io",
                ),
                ("", None),
                ("http://plain.example/releases.json", None),
                ("not a url", None),
            ):
                listed.write_text(text)
                self.assertEqual(settings.release_list_origin(listed), origin)

    def test_the_app_files_hash_changes_with_any_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "assets").mkdir()
            (root / "index.html").write_text("<!doctype html>")
            (root / "assets" / "main.js").write_text("one")
            with override_settings(CLIENT_DIR=root):
                first = about.client_sha256()
                about.client_sha256.cache_clear()
                (root / "assets" / "main.js").write_text("two")
                second = about.client_sha256()
            self.assertRegex(first or "", r"^[0-9a-f]{64}$")
            self.assertNotEqual(first, second)
