"""Build installer inputs in a private staging folder, never in the game."""
import json
import sys
from pathlib import Path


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
    print(json.dumps({"result": {"nikke": nikke}[sys.argv[1]](*args)}))
