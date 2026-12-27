"""Build translated copies of NIKKE's English locale tables; undo the catalog patch of older versions.

NIKKE checks the signature (.nds) of its catalog and tables, so an edited one is refused. The copies
are plain SQLite files that the sqlite3.dll proxy (src/games/nikke/proxy) opens instead."""
import csv
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path

from nikke_nkdb import open_database

ASSET = "asset-catalog.cat"
TOKENS = re.compile(r"\{[^{}]+\}|</?[A-Za-z][^>]*>|%(?:\d+\$)?[sdif]|@[a-zA-Z_]+|\\n")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(file, algorithm="sha256"):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).digest()


def closed():
    if os.name == "nt":
        output = subprocess.check_output(
            [str(Path(os.environ["SystemRoot"]) / "System32/tasklist.exe"), "/fo", "csv", "/nh"])
        names = {row[0].lower() for row in csv.reader(output.decode(errors="replace").splitlines()) if row}
        require(names and not names.intersection({"nikke.exe", "nikke_launcher.exe"}),
                "Close NIKKE and launcher first")


def resource(db, key, raw):
    row = db.execute("SELECT lower(hex(hash)),extension,size FROM files_rawtype WHERE key=?", (key,)).fetchone()
    require(row and re.fullmatch("[0-9a-f]{32}", row[0]) and row[1] == Path(key).suffix,
            f"Invalid catalog entry for {key}")
    file = raw / (row[0] + row[1])
    require(file.resolve().parent == raw and file.stat().st_size == row[2], f"Missing or changed {key}")
    return file


def translate(source, target, changes):
    """Copy a locale table to a plain SQLite file, with the changes. The game's file is only read."""
    with open_database(source) as original, closing(sqlite3.connect(target)) as db:
        original.backup(db)
        db.execute("PRAGMA trusted_schema = OFF")
        require(not db.execute("SELECT 1 FROM sqlite_master WHERE type='trigger'").fetchone(),
                "Unexpected trigger in locale data")
        with db:
            for sql, args in changes:
                require(db.execute(sql, args).rowcount == 1, "Missing or changed source row")
    with open_database(target) as db:
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Invalid rebuilt database")


def check_rows(source, target, table, edits):
    with open_database(source) as old, open_database(target) as new:
        sql = f'SELECT * FROM "{table}" ORDER BY Key'
        rows = old.execute(sql)
        cols = [item[0] for item in rows.description]
        key, en = cols.index("Key"), cols.index("en")
        verified = 0
        for before, after in zip(rows, new.execute(sql), strict=True):
            expected = list(before)
            if before[key] in edits:
                expected[en] = edits[before[key]]
                verified += 1
            require(tuple(expected) == after, f"Unexpected difference at {before[key]}")
        require(verified == len(edits), "Missing translations")


def build_table(db, raw, folder, table, rows):
    """Write <folder>/<hash>.db for one locale table. Bad rows are held back; table-level problems raise."""
    require(re.fullmatch(r"Locale_[a-zA-Z0-9_]+", table), "Invalid locale table")
    source = resource(db, table + ".lsc", raw)
    edits, changes, held = {}, [], {"invalid": [], "stale": []}
    seen = set()
    with open_database(source) as data:
        for locator, original, value in rows:
            require(locator and locator not in seen and original.strip() and value.strip() and "\0" not in value,
                    f"Invalid or duplicate translation at {locator}")
            seen.add(locator)
            if TOKENS.findall(original) != TOKENS.findall(value):
                held["invalid"].append(locator)
                continue
            if data.execute(f'SELECT en FROM "{table}" WHERE Key=?', (locator,)).fetchone() != (original,):
                held["stale"].append(locator)
                continue
            edits[locator] = value
            changes.append((f'UPDATE "{table}" SET en=? WHERE Key=? AND en=?', (value, locator, original)))
    report = {"table": table, "verified": len(edits), "changes": len(changes), "held": held}
    if not edits:
        return {**report, "status": "nothing_to_apply"}
    target = folder / (source.stem + ".db")
    try:
        translate(source, target, changes)
        check_rows(source, target, table, edits)
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    return {**report, "status": "ready", "file": target.name, "source": source.name}


def build(cache, folder, tables):
    """Build every table. Also returns the names of all current locale files: a translated table
    whose name is not among them belongs to an older game version."""
    reports = []
    with open_database(cache / "catalog.ndb") as db:
        current = [row[0] for row in db.execute("SELECT lower(hex(hash)) FROM files_rawtype WHERE key LIKE 'Locale_%.lsc'")]
        for table, rows in tables.items():
            try:
                report = build_table(db, cache / "raw", folder, table, rows)
            except (ValueError, OSError, sqlite3.Error) as error:
                report = {"table": table, "status": "failed", "verified": 0, "changes": 0,
                          "held": {"invalid": [], "stale": []}, "error": str(error)}
            print(f"table {table}: {report['status']} {report['changes']}", file=sys.stderr, flush=True)
            reports.append(report)
    return {"tables": reports, "current": current,
            "changes": sum(report["changes"] for report in reports if report["status"] == "ready")}


def switch(catalog, expected, replacement):
    # Stage next to the catalog, not in a TemporaryDirectory: since Python 3.12.4 that folder is
    # owner-only on Windows and the file would keep that ACL, unreadable without elevation (#35).
    stage = catalog.with_name(catalog.name + ".na-hook-tmp")
    try:
        shutil.copyfile(replacement, stage)
        closed()
        require(digest(catalog) == expected, "Catalog changed during operation")
        os.replace(stage, catalog)
    finally:
        stage.unlink(missing_ok=True)


def run(action, game, folder, tables=None):
    """build: folder receives the translated tables. restore: folder holds the catalog backups of na-hook 0.11.19 and older."""
    require((game / "nikke.exe").is_file() and (game / "nikke_Data").is_dir(), "Invalid NIKKE root")
    cache = (game.parents[1] / "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus").resolve()
    raw, catalog = cache / "raw", cache / "catalog.ndb"
    require(raw.resolve() == raw and catalog.resolve() == catalog and not folder.is_relative_to(cache),
            "Unexpected cache path")
    if action == "build":
        require(isinstance(tables, dict) and tables, "Expected {tables: {Locale_X: rows}}")
        require(folder.is_dir() and not any(folder.iterdir()), "Expected an empty output folder")
        return build(cache, folder, tables)
    require(action == "restore", "Expected build or restore")
    before = digest(catalog)
    backup = folder / before.hex()
    old = backup / "catalog.ndb"
    require(old.is_file() and digest(old).hex() == (backup / "sha256").read_text().strip(),
            "No matching backup for this catalog")
    with open_database(old) as db:
        for (key,) in db.execute("SELECT key FROM files_rawtype WHERE key LIKE 'Locale_%.lsc' OR key=?", (ASSET,)):
            resource(db, key, raw)
    switch(catalog, before, old)
    return {"restored": True}


if __name__ == "__main__":
    action, game, folder = sys.argv[1:]
    try:
        tables = json.load(sys.stdin)["tables"] if action == "build" else None
        print(json.dumps(run(action, Path(game).resolve(), Path(folder).resolve(), tables)))
    except (ValueError, OSError, sqlite3.Error) as error:
        sys.exit(str(error))
