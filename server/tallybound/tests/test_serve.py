"""Test the Litestream config that the server makes when it starts."""

import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase

from tallybound import serve


class LitestreamConfigTests(SimpleTestCase):
    """Test that the config has one replica (build.md).

    The replica is the off-site bucket if it is set. If not, the replica is
    the backup folder.
    """

    def config(self, env, backup_writable=True):
        """Make the Litestream config in a temporary folder and read it.

        :param env: The environment variables for the server.
        :param backup_writable: ``True`` if the server can write to the backup
            folder.
        :returns: The text of the config, or None if there is no replica.
        """
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.dict("os.environ", env, clear=True),
        ):
            backup = Path(tmp) / "backup"
            backup.mkdir()
            # The tests run as root, and root ignores the permissions of files.
            # Thus the test patches the function that finds if the folder is
            # writable.
            with (
                mock.patch.object(serve, "BACKUP_DIR", backup),
                mock.patch.object(serve, "_writable", return_value=backup_writable),
            ):
                path = serve.litestream_config(
                    Path("/data/tallybound.sqlite3"), Path(tmp)
                )
                return path.read_text() if path else None

    def test_backup_folder_by_default(self):
        self.assertIn("type: file", self.config({}))

    def test_off_site_replaces_the_folder(self):
        text = self.config({"LITESTREAM_REPLICA_URL": "s3://bucket/tallybound"})
        self.assertIn("url: ${LITESTREAM_REPLICA_URL}", text)
        self.assertNotIn("type: file", text)
        self.assertEqual(text.count("- "), 2, "exactly one database and one replica")

    def test_nothing_if_neither(self):
        self.assertIsNone(self.config({}, backup_writable=False))
