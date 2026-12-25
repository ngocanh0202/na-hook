#!/usr/bin/env python3
"""na-hook: extract translatable text from Unity assets with UnityPy (no need to run the game).

usage: unity_extract.py <game_dir | *_Data dir | asset file> <out.json> [--max-strings N]
       unity_extract.py <game_dir | ...> <out.json> --fonts [--out-dir DIR]   (font inventory only)

Reads TextAsset contents (JSON / CSV / TSV / plain lines) and MonoBehaviour fields
(when type trees are embedded, or rebuilt from the game code by the optional package TypeTreeGeneratorAPI),
one asset file at a time. Writes:
  {"files": n, "strings": [{"text": "...", "source": "TextAsset:<name>"}],
   "monobehaviours_without_typetree": n, "errors": ["..."]}
Nothing is written to the game folder (out.json goes wherever na-hook asks: its work dir).
"""
import csv
import io
import json
import os
import re
import sys

LETTER = re.compile(r"[A-Za-z\u00C0-\u024F\u0370-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF21-\uFF5A]")
ID_LIKE = re.compile(r"[\\/._]|[a-z][A-Z]|^[a-z0-9]+$")
HEXISH = re.compile(r"^[0-9a-fA-F-]{16,}$")
ASSEMBLY = re.compile(r", (Assembly-CSharp|Version=\d|Unity[\w.]*$)")
URL = re.compile(r"^[a-z]+://", re.I)
SKIP_KEYS = {"m_Name", "m_Script", "guid", "m_GameObject",
             # Unity UI/event fields that hold names used by code, never shown text
             "m_MethodName", "m_TargetAssemblyTypeName", "m_ObjectArgumentAssemblyTypeName", "m_HorizontalAxis", "m_VerticalAxis",
             "m_SubmitButton", "m_CancelButton", "m_NormalTrigger", "m_HighlightedTrigger", "m_PressedTrigger", "m_SelectedTrigger",
             "m_DisabledTrigger", "m_FamilyName", "m_StyleName", "m_OpeningDefinition", "m_ClosingDefinition"}
ASSET_EXT = re.compile(r"\.(assets|bundle|unity3d|ab|resource)$|^(level\d+|sharedassets\d+\.assets|globalgamemanagers|resources\.assets|data\.unity3d)$", re.I)


def keep(s):
    """Same spirit as the runtime capture filter: human text, not identifiers/paths."""
    if not isinstance(s, str):
        return False
    s = s.strip()
    if is_binary(s):
        return False
    if len(s) < 2 or len(s) > 5000 or not LETTER.search(s):
        return False
    if " " not in s and (ID_LIKE.search(s) or HEXISH.match(s)):
        return False
    if URL.match(s) or ASSEMBLY.search(s) or s.endswith("/"):   # address, .NET type name, resource folder
        return False
    return True


def is_binary(text):
    """UnityPy decodes TextAssets with surrogateescape: bytes that are not UTF-8 become lone surrogates."""
    return any("\ud800" <= ch <= "\udfff" for ch in text)


def _json_leaves(v, out):
    if isinstance(v, str):
        if keep(v):
            out.append(v)
    elif isinstance(v, dict):
        for k, x in v.items():
            if k not in SKIP_KEYS:
                _json_leaves(x, out)
    elif isinstance(v, list):
        for x in v:
            _json_leaves(x, out)


def strings_from_text(text):
    """Split a TextAsset into translatable strings."""
    out = []
    t = text.lstrip("﻿")
    s = t.strip()
    if s[:1] in "{[":
        try:
            _json_leaves(json.loads(s), out)
            return out
        except ValueError:
            pass
    lines = [l for l in t.splitlines() if l.strip()]
    if not lines:
        return out
    tabbed = sum(1 for l in lines if "\t" in l) >= max(1, len(lines) // 2)
    commas = [l.count(",") for l in lines[:50]]
    csvish = len(lines) >= 2 and min(commas) >= 1 and max(commas) - min(commas) <= 2
    if tabbed or csvish:
        rows = csv.reader(io.StringIO(t), delimiter="\t" if tabbed else ",")
        for row in rows:
            for cell in row:
                if keep(cell):
                    out.append(cell.strip())
        return out
    for l in lines:
        if keep(l):
            out.append(l.strip())
    return out


def strings_from_tree(tree):
    out = []
    _json_leaves(tree, out)
    return out


def find_inputs(p):
    if os.path.isfile(p):
        return [p]
    data = p
    if not p.lower().endswith("_data"):
        for name in sorted(os.listdir(p)):
            if name.lower().endswith("_data") and os.path.isdir(os.path.join(p, name)):
                data = os.path.join(p, name)
                break
    files = []
    for root, _dirs, names in os.walk(data):
        for n in names:
            if ASSET_EXT.search(n):
                files.append(os.path.join(root, n))
    return sorted(files)


class TypeTrees:
    """Lets UnityPy read MonoBehaviours whose type trees were stripped, using the game's own code files."""

    def __init__(self, game):
        self.game, self.status, self.generators = game, "not needed", {}

    def attach(self, env):
        if not any(o.type.name == "MonoBehaviour" for o in env.objects):
            return
        version = next((a.unity_version for a in getattr(env, "assets", []) if getattr(a, "unity_version", None)), None)
        if not self.game or not version:
            return
        if version not in self.generators:
            self.generators[version] = None
            try:
                from UnityPy.helpers.TypeTreeGenerator import TypeTreeGenerator
                generator = TypeTreeGenerator(version)
                generator.load_local_game(self.game)
                self.generators[version] = generator
                self.status = "rebuilt from game code"
            except ImportError:
                self.status = "TypeTreeGeneratorAPI is not installed: pip install TypeTreeGeneratorAPI to read more MonoBehaviour text"
            except Exception as error:
                self.status = "could not rebuild from game code: %s" % str(error)[:200]
        if self.generators[version]:
            env.typetree_generator = self.generators[version]


def type_trees(path, unitypy=None):
    """TypeTrees for the game that contains path (a game folder, its _Data folder, or a file inside)."""
    folder = os.path.abspath(path)
    while os.path.dirname(folder) != folder:
        if folder.lower().endswith("_data"):
            return TypeTrees(os.path.dirname(folder))
        if os.path.isdir(folder) and any(n.lower().endswith("_data") for n in os.listdir(folder)):
            return TypeTrees(folder)
        folder = os.path.dirname(folder)
    return TypeTrees(None)


def extract(paths, max_strings=200000, unitypy=None):
    if unitypy is None:
        import UnityPy as unitypy  # noqa: N813
    trees = type_trees(paths[0]) if paths else TypeTrees(None)
    seen, strings, errors = set(), [], []
    no_tree = 0
    files = 0
    for f in paths:
        try:
            env = unitypy.load(f)
            trees.attach(env)
        except Exception as e:  # not a Unity file / unsupported
            errors.append("%s: %s" % (os.path.basename(f), e))
            continue
        files += 1
        for obj in env.objects:
            try:
                kind = obj.type.name
                found, src = [], None
                if kind == "TextAsset":
                    data = obj.read()
                    raw = getattr(data, "m_Script", None)
                    if raw is None:
                        raw = getattr(data, "script", b"")
                    if isinstance(raw, (bytes, bytearray)):
                        try:
                            raw = bytes(raw).decode("utf-8")
                        except UnicodeDecodeError:
                            continue  # binary TextAsset
                    elif is_binary(raw or ""):
                        continue
                    name = getattr(data, "m_Name", None) or getattr(data, "name", "")
                    src = "TextAsset:" + str(name)
                    found = strings_from_text(raw or "")
                elif kind == "MonoBehaviour":
                    try:
                        tree = obj.read_typetree()
                    except Exception:
                        no_tree += 1
                        continue
                    src = "MonoBehaviour:" + str(tree.get("m_Name", "") if isinstance(tree, dict) else "")
                    found = strings_from_tree(tree)
                for s in found:
                    if s not in seen and len(strings) < max_strings:
                        seen.add(s)
                        strings.append({"text": s, "source": src + "@" + os.path.basename(f)})
            except Exception as e:
                errors.append("%s/%s: %s" % (os.path.basename(f), getattr(obj, "path_id", "?"), e))
    return {"files": files, "strings": strings, "monobehaviours_without_typetree": no_tree, "type_trees": trees.status, "errors": errors[:200]}


TMP_CHAR_KEYS = (("m_CharacterTable", ("m_Unicode", "unicode")), ("m_glyphInfoList", ("id", "m_Unicode")), ("m_characterInfo", ("id", "m_Unicode")))


def _tmp_codepoints(tree):
    """TMP_FontAsset character table across versions; returns (codepoints, note)."""
    if isinstance(tree, dict):
        for key, fields in TMP_CHAR_KEYS:
            tbl = tree.get(key)
            if isinstance(tbl, list) and tbl:
                cps = set()
                for e in tbl:
                    if isinstance(e, dict):
                        for f in fields:
                            if isinstance(e.get(f), int):
                                cps.add(e[f]); break
                return sorted(cps), None
    return [], "no character table readable (TMP version/type tree)"


def _is_tmp_tree(tree):
    return isinstance(tree, dict) and any(k in tree for k, _ in TMP_CHAR_KEYS)


def _script_class(obj):
    try:
        return str(obj.read().m_Script.read().m_ClassName)
    except Exception:
        return ""


def scan_fonts(paths, out_dir, unitypy=None):
    """Font inventory (Font + TMP_FontAsset only): embedded TTFs are written to out_dir."""
    if unitypy is None:
        import UnityPy as unitypy  # noqa: N813
    os.makedirs(out_dir, exist_ok=True)
    fonts, errors, n = [], [], 0
    for f in paths:
        base = os.path.basename(f)
        try:
            env = unitypy.load(f)
        except Exception as e:
            errors.append("%s: %s" % (base, e))
            continue
        for obj in env.objects:
            try:
                kind = obj.type.name
                if kind == "Font":
                    d = obj.read()
                    name = str(getattr(d, "m_Name", None) or getattr(d, "name", "") or "")
                    raw = getattr(d, "m_FontData", None)
                    if raw:
                        n += 1
                        tf = os.path.join(out_dir, "%d_%s.ttf" % (n, re.sub(r"[^A-Za-z0-9_.-]", "_", name)[:60]))
                        with open(tf, "wb") as fh:
                            fh.write(bytes(raw))
                        fonts.append({"source": "Font:%s@%s" % (name, base), "kind": "embedded", "ttf_file": tf})
                    else:
                        names = getattr(d, "m_FontNames", None) or []
                        fonts.append({"source": "Font:%s@%s" % (name, base), "kind": "dynamic", "os_font": str(names[0]) if names else name})
                elif kind == "MonoBehaviour":
                    tree, note = None, None
                    try:
                        tree = obj.read_typetree()
                    except Exception:
                        note = "no type tree"
                    if _is_tmp_tree(tree) or (tree is None and _script_class(obj) == "TMP_FontAsset"):
                        cps, n2 = _tmp_codepoints(tree)
                        name = str(tree.get("m_Name", "")) if isinstance(tree, dict) else ""
                        rec = {"source": "TMP_FontAsset:%s@%s" % (name, base), "kind": "tmp", "codepoints": cps}
                        if n2 or note:
                            rec["note"] = n2 or note
                            errors.append("%s/%s: %s" % (base, getattr(obj, "path_id", "?"), rec["note"]))
                        fonts.append(rec)
                elif kind == "TMP_FontAsset":
                    try:
                        cps, n2 = _tmp_codepoints(obj.read_typetree())
                    except Exception:
                        cps, n2 = [], "no type tree"
                    rec = {"source": "TMP_FontAsset:%s@%s" % (getattr(obj.read(), "m_Name", ""), base), "kind": "tmp", "codepoints": cps}
                    if n2:
                        rec["note"] = n2
                    fonts.append(rec)
            except Exception as e:
                errors.append("%s/%s: %s" % (base, getattr(obj, "path_id", "?"), e))
    return {"fonts": fonts, "errors": errors[:200]}


def main(argv):
    if len(argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        import UnityPy  # noqa: F401
    except ImportError:
        print("UnityPy is not installed: pip install UnityPy", file=sys.stderr)
        return 3
    max_strings = 200000
    if "--max-strings" in argv:
        max_strings = int(argv[argv.index("--max-strings") + 1])
    paths = find_inputs(argv[1])
    if not paths:
        print("no Unity asset files found under " + argv[1], file=sys.stderr)
        return 4
    if "--fonts" in argv:
        od = argv[argv.index("--out-dir") + 1] if "--out-dir" in argv else os.path.join(os.path.dirname(os.path.abspath(argv[2])), "ttf")
        res = scan_fonts(paths, od)
        with open(argv[2], "w", encoding="utf-8") as fh:
            json.dump(res, fh, ensure_ascii=False)
        print("fonts %d, errors %d" % (len(res["fonts"]), len(res["errors"])))
        return 0
    res = extract(paths, max_strings)
    with open(argv[2], "w", encoding="utf-8") as fh:
        json.dump(res, fh, ensure_ascii=False)
    print("files %d, strings %d, monobehaviours without typetree %d, errors %d" % (res["files"], len(res["strings"]), res["monobehaviours_without_typetree"], len(res["errors"])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
