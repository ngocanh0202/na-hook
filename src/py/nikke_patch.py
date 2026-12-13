"""Check or apply one NIKKE English locale table, with reversible catalog switches."""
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
from tempfile import TemporaryDirectory

from nikke_nkdb import open_database, rebuild_nkdb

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


def rebuild(original, folder, changes):
    data = folder / (original.name + ".sqlite")
    result = folder / original.name
    with open_database(original) as source, closing(sqlite3.connect(data)) as db:
        source.backup(db)
        db.execute("PRAGMA trusted_schema = OFF")
        require(not db.execute("SELECT 1 FROM sqlite_master WHERE type='trigger'").fetchone(),
                "Unexpected trigger in locale data")
        with db:
            for sql, args in changes:
                require(db.execute(sql, args).rowcount == 1, "Missing or changed source row")
    rebuild_nkdb(original, data, result)
    with open_database(result) as db:
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "Invalid rebuilt database")
    return result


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


def prepare(cache, folder, table, rows):
    require(re.fullmatch(r"Locale_[a-zA-Z0-9_]+", table), "Invalid locale table")
    key = table + ".lsc"
    catalog = cache / "catalog.ndb"
    with open_database(catalog) as db:
        source, assets = [resource(db, name, cache / "raw") for name in (key, ASSET)]
    edits, changes = {}, []
    with open_database(source) as db:
        for locator, original, value in rows:
            require(locator and locator not in edits and original.strip() and value.strip() and "\0" not in value,
                    f"Invalid or duplicate translation at {locator}")
            require(TOKENS.findall(original) == TOKENS.findall(value), f"Token mismatch at {locator}")
            current = db.execute(f'SELECT en FROM "{table}" WHERE Key=?', (locator,)).fetchone()
            require(current in ((original,), (value,)), f"Stale source at {locator}")
            edits[locator] = value
            if current != (value,):
                changes.append((f'UPDATE "{table}" SET en=? WHERE Key=? AND en=?', (value, locator, original)))
    require(edits, "No edits")
    if not changes:
        return None, 0
    locale = rebuild(source, folder, changes)
    check_rows(source, locale, table, edits)
    info = (digest(locale), locale.stat().st_size)
    index = rebuild(assets, folder, [
        ("UPDATE FileInfoEntity SET Hash=?,Size=? WHERE RelativePath=? AND Size=?",
         (*info, key, source.stat().st_size))])
    updates = []
    for name, file in [(key, locale), (ASSET, index)]:
        address = digest(file, "md5")
        updates.append(("UPDATE files_rawtype SET hash=?,size=? WHERE key=?",
                        (address, file.stat().st_size, name)))
        file.rename(folder / (address.hex() + file.suffix))
    result = rebuild(catalog, folder, updates)
    with open_database(result) as db:
        packed = resource(db, key, folder)
        with open_database(resource(db, ASSET, folder)) as check:
            record = check.execute("SELECT Hash,Size FROM FileInfoEntity WHERE RelativePath=?", (key,)).fetchone()
            require(record == (digest(packed), packed.stat().st_size), "Asset index mismatch")
    return result, len(changes)


def switch(catalog, expected, replacement):
    # The new catalog is the last write. Existing raw files remain available for rollback.
    with TemporaryDirectory(dir=catalog.parent) as directory:
        stage = Path(directory) / "catalog.ndb"
        shutil.copyfile(replacement, stage)
        closed()
        require(digest(catalog) == expected, "Catalog changed during operation")
        os.replace(stage, catalog)


def run(action, game, backups, table=None, rows=None):
    require((game / "nikke.exe").is_file() and (game / "nikke_Data").is_dir(), "Invalid NIKKE root")
    cache = (game.parents[1] / "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus").resolve()
    raw, catalog = cache / "raw", cache / "catalog.ndb"
    require(raw.resolve() == raw and catalog.resolve() == catalog and not backups.is_relative_to(cache),
            "Unexpected cache path")
    before = digest(catalog)
    if action == "restore":
        backup = backups / before.hex()
        old = backup / "catalog.ndb"
        require(old.is_file() and digest(old).hex() == (backup / "sha256").read_text().strip(),
                "No matching backup for this catalog")
        with open_database(old) as db:
            for (key,) in db.execute("SELECT key FROM files_rawtype WHERE key LIKE 'Locale_%.lsc' OR key=?", (ASSET,)):
                resource(db, key, raw)
        switch(catalog, before, old)
        return {"restored": True}
    require(action in ("check", "apply"), "Expected check, apply or restore")
    with TemporaryDirectory() as tmp:
        folder = Path(tmp).resolve()
        result, count = prepare(cache, folder, table, rows)
        if action == "apply" and count:
            closed()
            backup = backups / digest(result).hex()
            backup.mkdir(parents=True, exist_ok=True)
            old = backup / "catalog.ndb"
            if not old.exists():
                shutil.copyfile(catalog, old)
            require(digest(old) == before, "Conflicting backup")
            (backup / "sha256").write_text(before.hex())
            with open_database(result) as db:
                for name in (table + ".lsc", ASSET):
                    file = resource(db, name, folder)
                    target = raw / file.name
                    if not target.exists():
                        with target.open("xb") as out, file.open("rb") as src:
                            shutil.copyfileobj(src, out)
                    require(target.resolve().parent == raw and digest(target) == digest(file), "Resource conflict")
            switch(catalog, before, result)
    return {"table": table, "verified": len(rows), "changes": count,
            "installed": action == "apply" and bool(count), "in_game_verified": False}


if __name__ == "__main__":
    action, game, backups, *args = sys.argv[1:]
    try:
        print(json.dumps(run(action, Path(game).resolve(), Path(backups).resolve(),
                             args[0] if args else None, json.load(sys.stdin) if args else None)))
    except (ValueError, OSError, sqlite3.Error) as error:
        sys.exit(str(error))
