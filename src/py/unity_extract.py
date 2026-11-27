#!/usr/bin/env python3
"""na-hook: extract translatable text from Unity assets with UnityPy (no need to run the game).

usage: unity_extract.py <game_dir | *_Data dir | asset file> <out.json> [--max-strings N]

Reads TextAsset contents (JSON / CSV / TSV / plain lines) and MonoBehaviour fields
(when type trees are available: Mono builds, or IL2CPP builds with embedded trees),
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
URL = re.compile(r"^[a-z]+://", re.I)
SKIP_KEYS = {"m_Name", "m_Script", "guid", "m_GameObject"}
ASSET_EXT = re.compile(r"\.(assets|bundle|unity3d|ab|resource)$|^(level\d+|sharedassets\d+\.assets|globalgamemanagers|resources\.assets|data\.unity3d)$", re.I)


def keep(s):
    """Same spirit as the runtime capture filter: human text, not identifiers/paths."""
    if not isinstance(s, str):
        return False
    s = s.strip()
    if len(s) < 2 or len(s) > 5000 or not LETTER.search(s):
        return False
    if " " not in s and (ID_LIKE.search(s) or HEXISH.match(s)):
        return False
    if URL.match(s):
        return False
    return True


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


def extract(paths, max_strings=200000, unitypy=None):
    if unitypy is None:
        import UnityPy as unitypy  # noqa: N813
    seen, strings, errors = set(), [], []
    no_tree = 0
    files = 0
    for f in paths:
        try:
            env = unitypy.load(f)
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
    return {"files": files, "strings": strings, "monobehaviours_without_typetree": no_tree, "errors": errors[:200]}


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
    res = extract(paths, max_strings)
    with open(argv[2], "w", encoding="utf-8") as fh:
        json.dump(res, fh, ensure_ascii=False)
    print("files %d, strings %d, monobehaviours without typetree %d, errors %d" % (res["files"], len(res["strings"]), res["monobehaviours_without_typetree"], len(res["errors"])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
