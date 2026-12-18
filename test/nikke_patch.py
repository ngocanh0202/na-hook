"""Synthetic, offline integration test. No game files required."""
import sqlite3
import struct
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/py"))
from nikke_patch import digest, open_database, rebuild_nkdb, resource, run


class LocaleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.game = root / "NIKKE/game"
        (self.game / "nikke_Data").mkdir(parents=True)
        (self.game / "nikke.exe").touch()
        self.cache = root / "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus"
        self.raw = self.cache / "raw"
        self.raw.mkdir(parents=True)
        self.backups = root / "backups"
        self.catalog = self.cache / "catalog.ndb"
        header = root / "template"
        header.write_bytes(struct.pack(">4sI16sII", b"NKDB", 1, bytes(16), 4096, 1))

        def create(path, sql, values):
            database = root / (path.name + ".sqlite")
            with closing(sqlite3.connect(database)) as db:
                db.execute(sql)
                for row in values:
                    db.execute(*row)
                db.commit()
            rebuild_nkdb(header, database, path)

        system = self.raw / ("1" * 32 + ".lsc")
        other = self.raw / ("3" * 32 + ".lsc")
        assets = self.raw / ("2" * 32 + ".cat")
        create(system, "CREATE TABLE Locale_System(Key TEXT PRIMARY KEY,en TEXT,ko TEXT)",
               [("INSERT INTO Locale_System VALUES (?,?,?)", ("A","Buy {0}","original")),
                ("INSERT INTO Locale_System VALUES (?,?,?)", ("B","Buy {0}","second"))])
        create(other, "CREATE TABLE Locale_Other(Key TEXT PRIMARY KEY,en TEXT,ko TEXT)",
               [("INSERT INTO Locale_Other VALUES (?,?,?)", ("X","Hello",""))])
        create(assets, "CREATE TABLE FileInfoEntity(RelativePath TEXT,Hash BLOB,Size INT)",
               [("INSERT INTO FileInfoEntity VALUES (?,?,?)", (k,digest(f),f.stat().st_size))
                for k,f in [("Locale_System.lsc",system),("Locale_Other.lsc",other)]])
        create(self.catalog, "CREATE TABLE files_rawtype(key TEXT,hash BLOB,extension TEXT,size INT)",
               [("INSERT INTO files_rawtype VALUES (?,?,?,?)", (k,bytes.fromhex(f.stem),f.suffix,f.stat().st_size))
                for k,f in [("Locale_System.lsc",system),("Locale_Other.lsc",other),("asset-catalog.cat",assets)]])
        self.original = digest(self.catalog)
        self.edit = ["A","Buy {0}","Mua {0} vật phẩm"]

    def invoke(self, action, *rows, tables=None):
        return run(action, self.game, self.backups, tables or {"Locale_System": list(rows) or [self.edit]})

    def text(self, table):
        with open_database(self.catalog) as db:
            with open_database(resource(db, table + ".lsc", self.raw)) as data:
                return data.execute(f'SELECT Key,en FROM "{table}" ORDER BY Key').fetchall()

    def status(self, result, table):
        return next(item for item in result["tables"] if item["table"] == table)

    @patch("nikke_patch.closed")
    def test_switch(self, closed):
        self.assertFalse(self.invoke("check")["installed"])
        self.assertEqual(self.original, digest(self.catalog))
        self.assertTrue(self.invoke("apply")["installed"])
        again = self.invoke("apply")
        self.assertFalse(again["installed"])
        self.assertEqual(self.status(again, "Locale_System")["status"], "unchanged")
        self.assertEqual(self.text("Locale_System"), [("A", self.edit[2]), ("B", "Buy {0}")])
        self.invoke("apply", ["B","Buy {0}","Mua {0}"])
        self.invoke("restore")
        self.invoke("restore")
        self.assertEqual(self.original, digest(self.catalog))
        with self.assertRaises(ValueError):
            self.invoke("restore")

    @unittest.skipUnless(sys.platform == "win32", "Windows ACLs")
    @patch("nikke_patch.closed")
    def test_switched_catalog_keeps_folder_permissions(self, closed):
        # #35: a catalog staged in a 0o700 temp dir kept an owner-only ACL, so a non-admin
        # process could not read it after an elevated apply or restore.
        import subprocess
        def acl(path):
            out = subprocess.run(["icacls", str(path)], capture_output=True, text=True, check=True).stdout
            return sorted(line.replace(str(path), "").strip() for line in out.splitlines()[:-1] if line.strip())
        # Like a real install: the cache folder lets ordinary users read what it inherits.
        subprocess.run(["icacls", str(self.cache), "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"], capture_output=True, check=True)
        sibling = self.cache / "sibling.bin"
        sibling.write_bytes(b"x")
        self.assertTrue(self.invoke("apply")["installed"])
        self.assertEqual(acl(self.catalog), acl(sibling), "apply: inherited permissions")
        self.invoke("restore")
        self.assertEqual(acl(self.catalog), acl(sibling), "restore: inherited permissions")
        self.assertEqual([p.name for p in self.cache.iterdir() if p.name not in ("raw", "catalog.ndb", "sibling.bin")], [], "no staging leftovers")

    @patch("nikke_patch.closed")
    def test_batch_one_switch(self, closed):
        result = self.invoke("apply", tables={"Locale_System": [self.edit], "Locale_Other": [["X","Hello","Xin chào"]]})
        self.assertTrue(result["installed"])
        self.assertEqual([self.status(result, t)["status"] for t in ("Locale_System", "Locale_Other")], ["ready", "ready"])
        self.assertEqual(result["changes"], 2)
        self.assertEqual(result["catalog_sha256"], digest(self.catalog).hex())
        self.assertEqual(len(list(self.backups.iterdir())), 1, "one backup for the whole batch")
        self.assertEqual(self.text("Locale_Other"), [("X", "Xin chào")])
        self.assertEqual(self.text("Locale_System")[0], ("A", self.edit[2]))
        self.invoke("restore")
        self.assertEqual(self.original, digest(self.catalog), "one restore undoes the batch")
        with self.assertRaises(ValueError):
            self.invoke("restore")

    @patch("nikke_patch.closed")
    def test_bad_rows_left_out(self, closed):
        result = self.invoke("apply", ["A","Buy {0}","Mua"], ["B","Buy {0}","Mua {0} nữa"])
        table = self.status(result, "Locale_System")
        self.assertEqual(table["held"], {"invalid": ["A"], "stale": []})
        self.assertEqual(table["changes"], 1)
        self.assertEqual(self.text("Locale_System"), [("A", "Buy {0}"), ("B", "Mua {0} nữa")])
        stale = self.invoke("check", ["A","Old","Cũ"])
        self.assertEqual(self.status(stale, "Locale_System")["held"]["stale"], ["A"])
        self.assertEqual(self.status(stale, "Locale_System")["status"], "nothing_to_apply")

    @patch("nikke_patch.closed")
    def test_table_failure_keeps_others(self, closed):
        result = self.invoke("apply", tables={"Locale_Missing": [["K","x","y"]], "Locale_System": [self.edit]})
        missing = self.status(result, "Locale_Missing")
        self.assertEqual(missing["status"], "failed")
        self.assertTrue(missing["error"])
        self.assertEqual(self.status(result, "Locale_System")["status"], "ready")
        self.assertTrue(result["installed"])
        self.assertEqual(self.text("Locale_System")[0], ("A", self.edit[2]))

    @patch("nikke_patch.closed")
    def test_truncated_raw_file_is_replaced(self, closed):
        before = set(self.raw.iterdir())
        self.invoke("apply")
        self.invoke("restore")
        written = [file for file in self.raw.iterdir() if file not in before]
        self.assertEqual(len(written), 2)
        for file in written:
            file.write_bytes(file.read_bytes()[:10])  # an interrupted copy
        self.assertTrue(self.invoke("apply")["installed"])
        self.assertEqual(self.text("Locale_System")[0], ("A", self.edit[2]))

    def test_shared_failure_aborts(self):
        with patch("nikke_patch.closed", side_effect=ValueError("running")):
            with self.assertRaises(ValueError):
                self.invoke("apply")
        self.assertEqual(self.original, digest(self.catalog))
        self.assertFalse(self.backups.exists() and any(self.backups.iterdir()))

    @patch("nikke_patch.closed")
    def test_rejections(self, closed):
        result = self.invoke("apply", self.edit, self.edit)
        self.assertEqual(self.status(result, "Locale_System")["status"], "failed")
        self.assertFalse(result["installed"])
        self.assertEqual(self.original, digest(self.catalog))


if __name__ == "__main__":
    unittest.main()
