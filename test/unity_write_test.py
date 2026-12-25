"""Tests for src/py/unity_write.py: what may be replaced in tables, JSON, lines and MonoBehaviours."""
import base64, json, os, sys, tempfile
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src", "py"))
import unity_write as uw  # noqa: E402

SRC = "TextAsset:Loc@resources.assets"
def edit(text, rows, source=SRC, recorded=SRC):
    job = uw.Job([{"id": k, "key": k, "value": v, "source": recorded} for k, v in rows.items()])
    out, count = uw.edit_text(text, job, source)
    return out, count, job.why, job.pending

# Tables: only the source language column changes, ids and quoting stay.
text = 'ID\tEN\tDE\r\nHello\t"Hello"\tHello\r\n2\t"One\ntwo"\tZ\r\n'
assert edit(text, {"Hello": "Chào", "One\ntwo": "Một\nhai"})[:2] == ('ID\tEN\tDE\r\nHello\t"Chào"\tHello\r\n2\t"Một\nhai"\tZ\r\n', 2)
assert edit(text, {"stale": "other"})[:2] == (text, 0)
text = "Key,Japanese,English [en]\nstart,スタート,Start\nquit,終了,Quit\n"
assert edit(text, {"スタート": "Bắt đầu", "終了": "Thoát"})[0] == "Key,Japanese,English [en]\nstart,Bắt đầu,Start\nquit,Thoát,Quit\n"
out, count, why, _ = edit("Start,Start game\nQuit,Quit game\n", {"Start": "Bắt đầu", "Start game": "Chơi, ngay", "Quit game": 'Nói "thôi"'})
assert out == 'Start,"Chơi, ngay"\nQuit,"Nói ""thôi"""\n' and why == {"Start": "identifier"}, "first column is an id; new commas and quotes are escaped"
for sample in ['a\t"b\nc"\td\n', 'x,,\n,"",y\r\n', '"a""b",c', "a,b\n\nc,d\n", 'a "q" b,c\n', '"a"b,c\n']:
    delimiter = "\t" if "\t" in sample else ","
    rows = uw.table_cells(sample, delimiter)
    assert rows is not None, "tokenizer agrees with csv.reader: %r" % sample
    assert all(sample[s:e] in (v, '"' + v.replace('"', '""') + '"') or '"' in sample for r in rows for s, e, v in r)

# JSON: values only, untouched formatting, ids kept.
text = '\ufeff{ "Start": "Start",\n  "id":"Hello there", "n": 1.0, "list": ["Quit \\u0041", {"title" : "Options"}] }'
out, count, why, _ = edit(text, {"Start": "Bắt đầu", "Hello there": "Chào", "Quit A": 'Thoát "A"', "Options": "Tuỳ chọn"})
assert out == '\ufeff{ "Start": "Bắt đầu",\n  "id":"Hello there", "n": 1.0, "list": ["Thoát \\"A\\"", {"title" : "Tuỳ chọn"}] }' and count == 3
assert why == {"Hello there": "identifier"}
assert edit('{"state":"Idle","text":"Idle"}', {"Idle": "Đứng yên"}, source="TextAsset:Other@x")[0] == '{"state":"Idle","text":"Đứng yên"}', "a single word outside its source changes only in text fields"

# Plain lines keep indentation and line endings.
assert edit("  Once upon a time.\r\nThe end.\r\n", {"Once upon a time.": "Ngày xưa.", "The end.": "Hết."})[0] == "  Ngày xưa.\r\nHết.\r\n"
out, count, why, pending = edit("One line\n", {"One line": "Hai\ndòng"})
assert (out, count, why, pending) == ("One line\n", 0, {"One line": "line_break"}, set())

# MonoBehaviour fields.
tree = {"m_Name": "Start", "m_Script": {"m_FileID": 1}, "trigger": "Start", "m_Text": "Start", "m_SubmitButton": "Submit now", "lines": [{"text": "Hi there"}]}
job = uw.Job([{"id": k, "key": k, "value": "vi " + k, "source": "TextAsset:x@y"} for k in ("Start", "Hi there", "Submit now")])
assert uw.edit_tree(tree, job, "MonoBehaviour:@level0", False) == 2
assert tree == {"m_Name": "Start", "m_Script": {"m_FileID": 1}, "trigger": "Start", "m_Text": "vi Start", "m_SubmitButton": "Submit now", "lines": [{"text": "vi Hi there"}]}

# Addressables: only the changed bundle's checksum is switched off, at the same length.
folder = tempfile.mkdtemp()
def catalog(*crcs):
    data = b"\x07\x05" + "".join('{"m_Hash":"x","m_Crc":%d,"m_Timeout":0}' % c for c in crcs).encode("utf-16-le")
    with open(os.path.join(folder, "catalog.json"), "w", encoding="utf-8") as handle:
        json.dump({"m_LocatorId": "main", "m_ExtraDataString": base64.b64encode(data).decode()}, handle)
    return uw.Catalog(folder), data
cat, data = catalog(3101506889, 77)
cat.allow(3101506889)
new = base64.b64decode(json.loads(cat.result())["m_ExtraDataString"])
assert len(new) == len(data) and new[2:].decode("utf-16-le") == '{"m_Hash":"x","m_Crc":0         ,"m_Timeout":0}{"m_Hash":"x","m_Crc":77,"m_Timeout":0}'
for broken in (catalog(77)[0], uw.Catalog(os.path.join(folder, "none"))):
    try: broken.allow(5)
    except uw.Unsupported: pass
    else: raise AssertionError("a bundle the game would refuse must not be shipped")
print("unity_write tests passed")
