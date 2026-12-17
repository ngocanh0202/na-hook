#!/usr/bin/env python3
"""na-hook - Ren'Py static text extraction (no Ren'Py needed, nothing is executed).

Reads compiled scripts (.rpyc, loose or inside .rpa archives) and plain .rpy scripts
that have no compiled twin, and lists the player-visible text:
  say   - dialogue / narration (Say.what)
  menu  - menu choice captions
  ui    - _("...") strings and literal text in screens

Unpickling is sandboxed: every class reference resolves to an inert placeholder, so no
game code or Ren'Py code runs. Output JSON:
  {"strings": [{"source": "game/script.rpyc", "locator": "say@12#0", "text": "...", "kind": "say", "speaker": "Eileen"}],  (speaker: say rows only, when known)
   "fonts": ["game/fonts/x.ttf", ...], "files": n, "errors": ["..."]}

Usage: renpy_extract.py <game_root> <out.json>
"""
import ast
import io
import json
import os
import pickle
import re
import sys
import zlib

FONT_EXT = (".ttf", ".otf", ".ttc")
STATEMENT_WORDS = {
    "play", "queue", "stop", "voice", "image", "define", "default", "scene", "show", "hide", "call", "jump",
    "return", "pause", "with", "window", "label", "init", "python", "screen", "style", "transform", "translate",
    "if", "elif", "else", "while", "pass", "nvl", "camera", "layeredimage", "at", "key", "add", "use", "action",
    "text", "textbutton", "imagebutton", "vbox", "hbox", "frame", "button", "font", "size", "color", "xalign",
}


# ---------------------------------------------------------------- sandboxed unpickling ----
class Node(object):
    """Stand-in for any pickled Ren'Py object."""
    _module = "?"
    _name = "?"

    def __new__(cls, *args, **kwargs):
        self = object.__new__(cls)
        self.__dict__["_args"] = args
        self.__dict__["_items"] = []
        return self

    def __init__(self, *args, **kwargs):
        pass

    def __setstate__(self, state):
        if isinstance(state, tuple) and len(state) == 2:
            for part in state:
                if isinstance(part, dict):
                    self.__dict__.update({str(k): v for k, v in part.items()})
        elif isinstance(state, dict):
            self.__dict__.update({str(k): v for k, v in state.items()})
        else:
            self.__dict__["_state"] = state

    def append(self, value):
        self._items.append(value)

    def extend(self, values):
        self._items.extend(values)

    def __setitem__(self, key, value):
        self._items.append((key, value))


class PyExprStr(str):
    """Ren'Py PyExpr is a str subclass carrying filename/line."""
    def __new__(cls, s="", *args, **kwargs):
        return str.__new__(cls, s if isinstance(s, str) else str(s))

    def __setstate__(self, state):
        pass


_classes = {}


def node_class(module, name):
    key = (module, name)
    if key not in _classes:
        base = PyExprStr if name == "PyExpr" else Node
        _classes[key] = type(str(name), (base,), {"_module": module, "_name": name})
    return _classes[key]


def _reconstructor(cls, base, state):
    obj = cls.__new__(cls) if isinstance(cls, type) else Node()
    return obj


def _encode(text, encoding="utf-8"):
    """Safe stand-in for _codecs.encode (protocol-2 pickles store bytes through it)."""
    return text.encode(encoding if encoding in ("latin1", "latin-1", "utf-8", "utf8", "ascii") else "latin-1")


DATA_TYPES = {("builtins", "bytes"): bytes, ("__builtin__", "bytes"): bytes,
              ("builtins", "bytearray"): bytearray, ("__builtin__", "bytearray"): bytearray,
              ("_codecs", "encode"): _encode}


class SafeUnpickler(pickle.Unpickler):
    SAFE = dict(DATA_TYPES)
    SAFE.update({("builtins", "set"): set, ("builtins", "frozenset"): frozenset,
                 ("__builtin__", "set"): set, ("__builtin__", "frozenset"): frozenset,
                 ("builtins", "object"): Node, ("__builtin__", "object"): Node})

    def find_class(self, module, name):
        if (module, name) in self.SAFE:
            return self.SAFE[(module, name)]
        if module in ("copy_reg", "copyreg") and name == "_reconstructor":
            return _reconstructor
        return node_class(module, name)


class DataOnlyUnpickler(pickle.Unpickler):
    def find_class(self, module, name):
        if (module, name) in DATA_TYPES:
            return DATA_TYPES[(module, name)]
        raise pickle.UnpicklingError("unexpected class in archive index: %s.%s" % (module, name))


def safe_loads(data, unpickler=SafeUnpickler):
    return unpickler(io.BytesIO(data), encoding="utf-8", errors="surrogateescape").load()


# ----------------------------------------------------------------------- containers ----
def read_rpyc(data):
    """Return the AST root of a compiled script."""
    if data.startswith(b"RENPY RPC2"):
        pos = 10
        while pos + 12 <= len(data):
            slot, start, length = [int.from_bytes(data[pos + i:pos + i + 4], "little") for i in (0, 4, 8)]
            if slot == 0:
                break
            if slot == 1:
                return safe_loads(zlib.decompress(data[start:start + length]))
            pos += 12
        raise ValueError("no script slot in rpyc")
    return safe_loads(zlib.decompress(data))


def read_rpa(path):
    """Yield (name, bytes) for every entry of an RPA-2.0/3.0/3.2 archive."""
    with open(path, "rb") as f:
        header = f.readline()
        parts = header.split()
        if not parts or not parts[0].startswith(b"RPA-"):
            raise ValueError("unsupported archive header")
        version = parts[0].decode("ascii", "replace")
        offset = int(parts[1], 16)
        key = 0
        if version in ("RPA-3.0", "RPA-3.2"):
            for part in parts[2:] if version == "RPA-3.0" else parts[3:]:
                key ^= int(part, 16)
        elif version != "RPA-2.0":
            raise ValueError("unsupported archive version " + version)
        f.seek(offset)
        index = safe_loads(zlib.decompress(f.read()), DataOnlyUnpickler)
        for name, chunks in index.items():
            if isinstance(name, bytes):
                name = name.decode("utf-8", "replace")
            out = b""
            for chunk in chunks:
                start, length = chunk[0] ^ key, chunk[1] ^ key
                prefix = chunk[2] if len(chunk) > 2 else b""
                if isinstance(prefix, str):
                    prefix = prefix.encode("latin-1")
                f.seek(start)
                out += prefix + f.read(length - len(prefix))
            yield name, out


# ---------------------------------------------------------------------- AST walking ----
UI_CALL = re.compile(r"""(?<![\w.])__?\(\s*(?:u|r)?("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*\)""")
LITERAL = re.compile(r"""^\s*(?:u|r)?("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*$""", re.S)


def literal(text):
    try:
        value = ast.literal_eval(text)
        return value if isinstance(value, str) else None
    except Exception:
        return None


def looks_like_text(s):
    if not s or not s.strip() or not re.search(r"[^\W\d_]", s):
        return False
    if re.search(r"\.(png|jpe?g|webp|ogg|mp3|wav|opus|ttf|otf|rpy|webm|mp4)$", s, re.I):
        return False
    if " " not in s.strip() and re.search(r"[/\\_]|^[a-z0-9]+$|[a-z][A-Z]", s):
        return False
    return True


QUOTED = r"""(?:u|r)?("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')"""
# define e = Character("Eileen", ...) / Character(_("Eileen")): the literal display name only, never evaluated
CHARACTER_CALL = re.compile(r"^\s*Character\(\s*(?:_\(\s*)?" + QUOTED)
DEFINE_LINE = re.compile(r"^\s*define\s+([A-Za-z_][\w.]*)\s*=\s*(Character\(.*)$")


def code_source(code):
    """Source text of a pickled PyCode (stand-in attrs, or Ren'Py's (version, source, ...) state tuple)."""
    if isinstance(code, str):
        return code
    attrs = getattr(code, "__dict__", {})
    if isinstance(attrs.get("source"), str):
        return attrs["source"]
    state = attrs.get("_state")
    if isinstance(state, tuple):
        for item in state[1:]:
            if isinstance(item, str):
                return item
    return None


def character_name(source):
    match = CHARACTER_CALL.match(source or "")
    return literal(match.group(1)) if match else None


class Collector(object):
    def __init__(self, source, defines=None):
        self.source = source
        self.out = []
        self.seen_ids = set()
        self.counts = {}
        self.defines = defines if defines is not None else {}

    def add(self, kind, line, text, who=None):
        if not isinstance(text, str) or not looks_like_text(text):
            return
        base = "%s@%s" % (kind, line if line is not None else "?")
        n = self.counts.get(base, 0)
        self.counts[base] = n + 1
        row = {"source": self.source, "locator": "%s#%d" % (base, n), "text": str(text), "kind": kind}
        if isinstance(who, str) and who.strip():
            row["who"] = str(who).strip()
        self.out.append(row)

    def define(self, varname, source):
        name = character_name(source)
        if isinstance(varname, str) and name:
            self.defines[varname] = name

    def strings_in(self, value, line):
        if isinstance(value, str):
            for match in UI_CALL.finditer(value):
                self.add("ui", line, literal(match.group(1)))

    def walk(self, node, line=None, depth=0):
        if depth > 400 or id(node) in self.seen_ids:
            return
        if isinstance(node, (list, tuple, set, frozenset)):
            self.seen_ids.add(id(node))
            for item in node:
                self.walk(item, line, depth + 1)
            return
        if isinstance(node, dict):
            self.seen_ids.add(id(node))
            for item in node.values():
                self.walk(item, line, depth + 1)
            return
        if isinstance(node, str):
            self.strings_in(node, line)
            return
        if not isinstance(node, Node):
            return
        self.seen_ids.add(id(node))
        attrs = node.__dict__
        name = node._name
        line = attrs.get("linenumber", line)
        if name in ("Translate", "TranslateBlock", "TranslateEarlyBlock", "TranslateString", "TranslatePython"):
            if attrs.get("language") is not None:
                return  # an existing translation into another language
        if name == "Define" and attrs.get("store") in (None, "store"):
            self.define(attrs.get("varname"), code_source(attrs.get("code")))
        if name in ("Say", "TranslateSay"):
            self.add("say", line, attrs.get("what"), attrs.get("who"))
        elif name == "Menu":
            for item in attrs.get("items") or []:
                if isinstance(item, (list, tuple)) and item and isinstance(item[0], str):
                    self.add("menu", line, item[0])
        elif name == "SLDisplayable":
            for arg in attrs.get("positional") or []:
                if isinstance(arg, str) and LITERAL.match(arg):
                    self.add("ui", line, literal(arg))
        for key, value in attrs.items():
            if key in ("_args", "_items", "what") or (name == "Menu" and key == "items"):
                if key == "_items" or (name == "Menu" and key == "items"):
                    for item in value:
                        if isinstance(item, (list, tuple)):
                            for sub in item[1:]:
                                self.walk(sub, line, depth + 1)
                        else:
                            self.walk(item, line, depth + 1)
                continue
            self.walk(value, line, depth + 1)


# --------------------------------------------------------------------- plain .rpy ----
# groups: 1 indent, 2 speaker variable, 3 speaker string literal, 4 text, 5 menu colon
SAY_LINE = re.compile(r"""^(\s*)(?:(?:([A-Za-z_][\w.]*)|("(?:[^"\\]|\\.)*"))(?:\s+[\w]+)*\s+)?("(?:[^"\\]|\\.)*")\s*(?:with\s+\S+\s*)?(:)?\s*(?:#.*)?$""")


def rpy_text(raw):
    value = literal(raw)
    if value is None:
        return None
    return re.sub(r"[ \t]*\n[ \t]*|[ \t]{2,}", " ", value).replace("\\n", "\n")


def scan_rpy(source, text, collector):
    in_python = None
    for number, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        indent = len(line) - len(line.lstrip())
        if in_python is not None and stripped and indent <= in_python:
            in_python = None
        if re.match(r"^(init\s+(-?\d+\s+)?)?python\b.*:\s*$", stripped):
            in_python = indent
            continue
        collector.strings_in(line, number)
        if in_python is not None or not stripped or stripped.startswith(("#", "$")):
            continue
        define = DEFINE_LINE.match(line)
        if define:
            collector.define(define.group(1), define.group(2))
            continue
        match = SAY_LINE.match(line)
        if not match:
            continue
        who = match.group(2) or match.group(3)
        if match.group(2) and match.group(2).split(".")[0] in STATEMENT_WORDS:
            continue
        value = rpy_text(match.group(4))
        if value is None:
            continue
        if match.group(5):
            if not who:
                collector.add("menu", number, value)
        else:
            collector.add("say", number, value, who)


# Ren'Py's own sayers (renpy/common, never scanned): not characters.
NO_SPEAKER = {"narrator", "centered", "vcentered", "nvl_narrator", "adv"}


def resolve_speakers(rows, defines):
    """Turn each say row's raw who (variable or string literal) into "speaker": display name.
    extend continues the previous say line of the same file."""
    last = {}
    for row in rows:
        who = row.pop("who", None)
        if row.get("kind") != "say":
            continue
        if who == "extend":
            name = last.get(row["source"])
        elif not who or who in NO_SPEAKER:
            name = None
        elif who[0] in "\"'" or who[:2] in ("u\"", "u'", "r\"", "r'"):
            name = literal(who)
        else:
            name = defines.get(who, who)
        name = name.strip() if isinstance(name, str) and name.strip() else None
        last[row["source"]] = name
        if name:
            row["speaker"] = name


# ----------------------------------------------------------------------------- main ----
def extract(root):
    game = os.path.join(root, "game")
    result = {"strings": [], "fonts": [], "files": 0, "errors": []}
    compiled = set()
    defines = {}
    entries = []
    for dirpath, dirnames, filenames in os.walk(game):
        dirnames[:] = [d for d in dirnames if d not in ("saves", "cache", "tl")]
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            low = name.lower()
            if low.endswith(FONT_EXT):
                result["fonts"].append(rel)
            if low.endswith(".rpyc"):
                compiled.add(rel[:-1])
                entries.append((rel, lambda full=full: open(full, "rb").read()))
            elif low.endswith(".rpy"):
                entries.append((rel, lambda full=full: open(full, "rb").read()))
            elif low.endswith(".rpa"):
                try:
                    for inner, data in read_rpa(full):
                        inner_rel = rel + "/" + inner.replace("\\", "/")
                        low_inner = inner.lower()
                        if low_inner.endswith(FONT_EXT):
                            result["fonts"].append(inner_rel)
                        if low_inner.startswith("tl/") or "/tl/" in low_inner:
                            continue
                        if low_inner.endswith(".rpyc"):
                            compiled.add(rel + "/" + inner.replace("\\", "/")[:-1])
                            entries.append((inner_rel, lambda data=data: data))
                        elif low_inner.endswith(".rpy"):
                            entries.append((inner_rel, lambda data=data: data))
                except Exception as error:
                    result["errors"].append("%s: %s" % (rel, error))
    for rel, read in entries:
        collector = Collector(rel, defines)
        try:
            data = read()
            if rel.lower().endswith(".rpyc"):
                collector.walk(read_rpyc(data))
            elif rel in compiled:
                continue  # the compiled script is authoritative
            else:
                scan_rpy(rel, data.decode("utf-8-sig", "replace"), collector)
            result["files"] += 1
            result["strings"].extend(collector.out)
        except Exception as error:
            result["errors"].append("%s: %s" % (rel, error))
    resolve_speakers(result["strings"], defines)
    return result


def main(argv):
    if len(argv) != 3:
        print(__doc__)
        return 2
    res = extract(argv[1])
    with open(argv[2], "w", encoding="utf-8") as f:
        json.dump(res, f, ensure_ascii=False)
    print("files %d, strings %d, errors %d" % (res["files"], len(res["strings"]), len(res["errors"])))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
