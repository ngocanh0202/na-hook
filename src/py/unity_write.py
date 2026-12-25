#!/usr/bin/env python3
"""na-hook: write translations back into copies of a Unity game's asset files (UnityPy).

Reads one JSON job on stdin, prints one JSON report on stdout:
  {"game": dir, "sources": ["." | game-relative file], "out": dir, "rows": [{"id", "key", "value", "source"}]}
Changed files go to <out>/<game-relative path>. The game folder is only read.

Text is replaced where extraction reads it: whole table cells, JSON string values, whole lines, and
MonoBehaviour string fields. Identifier columns/fields stay as they are, since games look text up by them.
Every written file is reopened: edited objects must read back exactly, all others must be unchanged.
"""
import base64
import csv
import io
import json
import os
import re
import sys
import zlib
from json.decoder import scanstring

from unity_extract import SKIP_KEYS, find_inputs, is_binary, type_trees

ID_KEYS = {"id", "key", "guid", "uuid", "type", "m_name"}
TEXT_FIELD = re.compile(r"text|title|desc|label|caption|message|dialog|sentence|line|content|tooltip|hint|subtitle|languages|locali|translat|value|string|term|name", re.I)
LANGUAGES = set("""en english en-us en-gb ja jp japanese ko kr korean zh cn tw zh-cn zh-tw zh-hans zh-hant chinese schinese tchinese
de german fr french es spanish es-es es-la it italian pt br pt-br portuguese brazilian ru russian pl polish tr turkish
vi vn vietnamese th thai cs cz czech hu hungarian uk ukrainian nl dutch sv swedish ar arabic id indonesian""".split())


class Unsupported(Exception):
    pass


def is_language(cell):
    name = re.sub(r"\s*[\[(].*", "", cell.strip().lstrip("\ufeff")).lower().replace("_", "-")
    return name in LANGUAGES


def table_cells(text, delimiter):
    """[[(start, end, value)]] with the same cells as csv.reader; None when the two disagree."""
    rows, row, i, n = [], [], 0, len(text)
    while i < n:
        start = i
        if text[i] == '"':
            i, value = i + 1, []
            while i < n:
                if text[i] != '"':
                    value.append(text[i])
                    i += 1
                elif text[i + 1:i + 2] == '"':
                    value.append('"')
                    i += 2
                else:
                    i += 1
                    break
            value = "".join(value)
        else:
            value = ""
        rest = i
        while i < n and text[i] != delimiter and text[i] not in "\r\n":
            i += 1
        row.append((start, i, value + text[rest:i]))
        if i < n and text[i] == delimiter:
            i += 1
            if i < n and text[i] not in "\r\n":
                continue
            row.append((i, i, ""))
        if i < n:
            i += 2 if text[i:i + 2] == "\r\n" else 1
        rows.append(row)
        row = []
        while i < n and text[i] in "\r\n":   # blank lines hold no cells
            i += 1
    try:
        expected = [r for r in csv.reader(io.StringIO(text, newline=""), delimiter=delimiter) if r]
    except csv.Error:
        return None
    return rows if [[c[2] for c in r] for r in rows] == expected else None


def table_kind(text):
    """Delimiter of a table, by the same rule extraction uses; None for plain lines."""
    lines = [line for line in text.splitlines() if line.strip()]
    if not lines:
        return None
    if sum(1 for line in lines if "\t" in line) >= max(1, len(lines) // 2):
        return "\t"
    commas = [line.count(",") for line in lines[:50]]
    return "," if len(lines) >= 2 and min(commas) >= 1 and max(commas) - min(commas) <= 2 else None


def json_strings(text):
    """[(start, end, value, nearest key)] of every string value (never of a key)."""
    out, stack, i, n, name = [], [], 0, len(text), None
    while i < n:
        ch = text[i]
        if ch == '"':
            value, end = scanstring(text, i + 1)
            after = end
            while after < n and text[after] in " \t\r\n":
                after += 1
            if stack and stack[-1][0] == "{" and text[after:after + 1] == ":":
                name = value
                i = after + 1
                continue
            out.append((i, end, value, name))
            i = end
            continue
        if ch in "{[":
            stack.append((ch, name))
        elif ch in "}]" and stack:
            name = stack.pop()[1]
        i += 1
    return out


class Job:
    def __init__(self, rows):
        self.rows, self.sources = {}, {}
        for row in rows:
            self.rows[row["key"]] = row["value"]
            self.sources.setdefault(row["key"], set()).add(row["source"])
        self.found, self.places, self.why, self.pending = set(), 0, {}, set()

    def lookup(self, text, source, field, named=True):
        """The full new text for a cell/field, or None. Surrounding spaces are kept."""
        key = text.strip()
        value = self.rows.get(key) if key else None
        if value is None or value == key:
            return None
        if field is not None and field.lower() in ID_KEYS:
            self.why.setdefault(key, "identifier")
            return None
        # A single word may be a trigger or state name: outside the place it was extracted from,
        # change it only in fields that hold text.
        trusted = named and source in self.sources[key]
        if " " not in key and key.isascii() and not trusted and not TEXT_FIELD.search(field or ""):
            self.why.setdefault(key, "technical_field")
            return None
        self.pending.add(key)
        return text.replace(key, value, 1)

    def commit(self, places):
        self.found |= self.pending
        self.places += places
        self.pending = set()

    def discard(self, reason):
        for key in self.pending:
            self.why.setdefault(key, reason)
        self.pending = set()


def splice(text, edits):
    for start, end, value in sorted(edits, reverse=True):
        text = text[:start] + value + text[end:]
    return text


def edit_table(text, delimiter, job, source):
    rows = table_cells(text, delimiter)
    if rows is None:
        raise Unsupported("table cannot be parsed safely")
    # A row of language names starts a section: only the language being translated is changed there.
    sections, current = [], ([], None)
    for index, row in enumerate(rows):
        columns = [c for c, cell in enumerate(row) if is_language(cell[2])]
        if len(columns) >= 2 or (columns and (index == 0 or [row[c][2].strip() for c in columns] == ["EN"])):
            current = ([], columns)
            sections.append(current)
            continue
        if not sections:
            sections.append(current)
        current[0].append(row)
    edits = []
    for body, columns in sections:
        if columns:
            hits = {c: sum(1 for row in body if c < len(row) and row[c][2].strip() in job.rows) for c in columns}
            allowed = {max(columns, key=lambda c: hits[c])}
        else:
            allowed = None
        for row in body:
            for c, (start, end, value) in enumerate(row):
                if value.strip() not in job.rows:
                    continue
                if (c not in allowed) if allowed is not None else (c == 0 and len(row) > 1):
                    job.why.setdefault(value.strip(), "identifier")
                    continue
                new = job.lookup(value, source, "text")
                if new is None:
                    continue
                quoted = text[start:start + 1] == '"' or delimiter in new or '"' in new or "\n" in new or "\r" in new
                edits.append((start, end, '"' + new.replace('"', '""') + '"' if quoted else new))
    return splice(text, edits), len(edits)


def edit_text(text, job, source):
    """New TextAsset text and the number of changed places."""
    offset = len(text) - len(text.lstrip("\ufeff"))
    head, body = text[:offset], text[offset:]
    if body.strip()[:1] in ("{", "["):
        try:
            json.loads(body)
        except ValueError:
            pass
        else:
            edits = []
            for start, end, value, field in json_strings(body):
                new = job.lookup(value, source, field)
                if new is not None:
                    edits.append((start, end, json.dumps(new, ensure_ascii=False)))
            result = splice(body, edits)
            json.loads(result)
            return head + result, len(edits)
    delimiter = table_kind(body)
    if delimiter:
        result, count = edit_table(body, delimiter, job, source)
        return head + result, count
    edits, at = [], 0
    for line in body.splitlines(keepends=True):
        bare = line.rstrip("\r\n")
        new = job.lookup(bare, source, "line")
        if new is not None:
            if "\n" in new or "\r" in new:
                job.pending.discard(bare.strip())
                job.why.setdefault(bare.strip(), "line_break")
            else:
                edits.append((at, at + len(bare), new))
        at += len(line)
    return head + splice(body, edits), len(edits)


def edit_tree(value, job, source, named, field=None):
    """Change string fields of a MonoBehaviour tree in place; returns the number of changes."""
    count = 0
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
    for key, item in list(items):
        name = key if isinstance(value, dict) else field
        if isinstance(value, dict) and key in SKIP_KEYS:
            continue
        if isinstance(item, str):
            new = job.lookup(item, source, name, named)
            if new is not None:
                value[key] = new
                count += 1
        else:
            count += edit_tree(item, job, source, named, name)
    return count


def content_crc(bundle):
    crc = 0
    for part in bundle.files.values():
        reader = getattr(part, "reader", part)
        reader.Position = 0
        crc = zlib.crc32(reader.read_bytes(reader.Length), crc)
    return crc


class Catalog:
    """Addressables catalog.json: bundles listed with a CRC are refused by the game once changed,
    so the CRC of a changed bundle is set to 0 (the value for "do not check")."""

    def __init__(self, folder):
        self.path = os.path.join(folder, "catalog.json")
        self.text = self.data = None
        if os.path.isfile(self.path):
            with open(self.path, encoding="utf-8", newline="") as handle:
                self.text = handle.read()
            self.encoded = json.loads(self.text).get("m_ExtraDataString") or ""
            self.data = base64.b64decode(self.encoded)
        self.changed = False

    def allow(self, crc):
        if self.data is None:
            raise Unsupported("Addressables catalog.json not found (binary catalog?): the game may refuse a changed bundle")
        pattern = re.compile('"m_Crc":'.encode("utf-16-le") + rb"((?: \x00)*)((?:[0-9]\x00)+)")
        found = zero = False

        def replace(match):
            nonlocal found, zero
            value = int(match.group(2).decode("utf-16-le"))
            zero = zero or value == 0
            if value != crc:
                return match.group(0)
            found = True
            digits = len(match.group(2)) // 2
            return match.group(0)[:-len(match.group(2))] + ("0" + " " * (digits - 1)).encode("utf-16-le")

        data = pattern.sub(replace, self.data)
        if found:
            self.data, self.changed = data, True
        elif pattern.search(self.data) and not zero:
            raise Unsupported("bundle checksum not found in the Addressables catalog")

    def result(self):
        return self.text.replace(self.encoded, base64.b64encode(self.data).decode("ascii"), 1).encode("utf-8")


def catalog_folder(path, root):
    folder = os.path.dirname(path)
    while len(folder) > len(root):
        if os.path.basename(folder).lower() == "aa":
            return folder
        folder = os.path.dirname(folder)
    return None


def rewrite(path, job, trees, unitypy):
    """(new bytes or None, original environment) for one asset file."""
    env = unitypy.load(path)
    trees.attach(env)
    base = os.path.basename(path)
    expected, count = {}, 0
    for index, obj in enumerate(env.objects):
        kind = obj.type.name
        if kind == "TextAsset":
            data = obj.read()
            text = data.m_Script
            if not isinstance(text, str) or is_binary(text):
                continue   # binary
            try:
                new, places = edit_text(text, job, "TextAsset:%s@%s" % (data.m_Name, base))
            except Unsupported as error:
                job.discard(str(error))
                continue
            if places:
                data.m_Script = new
                data.save()
                expected[index], count = new, count + places
        elif kind == "MonoBehaviour":
            try:
                tree = obj.read_typetree()
            except Exception:
                continue   # counted by extraction
            name = str(tree.get("m_Name", ""))
            original = obj.get_raw_data()
            places = edit_tree(tree, job, "MonoBehaviour:%s@%s" % (name, base), bool(name))
            if not places:
                continue
            # Only trust a layout that reproduces the original object byte for byte.
            if bytes(obj.save_typetree(obj.read_typetree())) != bytes(original):
                obj.data = None
                job.discard("object layout not reproducible")
                continue
            expected[index], count = bytes(obj.save_typetree(tree)), count + places
    if not expected:
        job.discard("not written")
        return None, env
    bundle = type(env.file).__name__ == "BundleFile"
    data = env.file.save(packer="original") if bundle else env.file.save()
    check = unitypy.load(bytes(data))
    before, after = list(env.objects), list(check.objects)
    if [o.path_id for o in before] != [o.path_id for o in after]:
        raise Unsupported("objects changed while saving")
    for index, (old, new) in enumerate(zip(before, after)):
        if index not in expected:
            same = bytes(old.get_raw_data()) == bytes(new.get_raw_data())
        elif new.type.name == "TextAsset":
            same = new.read().m_Script == expected[index]
        else:
            same = bytes(new.get_raw_data()) == expected[index]
        if not same:
            raise Unsupported("written file does not read back correctly")
    job.places_in_file = count
    return bytes(data), env


def run(request, unitypy):
    root = os.path.realpath(request["game"])
    job = Job(request["rows"])
    paths = []
    for source in request["sources"]:
        for path in find_inputs(root if source == "." else os.path.join(root, *source.split("/"))):
            if path not in paths:
                paths.append(path)
    trees = type_trees(root, unitypy)
    files, skipped, catalogs = [], [], {}

    def write(path, data):
        relative = os.path.relpath(path, root).replace("\\", "/")
        target = os.path.join(request["out"], *relative.split("/"))
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as handle:
            handle.write(data)
        files.append(relative)

    for path in paths:
        try:
            data, env = rewrite(path, job, trees, unitypy)
            if data is None:
                continue
            folder = catalog_folder(path, root) if type(env.file).__name__ == "BundleFile" else None
            if folder:
                if folder not in catalogs:
                    catalogs[folder] = Catalog(folder)
                catalogs[folder].allow(content_crc(unitypy.load(path).file))
            write(path, data)
            job.commit(job.places_in_file)
        except Exception as error:
            job.discard("file not written")
            skipped.append({"file": os.path.relpath(path, root).replace("\\", "/"), "reason": str(error)[:200]})
    for catalog in catalogs.values():
        if catalog.changed:
            write(catalog.path, catalog.result())
    return {
        "files": files, "places": job.places, "skipped_files": skipped, "type_trees": trees.status,
        "applied": [row["id"] for row in request["rows"] if row["key"] in job.found],
        "unmatched": [{"id": row["id"], "reason": job.why.get(row["key"], "not found")} for row in request["rows"] if row["key"] not in job.found],
    }


if __name__ == "__main__":
    try:
        import UnityPy
    except ImportError:
        print("UnityPy is not installed: pip install UnityPy", file=sys.stderr)
        sys.exit(3)
    job_input = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    output = sys.stdout
    sys.stdout = sys.stderr   # library messages must not mix with the report
    report = run(job_input, UnityPy)
    output.write(json.dumps(report))
