#!/usr/bin/env python3
"""NIKKE PC: does the game accept a catalog.ndb that differs from its own only by the SQLite change
counter? A one-off test for the user's machine, separate from the na-hook workflow. Guide (Vietnamese):
docs/nikke-catalog-probe.md. Needs Python 3.11+ and PyCryptodome; self-contained, so the file can be
copied alone to the machine with the game.

  python nikke_header_probe.py prepare <game_root>   build and check the test catalog; the game is not touched
  python nikke_header_probe.py install <game_root>   back up the original catalog, install the test catalog
  python nikke_header_probe.py status  <game_root>   which catalog is installed and what Player.log says
  python nikke_header_probe.py restore <game_root>   put the original back (only over the test catalog)

<game_root> is the folder holding nikke.exe and nikke_Data. The test catalog changes 8 bytes of the
decrypted SQLite database: the file change counter (offset 24) and version-valid-for (offset 92), as
every SQLite commit does. Every table, row and page is the original, and every NKDB segment but the
first keeps its original compressed bytes. If NIKKE still asks to repair, it refuses any change.

It has its own NKDB reader and writer (not nikke_nkdb.py): it keeps the original compressed segments,
insists on the exact file layout and must run as a single copied file.
"""
import argparse
import csv
import hashlib
import json
import os
import re
import sqlite3
import struct
import subprocess
import sys
import zlib
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

try:
    from Crypto.Cipher import AES
except ImportError:
    sys.exit("PyCryptodome is required: python -m pip install pycryptodome")

HEADER = struct.Struct(">4sI16sII")
COUNTERS = frozenset(range(24, 28)) | frozenset(range(92, 96))
ERRORS = ("database disk image is malformed", "CatalogInvalidException", "ResourceRepair",
          "Raw file path lookup failed")
MARKERS = ERRORS + ("Catalog updated",)
# Which file an error is about, from the error line and the stack trace below it. Seen on NIKKE PC 154.8:
# the catalog fails in CatalogDb.OpenInternal on saus/catalog.ndb, a dialogue table in RawTable.Open.
FILES = (("catalog", ("catalog.ndb", "CatalogDb.")), ("dialogue table", (".lsc", "RawTable.")),
         ("asset index", (".cat",)))
# The game got past loading and checking its catalogs (seen after a good start, not after a refused catalog).
PASSED = re.compile(r"DownloadPatch\.IntegrityCheck|View:.*\bHome\b")
STAMP = re.compile(r"\s*\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))")
TRACE = 15  # lines after an error line read as its stack trace
HASH_CHUNK = 128 * 1024


class ProbeError(Exception):
    pass


def require(ok, message):
    if not ok:
        raise ProbeError(message)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def redact(text):
    home = str(Path.home())
    return str(text).replace(home, "~").replace(home.replace("\\", "/"), "~")


# ---------------------------------------------------------------- NKDB v1 (as Hiro420/NikkeTools reads it)

def read_nkdb(data):
    """((key, segment_size), [compressed segments]) of an NKDB v1 file with nothing after its last segment."""
    require(len(data) >= HEADER.size, "truncated NKDB header")
    magic, version, key, segment, count = HEADER.unpack_from(data)
    require(magic == b"NKDB" and version == 1 and segment and count, "not an NKDB v1 file")
    table = HEADER.size + 4 * (count + 1)
    require(len(data) >= table, "truncated NKDB offset table")
    offsets = struct.unpack_from(f">{count + 1}I", data, HEADER.size)
    require(offsets[0] == table and offsets[-1] == len(data), "unexpected NKDB layout")
    streams = []
    for index, (start, end) in enumerate(zip(offsets, offsets[1:])):
        require(start < end, "NKDB offsets are out of order")
        cipher = AES.new(key, AES.MODE_OFB, iv=struct.pack("<II8x", index, start))
        streams.append(cipher.decrypt(data[start:end]))
    return (key, segment), streams


def inflate(stream, segment):
    decoder = zlib.decompressobj()
    plain = decoder.decompress(stream, segment + 1)
    require(decoder.eof and not decoder.unused_data and len(plain) <= segment, "invalid NKDB segment")
    return plain


def write_nkdb(key, segment, streams):
    out = bytearray(HEADER.pack(b"NKDB", 1, key, segment, len(streams)))
    out += bytes(4 * (len(streams) + 1))
    offsets = []
    for index, stream in enumerate(streams):
        offsets.append(len(out))
        out += AES.new(key, AES.MODE_OFB, iv=struct.pack("<II8x", index, len(out))).encrypt(stream)
    offsets.append(len(out))
    struct.pack_into(f">{len(offsets)}I", out, HEADER.size, *offsets)
    return bytes(out)


def decode(data):
    """((key, segment_size), compressed segments, plain segments, SQLite database)."""
    (key, segment), streams = read_nkdb(data)
    plain = [inflate(stream, segment) for stream in streams]
    require(all(len(part) == segment for part in plain[:-1]), "short NKDB segment before the last")
    database = b"".join(plain)
    require(len(plain[0]) >= 100 and database.startswith(b"SQLite format 3\0"), "the catalog is not SQLite")
    return (key, segment), streams, plain, database


# ---------------------------------------------------------------- Unity Hash128 (SpookyHash V2)
# files_rawtype.hash is the Hash128 of the raw file, fed in 128 KiB chunks, each seeded with the
# previous result. Checked against NIKKE raw files of 96 B to 2.5 MB and against the C# port in
# Hiro420/NikkeTools CatalogV2 (Hash128.cs).

MASK = (1 << 64) - 1
SPOOKY = 0xDEADBEEFDEADBEEF
SHORT_MIX = (50, 52, 30, 41, 54, 48, 38, 37, 62, 34, 5, 36)
SHORT_END = (15, 52, 26, 51, 28, 9, 47, 54, 32, 25, 63)
MIX = (11, 32, 43, 31, 17, 28, 39, 57, 55, 54, 22, 46)
END = (44, 15, 34, 21, 38, 33, 10, 13, 38, 53, 42, 54)


def _rot(value, count):
    return ((value << count) | (value >> (64 - count))) & MASK


def _short(message, seed1, seed2):
    length = len(message)
    v = [seed1, seed2, SPOOKY, SPOOKY]

    def mix():
        for step, count in enumerate(SHORT_MIX):
            x, y, z = (2 + step) % 4, (3 + step) % 4, step % 4
            v[x] = (_rot(v[x], count) + v[y]) & MASK
            v[z] ^= v[x]

    index, remainder = 0, length % 32
    if length > 15:
        for _ in range(length // 32):
            words = struct.unpack_from("<4Q", message, index)
            v[2], v[3] = (v[2] + words[0]) & MASK, (v[3] + words[1]) & MASK
            mix()
            v[0], v[1] = (v[0] + words[2]) & MASK, (v[1] + words[3]) & MASK
            index += 32
        if remainder >= 16:
            words = struct.unpack_from("<2Q", message, index)
            v[2], v[3] = (v[2] + words[0]) & MASK, (v[3] + words[1]) & MASK
            mix()
            index += 16
            remainder -= 16
    v[3] = (v[3] + ((length << 56) & MASK)) & MASK
    if remainder == 0:
        v[2], v[3] = (v[2] + SPOOKY) & MASK, (v[3] + SPOOKY) & MASK
    else:
        tail = message[index:index + remainder]
        v[2] = (v[2] + int.from_bytes(tail[:8], "little")) & MASK
        if remainder > 8:
            v[3] = (v[3] + int.from_bytes(tail[8:], "little")) & MASK
    for step, count in enumerate(SHORT_END):
        t, s = (3 + step) % 4, (2 + step) % 4
        v[t] ^= v[s]
        v[s] = _rot(v[s], count)
        v[t] = (v[t] + v[s]) & MASK
    return v[0], v[1]


def _spooky(message, seed1, seed2):
    if len(message) < 192:
        return _short(message, seed1, seed2)
    s = [seed1 if i % 3 == 0 else seed2 if i % 3 == 1 else SPOOKY for i in range(12)]
    blocks = len(message) // 96
    for block in range(blocks):
        words = struct.unpack_from("<12Q", message, block * 96)
        for i in range(12):
            s[i] = (s[i] + words[i]) & MASK
            s[(i + 2) % 12] ^= s[(i + 10) % 12]
            s[(i + 11) % 12] ^= s[i]
            s[i] = _rot(s[i], MIX[i])
            s[(i + 11) % 12] = (s[(i + 11) % 12] + s[(i + 1) % 12]) & MASK
    tail = bytearray(96)
    rest = message[blocks * 96:]
    tail[:len(rest)] = rest
    tail[95] = len(rest)
    for i, word in enumerate(struct.unpack("<12Q", tail)):
        s[i] = (s[i] + word) & MASK
    for _ in range(3):
        for i in range(12):
            s[(i + 11) % 12] = (s[(i + 11) % 12] + s[(i + 1) % 12]) & MASK
            s[(i + 2) % 12] ^= s[(i + 11) % 12]
            s[(i + 1) % 12] = _rot(s[(i + 1) % 12], END[i])
    return s[0], s[1]


def hash128_file(path, chunk=HASH_CHUNK):
    first = second = 0
    with Path(path).open("rb") as stream:
        while block := stream.read(chunk):
            first, second = _spooky(block, first, second)
    return struct.pack("<QQ", first, second).hex()


# ---------------------------------------------------------------- game, state and logs

def game_paths(root):
    game = Path(root).resolve()
    require((game / "nikke.exe").is_file() and (game / "nikke_Data").is_dir(),
            f"not a NIKKE game root (needs nikke.exe and nikke_Data): {redact(game)}")
    cache = (game.parents[1] / "Unity/com_proximabeta_NIKKE/com.shiftup.patch/saus").resolve()
    catalog = cache / "catalog.ndb"
    require(catalog.is_file(), f"catalog not found: {redact(catalog)}")
    return cache, catalog


def default_state():
    base = os.environ.get("LOCALAPPDATA")
    return Path(base) / "nikke-header-probe" if base else Path.home() / ".nikke-header-probe"


def default_logs():
    low = Path(os.environ.get("USERPROFILE", Path.home())) / "AppData/LocalLow"
    folders = [low / name / "NIKKE" for name in ("com.proximabeta", "com_proximabeta")]
    return next((folder for folder in folders if folder.is_dir()), folders[0])


def closed():
    if os.name != "nt":
        return
    tasklist = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/tasklist.exe"
    output = subprocess.check_output([str(tasklist), "/fo", "csv", "/nh"])
    names = {row[0].lower() for row in csv.reader(output.decode(errors="replace").splitlines()) if row}
    require(names and not names & {"nikke.exe", "nikke_launcher.exe"}, "Close NIKKE and its launcher first")


def load_state(state):
    record = state / "probe.json"
    return json.loads(record.read_text(encoding="utf-8")) if record.is_file() else None


def save_state(state, record):
    (state / "probe.json").write_text(json.dumps(record, indent=2), encoding="utf-8")


def now():
    return datetime.now(timezone.utc).isoformat()


def player_logs(location):
    location = Path(location)
    if location.is_file():
        return [location]
    return [file for file in (location / "Player.log", location / "Player-prev.log") if file.is_file()]


def stamp(line):
    """The UTC time a line starts with, if it gives one with its time zone; Unity's Player.log has none."""
    match = STAMP.match(line)
    if not match:
        return None
    try:
        return datetime.fromisoformat(match.group(1).replace("Z", "+00:00"))
    except ValueError:
        return None


def named_file(line):
    return next((name for name, signs in FILES if any(sign in line for sign in signs)), None)


def read_log(text, start, end):
    """(errors, passed): each error is (kind, line); kind names the file it is about, or is None.
    Lines stamped outside [start, end] are dropped, as are unstamped lines that follow them."""
    errors, passed, when, trace = [], False, None, 0
    for line in text.splitlines():
        when = stamp(line) or when
        if when and (when <= start or (end and when > end)):
            trace = 0
            continue
        passed |= bool(PASSED.search(line))
        if not line.strip():
            trace = 0
            continue
        if trace and errors:  # still in the stack trace of the last error: it may name the file
            trace -= 1
            kind, first = errors[-1]
            errors[-1] = (kind or named_file(line), first)
            continue
        if any(marker in line for marker in ERRORS):
            errors.append((named_file(line), line.strip()))
            trace = TRACE
    return errors, passed


# ---------------------------------------------------------------- build and check the test catalog

def describe(database):
    with closing(sqlite3.connect(":memory:")) as db:
        db.deserialize(database)
        db.execute("PRAGMA query_only = ON")
        tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        info = {"integrity": db.execute("PRAGMA integrity_check").fetchall(),
                "user_version": db.execute("PRAGMA user_version").fetchone()[0],
                "page_size": db.execute("PRAGMA page_size").fetchone()[0], "files": 0, "signed": []}
        if "files_rawtype" in tables:
            keys = {row[0] for row in db.execute("SELECT key FROM files_rawtype")}
            info["files"], info["signed"] = len(keys), sorted(key for key in keys if key + ".nds" in keys)
        return info


def check_original(database, raw):
    """The game names raw files after the Hash128 of their content (na-hook 0.11.16 used MD5)."""
    with closing(sqlite3.connect(":memory:")) as db:
        db.deserialize(database)
        rows = db.execute("SELECT key,lower(hex(hash)),extension,size FROM files_rawtype WHERE key='asset-catalog.cat' "
                          "OR (key LIKE 'Locale_%' AND extension='.lsc') ORDER BY key<>'asset-catalog.cat', size").fetchall()
    require(rows and rows[0][0] == "asset-catalog.cat", "the catalog lists no asset-catalog.cat")
    # na-hook always rewrites asset-catalog.cat, so it must be present; one downloaded table is checked too.
    present = [row for row in rows[1:] if (raw / (row[1] + row[2])).is_file()][:1]
    checked = []
    for key, address, extension, size in rows[:1] + present:
        file = raw / (address + extension)
        require(file.is_file() and file.stat().st_size == size, f"{key}: raw file missing or of another size")
        require(hash128_file(file) == address, f"{key}: the raw file is not named after the Hash128 of its content, "
                "so the installed catalog is not the game's own (an earlier na-hook patch?). Restore it first "
                "(na-hook nikke restore <project>, or let NIKKE repair), then run this again.")
        checked.append(key)
    return checked


def build(original):
    """(test catalog, facts). Only the SQLite change counter and version-valid-for differ."""
    (key, segment), streams, plain, database = decode(original)
    counter = int.from_bytes(database[24:28], "big")
    bumped = ((counter + 1) & 0xFFFFFFFF).to_bytes(4, "big")
    first = bytearray(plain[0])
    first[24:28] = bumped
    if database[92:96] == database[24:28]:  # keep the in-header database size valid, as a commit does
        first[92:96] = bumped
    # Only the first segment is compressed again; the others keep their compressed bytes and are
    # only encrypted again at their new offsets.
    probe = write_nkdb(key, segment, [zlib.compress(bytes(first), 6)] + streams[1:])
    _, probe_streams, _, probe_database = decode(probe)
    require(probe[:HEADER.size] == original[:HEADER.size], "the NKDB header changed")
    require(probe_database == bytes(first) + b"".join(plain[1:]), "the test catalog decodes to other bytes")
    require(probe_streams[1:] == streams[1:], "a segment after the first changed")
    changed = [i for i, (a, b) in enumerate(zip(database, probe_database)) if a != b]
    require(changed and set(changed) <= COUNTERS, f"bytes outside the header counters changed: {changed[:8]}")
    before, after = describe(database), describe(probe_database)
    require(after["integrity"] == [("ok",)], f"integrity_check of the test catalog: {after['integrity'][:3]}")
    require(after["user_version"] == before["user_version"], "user_version changed")
    return probe, {"segment_size": segment, "segments": len(streams), "database_bytes": len(database),
                   "page_size": before["page_size"], "user_version": before["user_version"],
                   "sqlite_version": int.from_bytes(database[96:100], "big"), "change_counter": counter,
                   "changed_bytes": changed, "files": before["files"], "signed": len(before["signed"])}


def prepare(args):
    cache, catalog = game_paths(args.game_root)
    original = catalog.read_bytes()
    checked = check_original(decode(original)[3], cache / "raw")
    probe, facts = build(original)
    args.state.mkdir(parents=True, exist_ok=True)
    (args.state / "catalog.test.ndb").write_bytes(probe)
    print(f"original catalog: {len(original)} bytes, sha256 {sha256(original)}")
    print(f"test catalog:     {len(probe)} bytes, sha256 {sha256(probe)}")
    print(f"NKDB: {facts['segments']} segments of {facts['segment_size']} bytes; SQLite {facts['database_bytes']} bytes, "
          f"page {facts['page_size']}, user_version {facts['user_version']}, written by SQLite {facts['sqlite_version']}")
    print(f"changed bytes after decryption: {facts['changed_bytes']} "
          f"(change counter {facts['change_counter']} -> {facts['change_counter'] + 1})")
    print(f"raw files named after their Hash128: {', '.join(checked)}")
    print(f"files_rawtype: {facts['files']} files, {facts['signed']} with a .nds signature; "
          f"catalog.ndb.nds next to the catalog: {'yes' if (cache / 'catalog.ndb.nds').is_file() else 'no'}")
    print(f"test catalog saved to {redact(args.state / 'catalog.test.ndb')} (the game is untouched)")
    return original, probe, facts


def switch(catalog, expected, data):
    stage = catalog.with_name(catalog.name + ".probe-tmp")  # next to the catalog: keeps the folder's permissions
    try:
        stage.write_bytes(data)
        closed()
        require(sha256(catalog.read_bytes()) == expected, "the catalog changed meanwhile; nothing was replaced")
        os.replace(stage, catalog)
    finally:
        stage.unlink(missing_ok=True)
    require(sha256(catalog.read_bytes()) == sha256(data), "the catalog was not written")


def install(args):
    closed()
    _, catalog = game_paths(args.game_root)
    record = load_state(args.state)
    require(not (record and sha256(catalog.read_bytes()) == record["test_sha256"]),
            "the test catalog is already installed: run status or restore")
    original, probe, facts = prepare(args)
    backup = args.state / "catalog.original.ndb"
    backup.write_bytes(original)
    require(sha256(backup.read_bytes()) == sha256(original), "could not back up the original catalog")
    # Recorded before the switch, so restore works even if the process dies right after it.
    save_state(args.state, {"original_sha256": sha256(original), "test_sha256": sha256(probe),
                            "installed_at": now(), "changed_bytes": facts["changed_bytes"]})
    try:
        switch(catalog, sha256(original), probe)
    except BaseException:
        if sha256(catalog.read_bytes()) != sha256(probe):
            (args.state / "probe.json").unlink(missing_ok=True)
        raise
    print(f"\nTest catalog INSTALLED. Original saved to {redact(backup)}")
    print("Next: start NIKKE through its launcher and wait for the lobby or a repair prompt. Close the game,")
    print("then run status. If NIKKE repairs its resources, let it: that is the answer.")


def status(args):
    """Print what happened; returns rejected, other_error, unclear, accepted, incomplete, replaced, restored,
    waiting or not_installed. Only rejected and accepted answer the question, and only for this session."""
    _, catalog = game_paths(args.game_root)
    record = load_state(args.state)
    current = sha256(catalog.read_bytes())
    if not record:
        print(f"no test installed yet (no {redact(args.state / 'probe.json')}); catalog sha256 {current}")
        return "not_installed"
    installed = current == record["test_sha256"]
    original = current == record["original_sha256"]
    restored = original and "restored_at" in record  # put back by restore, not by the game
    print("installed: " + ("the TEST catalog" if installed else "the ORIGINAL catalog" if original
                           else "ANOTHER catalog (game update or download?)") + f" (sha256 {current})"
          + (", restored by this tool" if restored else ""))
    # Logs of sessions that ran with the test catalog: written after the install (and before a restore).
    start = datetime.fromisoformat(record["installed_at"])
    end = datetime.fromisoformat(record["restored_at"]) if restored else None
    logs = player_logs(args.log)
    if not logs:
        print(f"no Player.log in {redact(args.log)}: pass --log <file or folder>")
    fresh = passed = False
    errors = []
    for log in logs:
        modified = datetime.fromtimestamp(log.stat().st_mtime, timezone.utc)
        during = modified > start and (end is None or modified <= end)
        text = log.read_text(encoding="utf-8", errors="replace")
        hits = [line.strip() for line in text.splitlines() if any(marker in line for marker in MARKERS)]
        counts = {marker: sum(marker in line for line in hits) for marker in MARKERS}
        when = "during the test" if during else "BEFORE the test" if modified <= start else "AFTER the restore"
        print(f"\n{redact(log)}: written {modified.astimezone():%Y-%m-%d %H:%M:%S}, {when}")
        print("  " + ", ".join(f"{marker}: {count}" for marker, count in counts.items()))
        for line in hits[:8]:
            print("  | " + redact(line)[:220])
        if not during:
            continue
        found, reached = read_log(text, start, end)
        print(f"  got past the catalog check: {'yes' if reached else 'no'}")
        for kind, line in found[:8]:
            print(f"  error on {kind or 'an unnamed file'}: {redact(line)[:180]}")
        fresh, passed, errors = True, passed or reached, errors + found
    kinds = {kind for kind, _ in errors}
    print()
    if "catalog" in kinds:
        verdict = "rejected"
        print("RESULT: in this session NIKKE failed to open the test catalog, which differs from its own only by "
              "the SQLite change counter. A catalog changed this way is refused, so translations cannot be "
              "installed by editing the catalog.")
    elif kinds - {None}:
        verdict = "other_error"
        print(f"RESULT: no answer. NIKKE failed on a {' and a '.join(sorted(kinds - {None}))}, files this test "
              "does not change (left by an earlier patch?)"
              + (", after it got past the catalog check" if passed else "")
              + ". Let NIKKE repair its resources, then repeat the test.")
    elif errors:
        verdict = "unclear"
        print("RESULT: no answer. The log shows a repair or a database error but not which file it is about. "
              "Post the status output and the lines around the error.")
    elif fresh and (installed or restored) and passed:
        verdict = "accepted"
        print("RESULT: in this session NIKKE got past its catalog check with the test catalog and logged no "
              "error: a catalog changed only by the SQLite change counter is not refused as such.")
    elif fresh and (installed or restored):
        verdict = "incomplete"
        print("RESULT: no answer yet. The log of the test session stops before NIKKE checked its catalogs: "
              "start NIKKE, wait for the lobby or a repair prompt, then run status again.")
    elif not installed and not restored:
        verdict = "replaced"
        print("RESULT: inconclusive. The test catalog was replaced but no log shows a catalog error "
              "(did the launcher download the catalog again?).")
    elif restored:
        verdict = "restored"
        print("The original catalog was restored before NIKKE wrote a log: install again to repeat the test.")
    else:
        verdict = "waiting"
        print("No Player.log newer than the test install yet: start NIKKE, then run status again.")
    if installed:
        print("Run restore to put the original catalog back.")
    return verdict


def restore(args):
    closed()
    _, catalog = game_paths(args.game_root)
    record = load_state(args.state)
    require(record, f"nothing to restore: no {redact(args.state / 'probe.json')}")
    current = sha256(catalog.read_bytes())
    if current == record["original_sha256"]:
        print("the original catalog is installed; nothing to restore")
        return
    require(current == record["test_sha256"],
            "the installed catalog is not the test catalog (repaired or updated by the game): left as it is")
    backup = (args.state / "catalog.original.ndb").read_bytes()
    require(sha256(backup) == record["original_sha256"], "the saved original catalog changed")
    switch(catalog, current, backup)
    save_state(args.state, {**record, "restored_at": now()})
    print("original catalog restored")


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    require(sys.version_info >= (3, 11), "Python 3.11+ is required")
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0],
                                     epilog="Guide: docs/nikke-catalog-probe.md in the na-hook repository.")
    parser.add_argument("action", choices=("prepare", "install", "status", "restore"))
    parser.add_argument("game_root", help="the folder holding nikke.exe and nikke_Data")
    parser.add_argument("--state", type=Path, default=default_state(),
                        help="where the original catalog and the test record are kept (default: %(default)s)")
    parser.add_argument("--log", type=Path, default=default_logs(),
                        help="Player.log, or the folder holding it (default: %(default)s)")
    args = parser.parse_args(argv)
    args.state = args.state.resolve()
    require(not args.state.is_relative_to(game_paths(args.game_root)[0]), "--state must be outside the game's cache")
    return {"prepare": prepare, "install": install, "status": status, "restore": restore}[args.action](args)


if __name__ == "__main__":
    try:
        main()
    except (ProbeError, OSError, sqlite3.Error, ValueError) as error:
        sys.exit(f"error: {error}")
