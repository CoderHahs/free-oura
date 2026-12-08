import json
import os
import re
import sqlite3
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from datetime import date
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path

from oura_local import importer, server
from oura_local.archive import extract_zip
from oura_local.sample import write_sample


class ImporterTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.db = self.tmp / "t.db"

    def _count(self, sql):
        con = sqlite3.connect(self.db)
        try:
            return con.execute(sql).fetchone()[0]
        finally:
            con.close()

    def test_semicolon_and_comma_files_import_and_rerun_is_stable(self):
        write_sample(self.tmp / "raw" / "2026-12-01", days=40, end=date(2026, 11, 30), delimiter=";")
        importer.run(raw_dir=self.tmp / "raw", db=self.db)
        first = (self._count("SELECT COUNT(*) FROM daily"), self._count("SELECT COUNT(*) FROM raw_rows"))
        importer.run(raw_dir=self.tmp / "raw", db=self.db, force=True)
        second = (self._count("SELECT COUNT(*) FROM daily"), self._count("SELECT COUNT(*) FROM raw_rows"))
        self.assertEqual(first, (40, 160))
        self.assertEqual(first, second)

        write_sample(self.tmp / "raw2" / "x", days=5, end=date(2026, 12, 5), delimiter=",")
        importer.run(raw_dir=self.tmp / "raw2", db=self.db)
        self.assertEqual(self._count("SELECT COUNT(*) FROM daily"), 45)
        con = sqlite3.connect(self.db)
        row = con.execute("SELECT readiness_score, sleep_score, activity_score, steps, resting_hr, hrv, "
                          "deep_s, hypnogram FROM daily WHERE day='2026-12-05'").fetchone()
        con.close()
        self.assertTrue(all(v is not None for v in row), row)

    def test_upsert_keeps_existing_values_when_new_file_lacks_them(self):
        con = importer.connect(self.db)
        importer.upsert_daily(con, "2026-11-01", {"steps": 9000, "readiness_score": 80})
        importer.upsert_daily(con, "2026-11-01", {"readiness_score": 82})
        con.commit()
        self.assertEqual(con.execute("SELECT steps, readiness_score FROM daily").fetchone(), (9000, 82))
        con.close()

    def test_main_sleep_prefers_long_sleep_over_nap(self):
        rows = [{"type": "sleep", "total_sleep_duration": "9000"},
                {"type": "long_sleep", "total_sleep_duration": "8000"}]
        self.assertEqual(importer._main_sleep(rows)["type"], "long_sleep")

    def test_classify(self):
        self.assertEqual(importer.classify("dailyreadiness.csv"), "readiness")
        self.assertEqual(importer.classify("dailysleep.csv"), "daily_sleep")
        self.assertEqual(importer.classify("sleepmodel.csv"), "sleep_period")
        self.assertEqual(importer.classify("dailyactivity.csv"), "activity")
        self.assertEqual(importer.classify("heartrate.csv"), "heartrate")
        self.assertEqual(importer.classify("activitypredictionsegment.csv"), "other")
        self.assertEqual(importer.classify("sleepstorysession.csv"), "other")

    def test_subscription_files_are_skipped(self):
        sub = self.tmp / "raw" / "d" / "Subscriptions"
        sub.mkdir(parents=True)
        (sub / "payment-method.csv").write_text("id;card\n1;0000\n")
        importer.run(raw_dir=self.tmp / "raw", db=self.db)
        self.assertEqual(self._count("SELECT COUNT(*) FROM raw_rows"), 0)

    def test_zip_slip_is_refused(self):
        z = self.tmp / "bad.zip"
        with zipfile.ZipFile(z, "w") as zf:
            zf.writestr("../escape.txt", "x")
        with self.assertRaises(ValueError):
            extract_zip(z, self.tmp / "out")
        self.assertFalse((self.tmp / "escape.txt").exists())


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = Path(tempfile.mkdtemp())
        write_sample(tmp / "raw", days=10)
        cls.db = tmp / "s.db"
        importer.run(raw_dir=tmp / "raw", db=cls.db)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(cls.db, 0))
        cls.port = cls.httpd.server_address[1]
        cls.httpd.RequestHandlerClass = server.make_handler(cls.db, cls.port)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def _get(self, path, host=None):
        c = HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.request("GET", path, headers={"Host": host or f"127.0.0.1:{self.port}"})
        r = c.getresponse()
        return r.status, dict(r.getheaders()), r.read()

    def test_binds_loopback_only(self):
        self.assertEqual(server.HOST, "127.0.0.1")
        self.assertEqual(self.httpd.server_address[0], "127.0.0.1")

    def test_api_and_csp(self):
        status, headers, body = self._get("/api/data")
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(body)["days"]), 10)
        self.assertIn("default-src 'self'", headers["Content-Security-Policy"])

    def test_foreign_host_header_rejected(self):
        self.assertEqual(self._get("/api/data", host="evil.example:80")[0], 421)

    def test_no_path_traversal(self):
        self.assertEqual(self._get("/../server.py")[0], 404)
        self.assertEqual(self._get("/static/app.js")[0], 404)

    def test_static_assets_make_no_outside_calls(self):
        static = Path(server.__file__).parent / "static"
        for f in static.iterdir():
            # A link the user clicks is fine; anything the page would load by itself is not.
            text = re.sub(r'<a [^>]*href="https://[^"]+"', "", f.read_text())
            # The extension's "Sign in to Oura" button opens this page in a tab when clicked.
            allowed = {"http://www.w3.org/2000/svg", "https://membership.ouraring.com/data-export"}
            urls = [u for u in re.findall(r"https?://[^\s\"')]+", text) if u not in allowed]
            self.assertEqual(urls, [], f.name)


if __name__ == "__main__":
    unittest.main()
