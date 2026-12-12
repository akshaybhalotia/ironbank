import tempfile
from pathlib import Path

from django.test import TestCase, override_settings


class AppPathTests(TestCase):
    """The app's own paths get the app's page; API, asset and file paths don't."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "index.html").write_text("<ib-app></ib-app>")

    def test_app_paths_get_the_page(self):
        with override_settings(CLIENT_DIR=self.dir):
            for path in ("/join/11111111-1111-1111-1111-111111111111/55555555-5555-5555-5555-555555555555", "/pair", "/settings"):
                r = self.client.get(path)
                self.assertEqual((r.status_code, r.content), (200, b"<ib-app></ib-app>"), path)
                self.assertEqual(r["Cache-Control"], "no-cache")
                self.assertIn("'wasm-unsafe-eval'", r["Content-Security-Policy"], "the app's page keeps the app's CSP")
            for path in ("/api/v1/nothing", "/assets/missing.js", "/favicon.ico"):
                self.assertEqual(self.client.get(path).status_code, 404, path)

    def test_the_landing_page_can_be_switched_off(self):
        self.assertTrue(self.client.get("/api/v1/setup").json()["landing"])
        with override_settings(LANDING_PAGE=False):
            self.assertFalse(self.client.get("/api/v1/setup").json()["landing"])
