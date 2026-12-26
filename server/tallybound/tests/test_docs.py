"""Test how the server sends the user guide at /docs/."""

import tempfile
from pathlib import Path
from urllib.parse import urljoin

from django.conf import settings
from django.test import Client, TestCase, override_settings


class DocsTests(TestCase):
    """Test the pages of the guide, its sandbox and its "not found" page."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "start" / "install").mkdir(parents=True)
        (self.dir / "index.html").write_text("the guide")
        (self.dir / "404.html").write_text("not in the guide")
        (self.dir / "start" / "install" / "index.html").write_text("install")
        self.app = Path(tempfile.mkdtemp())
        (self.app / "index.html").write_text("<ib-app></ib-app>")

    def settings_and_client(self, docs: Path):
        """Use a folder for the guide, and make a client for it.

        The server finds the files when it starts. Thus each test makes a new
        client in the settings of the test.

        :param docs: The folder of the built guide.
        :returns: The settings (to use with ``with``) and the client.
        """
        return override_settings(DOCS_DIR=docs, CLIENT_DIR=self.app), Client()

    def assert_sandboxed(self, r):
        """Check that a response has the headers of the guide.

        :param r: The response.
        """
        self.assertTrue(
            r["Content-Security-Policy"].startswith("sandbox allow-scripts;")
        )
        self.assertNotIn("allow-same-origin", r["Content-Security-Policy"])
        # WebKit does not match 'self' with this server in a sandbox.
        self.assertIn(
            f"connect-src 'self' {settings.TALLYBOUND_ORIGIN};",
            r["Content-Security-Policy"],
        )
        self.assertEqual(r["Access-Control-Allow-Origin"], "*")

    def test_the_pages_are_in_a_sandbox(self):
        docs, client = self.settings_and_client(self.dir)
        with docs:
            for path, body in (
                ("/docs/", b"the guide"),
                ("/docs/start/install/", b"install"),
            ):
                r = client.get(path)
                self.assertEqual(
                    (r.status_code, b"".join(r.streaming_content)), (200, body), path
                )
                self.assert_sandboxed(r)
            app = client.get("/settings")
            self.assertNotIn(
                "sandbox", app["Content-Security-Policy"], "the app has no sandbox"
            )

    def test_a_path_without_the_slash_goes_to_the_page(self):
        docs, client = self.settings_and_client(self.dir)
        with docs:
            for path in ("/docs", "/docs/start/install"):
                r = client.get(path)
                self.assertEqual(r.status_code, 302, path)
                self.assertEqual(urljoin(path, r["Location"]), path + "/", path)

    def test_a_missing_page_gets_the_not_found_page_of_the_guide(self):
        docs, client = self.settings_and_client(self.dir)
        with docs:
            for path in ("/docs/nothing/", "/docs/start/nothing"):
                r = client.get(path)
                self.assertEqual(
                    (r.status_code, r.content), (404, b"not in the guide"), path
                )
                self.assert_sandboxed(r)

    def test_without_a_built_guide_docs_is_not_found(self):
        missing = self.dir / "missing"
        docs, client = self.settings_and_client(missing)
        with docs:
            for path in ("/docs/", "/docs/start/install/"):
                r = client.get(path)
                self.assertEqual(r.status_code, 404, path)
                self.assertNotIn(b"ib-app", r.content, "not the page of the app")
