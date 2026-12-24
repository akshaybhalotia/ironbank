import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase

from ironbank import serve


class LitestreamConfigTests(SimpleTestCase):
    """One replica: the off-site bucket if it's set, otherwise the backup
    folder (build.md)."""

    def config(self, env, backup_writable=True):
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.dict("os.environ", env, clear=True),
        ):
            backup = Path(tmp) / "backup"
            backup.mkdir()
            # (tests run as root, which ignores file permissions, so
            # writability is patched)
            with (
                mock.patch.object(serve, "BACKUP_DIR", backup),
                mock.patch.object(serve, "_writable", return_value=backup_writable),
            ):
                path = serve.litestream_config(
                    Path("/data/ironbank.sqlite3"), Path(tmp)
                )
                return path.read_text() if path else None

    def test_backup_folder_by_default(self):
        self.assertIn("type: file", self.config({}))

    def test_off_site_replaces_the_folder(self):
        text = self.config({"LITESTREAM_REPLICA_URL": "s3://bucket/ironbank"})
        self.assertIn("url: ${LITESTREAM_REPLICA_URL}", text)
        self.assertNotIn("type: file", text)
        self.assertEqual(text.count("- "), 2, "exactly one database and one replica")

    def test_nothing_if_neither(self):
        self.assertIsNone(self.config({}, backup_writable=False))
