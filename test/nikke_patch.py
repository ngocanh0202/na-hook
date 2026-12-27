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
from nikke_nkdb import open_database, rebuild_nkdb
from nikke_patch import digest, resource, run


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
        self.out = root / "out"
        self.out.mkdir()
        self.before = self.snapshot()

    def snapshot(self):
        return {file: digest(file) for file in sorted(self.cache.rglob("*")) if file.is_file()}

    def build(self, tables):
        for file in self.out.iterdir():
            file.unlink()
        result = run("build", self.game, self.out, tables)
        self.assertEqual(self.snapshot(), self.before, "the game's files are only read")
        return result

    def rows(self, file, table):
        with closing(sqlite3.connect(self.out / file)) as db:
            return db.execute(f'SELECT Key,en,ko FROM "{table}" ORDER BY Key').fetchall()

    def status(self, result, table):
        return next(item for item in result["tables"] if item["table"] == table)

    def test_build(self):
        result = self.build({"Locale_System": [self.edit], "Locale_Other": [["X","Hello","Xin chào"]]})
        self.assertEqual([item["status"] for item in result["tables"]], ["ready", "ready"])
        self.assertEqual(result["changes"], 2)
        self.assertEqual(sorted(result["current"]), ["1" * 32, "3" * 32])
        self.assertEqual(sorted(file.name for file in self.out.iterdir()), ["1" * 32 + ".db", "3" * 32 + ".db"])
        self.assertEqual(self.status(result, "Locale_System")["source"], "1" * 32 + ".lsc")
        self.assertTrue((self.out / ("1" * 32 + ".db")).read_bytes().startswith(b"SQLite format 3\0"), "plain, not NKDB")
        self.assertEqual(self.rows("1" * 32 + ".db", "Locale_System"),
                         [("A", self.edit[2], "original"), ("B", "Buy {0}", "second")])

    def test_bad_rows_left_out(self):
        result = self.build({"Locale_System": [["A","Buy {0}","Mua"], ["B","Buy {0}","Mua {0} nữa"]]})
        table = self.status(result, "Locale_System")
        self.assertEqual((table["held"], table["changes"]), ({"invalid": ["A"], "stale": []}, 1))
        self.assertEqual([row[1] for row in self.rows(table["file"], "Locale_System")], ["Buy {0}", "Mua {0} nữa"])
        stale = self.status(self.build({"Locale_System": [["A","Old","Cũ"]]}), "Locale_System")
        self.assertEqual((stale["held"]["stale"], stale["status"]), (["A"], "nothing_to_apply"))
        self.assertEqual(list(self.out.iterdir()), [], "no file for a table without changes")

    def test_table_failure_keeps_others(self):
        result = self.build({"Locale_Missing": [["K","x","y"]], "Locale_Other": [["X","Hello","Chào"]] * 2,
                             "Locale_System": [self.edit]})
        self.assertEqual([item["status"] for item in result["tables"]], ["failed", "failed", "ready"])
        self.assertTrue(self.status(result, "Locale_Missing")["error"])
        self.assertEqual([file.name for file in self.out.iterdir()], ["1" * 32 + ".db"])

    def test_output_must_be_empty_and_outside_the_cache(self):
        (self.out / "x").touch()
        for folder in (self.out, self.cache):
            with self.assertRaises(ValueError):
                run("build", self.game, folder, {"Locale_System": [self.edit]})

    # The catalog patch na-hook 0.11.19 and older installed: only undoing it remains.
    def old_patch(self):
        original = self.catalog.read_bytes()
        self.catalog.write_bytes(original + b"patched")
        backup = self.backups / digest(self.catalog).hex()
        backup.mkdir(parents=True)
        (backup / "catalog.ndb").write_bytes(original)
        (backup / "sha256").write_text(self.original.hex())

    @patch("nikke_patch.closed")
    def test_restore_old_catalog_patch(self, closed):
        self.old_patch()
        self.assertEqual(run("restore", self.game, self.backups), {"restored": True})
        self.assertEqual(self.snapshot(), self.before)
        with self.assertRaises(ValueError):
            run("restore", self.game, self.backups)

    def test_restore_needs_the_game_closed(self):
        self.old_patch()
        patched = digest(self.catalog)
        with patch("nikke_patch.closed", side_effect=ValueError("running")):
            with self.assertRaises(ValueError):
                run("restore", self.game, self.backups)
        self.assertEqual(digest(self.catalog), patched)

    @unittest.skipUnless(sys.platform == "win32", "Windows ACLs")
    @patch("nikke_patch.closed")
    def test_restored_catalog_keeps_folder_permissions(self, closed):
        # #35: a catalog staged in a 0o700 temp dir kept an owner-only ACL.
        import subprocess
        def acl(path):
            out = subprocess.run(["icacls", str(path)], capture_output=True, text=True, check=True).stdout
            return sorted(line.replace(str(path), "").strip() for line in out.splitlines()[:-1] if line.strip())
        subprocess.run(["icacls", str(self.cache), "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"], capture_output=True, check=True)
        self.old_patch()
        sibling = self.cache / "sibling.bin"
        sibling.write_bytes(b"x")
        run("restore", self.game, self.backups)
        self.assertEqual(acl(self.catalog), acl(sibling))


if __name__ == "__main__":
    unittest.main()
