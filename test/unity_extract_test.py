"""Tests for src/py/unity_extract.py. Uses a fake UnityPy (always) and, when UnityPy is
installed and NA_HOOK_UNITY_SAMPLES points at a folder of real bundles, a real run."""
import json, os, sys, tempfile
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src", "py"))
import unity_extract as ux  # noqa: E402

passed = failed = 0
def ok(cond, msg):
    global passed, failed
    if cond: passed += 1; print("  ok   " + msg)
    else: failed += 1; print("  FAIL " + msg)

# ---- pure helpers ----
ok(ux.keep("Start Game") and ux.keep("Options") and not ux.keep("ui_main_button") and not ux.keep("Assets/UI/x.png")
   and not ux.keep("camelCase") and not ux.keep("12345") and not ux.keep("http://x.com/a b") and not ux.keep("3f2504e04f8911d39a0c0305e82c3301"),
   "keep(): human text kept, identifiers/paths/urls/hashes dropped")
ok(ux.strings_from_text('{"menu":{"start":"Start Game","id":"btn_start"},"list":["Options","Quit game"]}') == ["Start Game", "Options", "Quit game"],
   "TextAsset JSON: string leaves, ids dropped")
ok(ux.strings_from_text("key,en,ja\nmenu_start,Start Game,スタート\nmenu_quit,\"Quit, now\",終了\n") == ["Start Game", "スタート", "Quit, now", "終了"],
   "TextAsset CSV: cells (quoted commas, CJK kept, lowercase header ids dropped)")
ok(ux.strings_from_text("id\ttext\nq1\tFind the lost sword\n") == ["Find the lost sword"], "TextAsset TSV: cells (header ids dropped)")
ok(ux.strings_from_text("﻿Once upon a time.\n\nThe end.\n") == ["Once upon a time.", "The end."], "TextAsset plain: non-empty lines, BOM stripped")
ok(ux.strings_from_tree({"m_Name": "DialogueDB", "lines": [{"speaker": "Alice", "text": "Hello there!"}], "m_Script": {"m_FileID": 0}}) == ["Alice", "Hello there!"],
   "MonoBehaviour tree: string fields, m_Name skipped")

# ---- extract() with a fake UnityPy ----
class T:  # type
    def __init__(s, n): s.name = n
class O:  # object
    def __init__(s, kind, data=None, tree=None, path_id=1):
        s.type, s._d, s._t, s.path_id = T(kind), data, tree, path_id
    def read(s): return s._d
    def read_typetree(s):
        if s._t is None: raise ValueError("no typetree")
        return s._t
class D:
    def __init__(s, **kw): s.__dict__.update(kw)
class Env:
    def __init__(s, objs): s.objects = objs
class FakeUnityPy:
    @staticmethod
    def load(f):
        if f.endswith("bad.assets"): raise ValueError("not unity")
        return Env([
            O("TextAsset", D(m_Name="Loc", m_Script=b"Start Game\nOptions\n")),
            O("TextAsset", D(m_Name="Bin", m_Script=b"\xff\xfe\x00binary")),
            O("TextAsset", D(name="Old", script="Quit game")),
            O("MonoBehaviour", tree={"m_Name": "Npc", "greeting": "Welcome, traveler!", "id": "npc_01"}),
            O("MonoBehaviour", tree=None),
            O("Texture2D"),
        ])
r = ux.extract(["a/resources.assets", "a/bad.assets", "a/level0"], unitypy=FakeUnityPy)
texts = [x["text"] for x in r["strings"]]
ok(texts == ["Start Game", "Options", "Quit game", "Welcome, traveler!"], "extract: TextAsset (bytes/str, old+new field names) + MonoBehaviour, deduplicated across files")
ok(r["files"] == 2 and r["monobehaviours_without_typetree"] == 2 and len(r["errors"]) == 1, "extract: counts files, MonoBehaviours without type tree, unreadable files")
ok(r["strings"][0]["source"] == "TextAsset:Loc@resources.assets" and r["strings"][3]["source"] == "MonoBehaviour:Npc@resources.assets", "extract: source = kind:name@file")

# ---- scan_fonts() with a fake UnityPy ----
FONT_BYTES = bytes([0, 1, 0, 0]) + b"FAKE"
class FontPy:
    @staticmethod
    def load(f):
        return Env([
            O("Font", D(m_Name="Emb", m_FontData=FONT_BYTES)),
            O("Font", D(m_Name="Dyn", m_FontData=b"", m_FontNames=["Arial"])),
            O("MonoBehaviour", tree={"m_Name": "TmpVi", "m_CharacterTable": [{"m_Unicode": 65}, {"m_Unicode": 7841}]}),
            O("MonoBehaviour", tree={"m_Name": "Npc", "greeting": "Hi there"}),
            O("TextAsset", D(m_Name="Loc", m_Script=b"x y")),
        ])
fd = tempfile.mkdtemp()
fr = ux.scan_fonts(["a/resources.assets"], fd, unitypy=FontPy)
ok(sorted(x["kind"] for x in fr["fonts"]) == ["dynamic", "embedded", "tmp"], "scan_fonts: embedded + dynamic + tmp records only (no other objects)")
emb = [x for x in fr["fonts"] if x["kind"] == "embedded"][0]
ok(open(emb["ttf_file"], "rb").read() == FONT_BYTES and emb["source"] == "Font:Emb@resources.assets" and os.path.dirname(emb["ttf_file"]) == fd,
   "scan_fonts: embedded TTF bytes written under out_dir")
ok([x for x in fr["fonts"] if x["kind"] == "dynamic"][0]["os_font"] == "Arial", "scan_fonts: dynamic carries OS font name")
ok([x for x in fr["fonts"] if x["kind"] == "tmp"][0]["codepoints"] == [65, 7841], "scan_fonts: tmp carries codepoints")

# ---- find_inputs ----
d = tempfile.mkdtemp()
os.makedirs(os.path.join(d, "Game_Data", "StreamingAssets", "aa"))
for f in ["Game_Data/resources.assets", "Game_Data/sharedassets0.assets", "Game_Data/level0", "Game_Data/globalgamemanagers",
          "Game_Data/StreamingAssets/aa/ui.bundle", "Game_Data/Managed/x.dll", "Game.exe"]:
    os.makedirs(os.path.dirname(os.path.join(d, f)), exist_ok=True); open(os.path.join(d, f), "wb").close()
found = sorted(os.path.relpath(p, d).replace("\\", "/") for p in ux.find_inputs(d))
ok(found == ["Game_Data/StreamingAssets/aa/ui.bundle", "Game_Data/globalgamemanagers", "Game_Data/level0", "Game_Data/resources.assets", "Game_Data/sharedassets0.assets"],
   "find_inputs: <Game>_Data asset files + bundles, not dlls/exe")

# ---- real UnityPy on real bundles (optional) ----
samples = os.environ.get("NA_HOOK_UNITY_SAMPLES")
try:
    import UnityPy  # noqa: F401
    have = True
except ImportError:
    have = False
if have and samples and os.path.isdir(samples):
    out = os.path.join(d, "out.json")
    rc = ux.main(["x", samples, out])
    res = json.load(open(out, encoding="utf-8"))
    ok(rc == 0 and res["files"] >= 1 and not res["errors"], "real UnityPy: %d bundle(s) read without errors (%d strings)" % (res["files"], len(res["strings"])))
else:
    print("  skip real UnityPy run (set NA_HOOK_UNITY_SAMPLES and pip install UnityPy)")

print("\n%d passed, %d failed" % (passed, failed))
sys.exit(1 if failed else 0)
