"""Synthetic test of src/py/nikke_header_probe.py. No game files required."""
import hashlib
import io
import os
import sqlite3
import struct
import sys
import tempfile
import time
import unittest
from contextlib import closing, redirect_stdout
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/py"))
import nikke_header_probe as probe
from nikke_nkdb import rebuild_nkdb

# Hash128 of bytes (i * 31 + 7) % 251, computed by a C# port of Hiro420/NikkeTools CatalogV2 Hash128.cs
# (128 KiB chunks, each seeded with the previous result). Covers both SpookyHash paths and chaining.
VECTORS = {1: "fc42686009fa79c8b611f5a367f1c126", 9: "1c3d513022badc906237b1b61f546e0b",
           16: "9a3b343c7b8f6b4abcc12c818caf2de7", 17: "3cdce4ca7c45f27bd16685098c0a00a3",
           31: "60187e9e0a95163719ca3dc62c957ac3", 32: "c12c6d69555e18b8860cefa4439c9080",
           47: "74c250365bb436b3f42439a0493f3498", 96: "31384d793eb01c0533d861e9982664f3",
           191: "d1f6f527700087b0e049656237c59ac2", 192: "a204e4374b3f92d55efcbbe20e868846",
           193: "e18b73ddb358384ad28cb77b020555a3", 1000: "df829afe7b713662417936e5102eac3c",
           131072: "b168d97a55394b3e0198e65fb7f9dc56", 131073: "409fc13d480fd43c77c22da3e25bbedc",
           300000: "012bd3236da7dfaa0a3c02c704fa3299"}


BAD = "SQLiteException: database disk image is malformed"
CATALOG_ERROR = (f"{BAD}\n  saus/catalog.ndb\n  at System.Data.SQLite.SQLiteConnection.Open ()\n"
                 "  at Shiftup.Patch.Runtime.CatalogDb.OpenInternal ()\nCatalogInvalidException\n\n"
                 "View: None -> ResourceRepair\n")
GOOD_START = ("DownloadPatch.LoadCatalogs\nDownloadPatch.IntegrityCheck\nView: None -> Home\n")


class ProbeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = root = Path(temp.name).resolve()
        self.game = root / "NIKKE/game"
        (self.game / "nikke_Data").mkdir(parents=True)
        (self.game / "nikke.exe").touch()
        self.cache = root / "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus"
        self.raw = self.cache / "raw"
        self.raw.mkdir(parents=True)
        self.catalog = self.cache / "catalog.ndb"
        self.logs = root / "logs"
        self.logs.mkdir()
        files = {key: self.nkdb(root / "build" / key, f"CREATE TABLE t(k TEXT, v TEXT); INSERT INTO t VALUES ('{key}', 'x')")
                 for key in ("asset-catalog.cat", "Locale_System.lsc", "Locale_Other.lsc")}
        self.rows = []
        for key, data in files.items():
            name = probe.hash128_file(data) + Path(key).suffix
            (self.raw / name).write_bytes(data.read_bytes())
            self.rows += [(key, bytes.fromhex(Path(name).stem), Path(key).suffix, data.stat().st_size),
                          (key + ".nds", os.urandom(16), ".nds", 96)]
        self.rows += [(f"bundle_{i:04}_" + "x" * 40, os.urandom(16), ".bundle", i) for i in range(120)]
        self.write_catalog(self.rows)
        (self.cache / "catalog.ndb.nds").write_bytes(os.urandom(96))
        self.original = self.catalog.read_bytes()
        self.args = SimpleNamespace(game_root=self.game, state=root / "state", log=self.logs)

    def write_catalog(self, rows):
        self.catalog.unlink(missing_ok=True)
        (self.root / "build" / "catalog.ndb.sqlite").unlink(missing_ok=True)
        self.nkdb(self.catalog, "PRAGMA user_version = 1; CREATE TABLE files_rawtype(file_id INTEGER PRIMARY KEY, "
                  "key TEXT NOT NULL UNIQUE, hash BLOB NOT NULL, extension TEXT NOT NULL, size INTEGER NOT NULL)", rows)

    def nkdb(self, target, script, rows=()):
        build = self.root / "build"
        build.mkdir(exist_ok=True)
        database = build / (target.name + ".sqlite")
        with closing(sqlite3.connect(database)) as db:
            db.execute("PRAGMA page_size = 1024")
            db.executescript(script)
            if rows:
                db.executemany("INSERT INTO files_rawtype(key,hash,extension,size) VALUES (?,?,?,?)", rows)
            db.commit()
        template = build / (target.name + ".header")
        template.write_bytes(struct.pack(">4sI16sII", b"NKDB", 1, os.urandom(16), 1024, 1))
        rebuild_nkdb(template, database, target)
        return target

    def run_quiet(self, action):
        with redirect_stdout(io.StringIO()) as out:
            result = action(self.args)
        return result, out.getvalue()

    def log(self, text, offset):
        file = self.logs / "Player.log"
        file.write_text(text, encoding="utf-8")
        stamp = time.time() + offset
        os.utime(file, (stamp, stamp))

    def test_hash128_vectors(self):
        for length, expected in VECTORS.items():
            data = self.root / "vector"
            data.write_bytes(bytes((i * 31 + 7) % 251 for i in range(length)))
            self.assertEqual(probe.hash128_file(data), expected, length)

    def test_only_the_change_counter_differs(self):
        _, out = self.run_quiet(probe.prepare)
        self.assertEqual(self.catalog.read_bytes(), self.original, "prepare leaves the game alone")
        test = (self.args.state / "catalog.test.ndb").read_bytes()
        (_, segment), streams, _, before = probe.decode(self.original)
        _, test_streams, _, after = probe.decode(test)
        self.assertGreater(len(streams), 2)
        self.assertEqual(test_streams[1:], streams[1:], "later segments keep their compressed bytes")
        self.assertEqual(test[:32], self.original[:32])
        changed = {i for i, (a, b) in enumerate(zip(before, after)) if a != b}
        self.assertTrue(changed and changed <= probe.COUNTERS)
        self.assertEqual(int.from_bytes(after[24:28], "big"), int.from_bytes(before[24:28], "big") + 1)
        self.assertEqual(after[24:28], after[92:96])
        self.assertIn("with a .nds signature; catalog.ndb.nds next to the catalog: yes", out)

    @patch("nikke_header_probe.closed")
    def test_install_status_restore(self, closed):
        self.log("ResourceRepair from an older session", -3600)
        self.run_quiet(probe.install)
        test = (self.args.state / "catalog.test.ndb").read_bytes()
        self.assertEqual(self.catalog.read_bytes(), test)
        self.assertEqual((self.args.state / "catalog.original.ndb").read_bytes(), self.original)
        self.assertEqual(self.run_quiet(probe.status)[0], "waiting", "a log older than the install is ignored")
        self.log(CATALOG_ERROR, 0)
        verdict, out = self.run_quiet(probe.status)
        self.assertEqual(verdict, "rejected")
        self.assertIn("database disk image is malformed: 1", out)
        self.assertIn("error on catalog: SQLiteException", out)
        self.log("[Patch] Catalog updated: project='saus'\n", 0)
        self.assertEqual(self.run_quiet(probe.status)[0], "incomplete", "the log stops before the catalog check")
        self.log(GOOD_START, 0)
        self.assertEqual(self.run_quiet(probe.status)[0], "accepted")
        with self.assertRaises(probe.ProbeError):
            self.run_quiet(probe.install)
        self.run_quiet(probe.restore)
        self.assertEqual(self.catalog.read_bytes(), self.original)
        self.assertEqual(self.run_quiet(probe.status)[0], "accepted", "the session ran before the restore")
        self.assertIn("nothing to restore", self.run_quiet(probe.restore)[1])
        self.log("lobby\n", 5)  # a session after the restore says nothing about the test
        self.assertEqual(self.run_quiet(probe.status)[0], "restored")
        self.assertEqual(sorted(p.name for p in self.cache.iterdir()), ["catalog.ndb", "catalog.ndb.nds", "raw"])

    @patch("nikke_header_probe.closed")
    def test_status_names_the_failing_file(self, closed):
        # Cases from NIKKE PC 154.8.6 logs (PR #39): only an error on the catalog answers the question.
        self.run_quiet(probe.install)
        installed = datetime.fromisoformat(probe.load_state(self.args.state)["installed_at"])
        before, after = ((installed + timedelta(seconds=s)).isoformat().replace("+00:00", "Z") for s in (-60, 9))
        cases = {
            CATALOG_ERROR: "rejected",
            GOOD_START + f"{BAD}\n  at saus/raw/0123.lsc\n  at Shiftup.RawTable.Open ()\n": "other_error",
            f"{BAD}\n  saus/raw/0123.cat\nView: None -> ResourceRepair\n": "other_error",
            f"{BAD}\n\nView: None -> ResourceRepair\n": "unclear",
            "Initialize engine version: 2021.3.56f2\n": "incomplete",
            f"{before}|CatalogInvalidException in CatalogDb.OpenInternal\n{after}|Initialize engine\n": "incomplete",
            f"{after}|{BAD}\n{after}|  at CatalogDb.OpenInternal\n": "rejected",
            f"{BAD}\n\n  saus/catalog.ndb mentioned after a blank line\n": "unclear",
            GOOD_START: "accepted",
        }
        for text, expected in cases.items():
            self.log(text, 5)
            self.assertEqual(self.run_quiet(probe.status)[0], expected, text)

    @patch("nikke_header_probe.closed")
    def test_another_catalog_is_left_alone(self, closed):
        self.run_quiet(probe.install)
        other = self.original[:-1] + b"\0"  # the game downloaded another catalog, without a catalog error
        self.catalog.write_bytes(other)
        self.log("[Patch] Catalog updated: project='saus'\n", 0)
        self.assertEqual(self.run_quiet(probe.status)[0], "replaced")
        with self.assertRaises(probe.ProbeError):
            self.run_quiet(probe.restore)
        self.assertEqual(self.catalog.read_bytes(), other)

    def test_refuses_a_patched_catalog(self):
        # na-hook 0.11.16 and older stored the MD5 of a rewritten raw file and named the file after it.
        asset = next(self.raw.glob("*.cat"))
        md5 = hashlib.md5(asset.read_bytes()).digest()
        asset.rename(asset.with_name(md5.hex() + ".cat"))
        self.write_catalog([(key, md5 if key == "asset-catalog.cat" else digest, *rest) for key, digest, *rest in self.rows])
        with self.assertRaisesRegex(probe.ProbeError, "Hash128"):
            self.run_quiet(probe.prepare)

    def test_running_game_blocks_install(self):
        running = probe.ProbeError("Close NIKKE and its launcher first")
        # NIKKE running from the start, or started while the test catalog is being written.
        for side_effect in (running, [None, running]):
            with patch("nikke_header_probe.closed", side_effect=side_effect):
                with self.assertRaises(probe.ProbeError):
                    self.run_quiet(probe.install)
            self.assertEqual(self.catalog.read_bytes(), self.original)
            self.assertFalse((self.args.state / "probe.json").exists())
            self.assertEqual(sorted(p.name for p in self.cache.iterdir()), ["catalog.ndb", "catalog.ndb.nds", "raw"])

    def test_state_outside_the_cache(self):
        with self.assertRaises(probe.ProbeError):
            probe.main(["prepare", str(self.game), "--state", str(self.cache / "probe")])


if __name__ == "__main__":
    unittest.main()
