"""Build installer inputs in a private staging folder, never in the game."""
import csv
import io
import json
import sys
from pathlib import Path


def translate(source, edits):
    rows = list(csv.reader(io.StringIO(source, newline=""), delimiter="\t"))
    column = None
    count = 0
    for row in rows:
        if "EN" in row and row.count("EN") == 1:
            column = row.index("EN")
            continue
        if column is None or len(row) <= column:
            continue
        key = row[column].strip()
        if key and key in edits and edits[key] != key:
            row[column] = row[column].replace(key, edits[key], 1)
            count += 1
    if not count:
        return source, 0
    newline = "\r\n" if "\r\n" in source else "\n"
    out = io.StringIO(newline="")
    csv.writer(out, delimiter="\t", lineterminator=newline).writerows(rows)
    text = out.getvalue()
    if not source.endswith(("\n", "\r")):
        text = text[:-len(newline)]
    if list(csv.reader(io.StringIO(text, newline=""), delimiter="\t")) != rows:
        raise ValueError("TSV round trip failed")
    return text, count


def unity(source, output):
    import UnityPy
    edits = json.load(sys.stdin)
    env = UnityPy.load(str(source))
    expected = {}
    total = 0
    for obj in env.objects:
        if obj.type.name != "TextAsset":
            continue
        data = obj.read()
        if data.m_Name not in edits:
            continue
        text, count = translate(data.m_Script, edits[data.m_Name])
        if count:
            data.m_Script = text
            data.save()
            expected[obj.path_id] = text
            total += count
    if not total:
        raise ValueError("No matching English TextAsset cells")
    output.write_bytes(env.file.save())
    check = UnityPy.load(str(output))
    if {o.path_id: o.read().m_Script for o in check.objects if o.path_id in expected} != expected:
        raise ValueError("Unity asset round trip failed")
    return total


def nikke(folder, raw):
    from nikke_patch import open_database, resource, digest, ASSET
    package = folder / "package"

    def entries(db):
        return {row[0]: row[1:] for row in db.execute("SELECT key,hash,size,extension FROM files_rawtype")}

    with open_database(folder / "catalog.before") as before, open_database(package / "catalog.ndb") as after:
        old, new = entries(before), entries(after)
        changed = {k for k in new if new[k] != old.get(k)}
        if old.keys() != new.keys() or ASSET not in changed or len(changed) < 2:
            raise ValueError("Incompatible catalogs")
        files = []
        originals = []
        with open_database(resource(after, ASSET, package)) as index:
            for key in sorted(changed):
                if key != ASSET and not (key.startswith("Locale_") and key.endswith(".lsc")):
                    raise ValueError("Unexpected non-locale change")
                file = resource(after, key, package)
                if digest(file, "md5") != new[key][0]:
                    raise ValueError("Bad resource digest")
                if key != ASSET:
                    row = index.execute("SELECT Hash,Size FROM FileInfoEntity WHERE RelativePath=?", (key,)).fetchone()
                    if row != (digest(file), file.stat().st_size):
                        raise ValueError("Bad asset index")
                original = resource(before, key, raw)
                with open_database(original) as db:
                    if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
                        raise ValueError("Invalid original resource")
                originals.append({"path": original.name, "sha256": digest(original).hex()})
                files.append(file.name)
    return {"names": files, "originals": originals}


if __name__ == "__main__":
    args = list(map(Path, sys.argv[2:]))
    print(json.dumps({"result": {"unity": unity, "nikke": nikke}[sys.argv[1]](*args)}))
