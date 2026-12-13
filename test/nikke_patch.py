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

        source = self.raw / ("1" * 32 + ".lsc")
        assets = self.raw / ("2" * 32 + ".cat")
        create(source, "CREATE TABLE Locale_System(Key TEXT PRIMARY KEY,en TEXT,ko TEXT)",
               [("INSERT INTO Locale_System VALUES (?,?,?)", ("A","Buy {0}","original")),
                ("INSERT INTO Locale_System VALUES (?,?,?)", ("B","Buy {0}","second"))])
        create(assets, "CREATE TABLE FileInfoEntity(RelativePath TEXT,Hash BLOB,Size INT)",
               [("INSERT INTO FileInfoEntity VALUES (?,?,?)", ("Locale_System.lsc",digest(source),source.stat().st_size))])
        create(self.catalog, "CREATE TABLE files_rawtype(key TEXT,hash BLOB,extension TEXT,size INT)",
               [("INSERT INTO files_rawtype VALUES (?,?,?,?)", (k,bytes.fromhex(f.stem),f.suffix,f.stat().st_size))
                for k,f in [("Locale_System.lsc",source),("asset-catalog.cat",assets)]])
        self.original = digest(self.catalog)
        self.edit = ["A","Buy {0}","Mua {0} vật phẩm"]

    def invoke(self, action, *rows):
        return run(action, self.game, self.backups, "Locale_System", rows or [self.edit])

    @patch("nikke_patch.closed")
    def test_switch(self, closed):
        self.assertFalse(self.invoke("check")["installed"])
        self.assertEqual(self.original, digest(self.catalog))
        self.assertTrue(self.invoke("apply")["installed"])
        self.assertFalse(self.invoke("apply")["installed"])
        with open_database(self.catalog) as db:
            file = resource(db, "Locale_System.lsc", self.raw)
            with open_database(file) as patched:
                self.assertEqual(patched.execute("SELECT en,ko FROM Locale_System ORDER BY Key").fetchall(),
                                 [(self.edit[2],"original"),("Buy {0}","second")])
        self.invoke("apply", ["B","Buy {0}","Mua {0}"])
        self.invoke("restore")
        self.invoke("restore")
        self.assertEqual(self.original, digest(self.catalog))
        with self.assertRaises(ValueError):
            self.invoke("restore")

    def test_rejections(self):
        for rows in [[self.edit,self.edit], [["A","Old","Cũ"]], [["A","Buy {0}","Mua"]]]:
            with self.assertRaises(ValueError):
                self.invoke("apply", *rows)
        with patch("nikke_patch.closed", side_effect=ValueError("running")):
            with self.assertRaises(ValueError):
                self.invoke("apply")
        self.assertEqual(self.original, digest(self.catalog))


if __name__ == "__main__":
    unittest.main()
