"""Read Morimens locale TextAssets as data using project-local decoding inputs."""

import argparse
import json
import os
from pathlib import Path
import re
import sys
from collections import Counter
from array import array


HEADER = bytes.fromhex("1b4c75615430010119930d0a1a0a040808")
KEY = re.compile(r"^([A-Za-z][A-Za-z0-9_]*_\d+_[A-Za-z0-9_]+?)(?:_[0-9a-f]{8})?(#\d+)?$")
MARKERS = {"text", "key", "name", "desc", "value", "title", "tip", "__reload_all"}
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
EXPANDED = re.compile(rb"\xed([\xb2\xb3])([\x80-\xbf])")


def varint(data, offset):
    value = 0
    for index in range(offset, min(offset + 10, len(data))):
        byte = data[index]
        value = (value << 7) | (byte & 127)
        if byte & 128:
            return value, index + 1
    return None


def constant(data, offset):
    tag = data[offset]
    start = offset + 1
    if tag in (0, 1, 17):
        return start, None
    if tag == 19:
        return (start + 8, None) if start + 8 <= len(data) else None
    if tag not in (3, 4, 20):
        return None
    header = varint(data, start)
    if header is None:
        return None
    size, start = header
    if tag == 3:
        return start, None
    if 0 < size <= len(data) - start + 1:
        end = start + size - 1
        return end, (start, end)
    return None


def constants(raw):
    data = EXPANDED.sub(lambda m: bytes([(m[1][0] & 15) << 6 | m[2][0] & 63]), raw)
    if raw.count(b"\r\n") == raw.count(b"\n"):
        data = data.replace(b"\r\n", b"\n")
    if not data.startswith(HEADER):
        raise ValueError("unsupported Lua chunk header")
    # The chunk's instruction layout differs between builds. Find the longest
    # valid sequence of constants, then require recognizable localization keys.
    runs = array("I", [0]) * (len(data) + 1)
    start = 33
    for offset in range(len(data) - 1, 32, -1):
        item = constant(data, offset)
        if item is not None:
            end, _ = item
            runs[offset] = 1 + runs[end]
            if runs[offset] >= runs[start]:
                start = offset
    values = []
    for _ in range(runs[start]):
        start, span = constant(data, start)
        values.append(data[slice(*span)] if span is not None else None)
    return values


def decode(value, streams):
    if value is None or len(value) not in streams:
        return None
    text = bytes(a ^ b for a, b in zip(value, streams[len(value)])).decode("utf-8", errors="replace")
    return None if "\ufffd" in text or CONTROL.search(text) else text


def records(name, raw, streams):
    decoded = [decode(value, streams) for value in constants(raw)]
    keys = {index: match for index, text in enumerate(decoded) if text and (match := KEY.fullmatch(text))}
    if not keys:
        raise ValueError("no recognizable record keys")
    identities = {
        index: match[1] + (match[2] or "") for index, match in keys.items()
    }
    counts = Counter(identities.values())
    entries = []
    unresolved = 0
    for index, identity in identities.items():
        next_index = index + 1
        while next_index < len(decoded) and (decoded[next_index] or "").lower() in MARKERS:
            next_index += 1
        value = decoded[next_index] if next_index < len(decoded) and next_index not in keys else None
        if counts[identity] != 1 or not value:
            unresolved += 1
            continue
        entries.append({"locator": name + "/" + identity, "value": value, "context": name})
    return entries, unresolved


def load_inputs(key_file, streams_file):
    import UnityPy

    key = Path(key_file).read_bytes()
    if len(key) != 16:
        key = key.strip()
    if len(key) == 32:
        key = bytes.fromhex(key.decode("ascii"))
    if len(key) != 16:
        raise ValueError("bundle key must be 16 raw bytes or 32 hexadecimal digits")
    streams = {int(size): bytes.fromhex(value) for size, value in
               json.loads(Path(streams_file).read_text(encoding="utf-8-sig")).items()}
    if not streams or any(size != len(value) for size, value in streams.items()):
        raise ValueError("invalid decoding resources: expected a hex stream for each byte length")
    UnityPy.helpers.ArchiveStorageManager.set_assetbundle_decrypt_key(key)
    return UnityPy, streams


def extract(UnityPy, streams, inputs):
    sources, diagnostics, statistics = [], [], []
    for input_file in inputs:
        bundle = Path(input_file)
        source = "_game_data_/DownLoad/" + bundle.name
        try:
            environment = UnityPy.load(str(bundle))
            assets = [item for item in environment.objects if item.type.name == "TextAsset"]
            if not assets:
                raise ValueError("bundle has no TextAssets")
        except Exception as error:
            diagnostics.append({"stage": "bundle", "source": source, "message": str(error)})
            continue
        table_rows = {}
        seen = set()
        for asset in assets:
            name = str(asset.path_id)
            try:
                item = asset.read()
                name = item.m_Name
                if not name.startswith("Text_"):
                    continue
                if name in seen:
                    table_rows.pop(name, None)
                    raise ValueError("duplicate table name")
                seen.add(name)
                raw = item.m_Script
                if isinstance(raw, str):
                    raw = raw.encode("utf-8", "surrogateescape")
                rows, unresolved = records(name, raw, streams)
                table_rows[name] = rows
                statistics.append({"source": source, "table": name, "readable": len(rows), "unresolved": unresolved})
                if unresolved:
                    diagnostics.append({"stage": "decode", "source": source,
                                        "message": f"{name}: {len(rows)} readable, {unresolved} unreadable or ambiguous"})
            except (ValueError, UnicodeError, OSError) as error:
                diagnostics.append({"stage": "table", "source": source, "message": f"{name}: {error}"})
        sources.append({"source": source, "entries": [row for rows in table_rows.values() for row in rows]})
    return {"sources": sources, "diagnostics": diagnostics, "statistics": statistics}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--key-file")
    parser.add_argument("--streams")
    parser.add_argument("--list", type=Path, metavar="GAME_DIRECTORY")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.list:
        directory = args.list / "_game_data_" / "DownLoad"
        if not (args.list / "Morimens.exe").is_file() or not directory.is_dir():
            parser.error("Morimens installation layout not found")
        print(json.dumps([file.name[5:-3] for file in sorted(directory.glob("text_*.ab"))]))
        return
    if not args.key_file or not args.streams:
        parser.error("--key-file and --streams are required")
    try:
        unity, streams = load_inputs(args.key_file, args.streams)
        if not args.check:
            inputs = json.loads(os.environ["NA_HOOK_EXTRACTOR_INPUTS"])
            print(json.dumps(extract(unity, streams, inputs), ensure_ascii=True))
    except (ImportError, KeyError, ValueError, OSError) as error:
        sys.exit(f"Morimens extractor: {error}")


if __name__ == "__main__":
    main()
