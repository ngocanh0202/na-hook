"""Synthetic Morimens table test. No game bundles or decoder keys are required."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src" / "py"))

from morimens_extract import HEADER, records


def encoded(text):
    payload = text.encode("utf-8")
    return bytes([4, 128 | (len(payload) + 1)]) + payload


def table(entries):
    chunk = HEADER.ljust(33, b"\xff") + b"".join(encoded(text) for text in entries)
    return b"".join(bytes([0xed, 0xb0 | (byte >> 6), 0x80 | (byte & 63)]) if byte >= 128 else bytes([byte])
                    for byte in chunk)


streams = {size: bytes(size) for size in range(1, 128) if size != 5}
value = "<Red:Chào {0}>"
entries, unresolved = records("Text_Dialogue.lua", table([
    "Demo_1_Label_aaaaaaaa#1", value, "Demo_2_Label_bbbbbbbb#1", value,
    "Demo_3_Label_cccccccc#1", "short",
]), streams)
assert len(entries) == 2 and unresolved == 1
assert all(entry["value"] == value for entry in entries)
assert entries[0]["locator"] != entries[1]["locator"]
updated, unresolved = records("Text_Dialogue.lua", table(["Demo_1_Label_dddddddd#1", "Tiếp tục"]), streams)
assert unresolved == 0 and entries[0]["locator"] == updated[0]["locator"]
rows, unresolved = records("Text_Menu.lua", table(["Menu_1_Label_12345678", "Bắt đầu"]), streams)
assert unresolved == 0 and rows[0]["context"] == "Text_Menu.lua"
assert entries[0]["locator"].startswith("Text_Dialogue.lua/")
print("Morimens synthetic tables, duplicate text, Unicode and partial decoding passed")
