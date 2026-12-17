#!/usr/bin/env python3
"""Build a fake Ren'Py game: compiled scripts pickled with stand-in renpy.ast classes,
in the same containers Ren'Py uses (RPC2 .rpyc, RPA-3.0 archive) plus a plain .rpy.

Usage: renpy_fixture.py <game_root>
"""
import os
import pickle
import sys
import types
import zlib

renpy = types.ModuleType("renpy")
ast_mod = types.ModuleType("renpy.ast")
sl = types.ModuleType("renpy.sl2")
slast = types.ModuleType("renpy.sl2.slast")
renpy.ast = ast_mod
renpy.sl2 = sl
sl.slast = slast
sys.modules.update({"renpy": renpy, "renpy.ast": ast_mod, "renpy.sl2": sl, "renpy.sl2.slast": slast})


class PyExpr(str):
    def __new__(cls, s, filename="script.rpy", linenumber=1):
        self = str.__new__(cls, s)
        self.filename, self.linenumber = filename, linenumber
        return self

    def __getnewargs__(self):
        return (str(self), self.filename, self.linenumber)


def node(name, module=ast_mod, slots=False):
    def init(self, **kw):
        self.__dict__.update(kw)
    cls = type(name, (object,), {"__init__": init, "__module__": module.__name__})
    if slots:  # Ren'Py nodes pickle their state as (None, slot dict)
        cls.__getstate__ = lambda self: (None, dict(self.__dict__))
        cls.__setstate__ = lambda self, state: self.__dict__.update(state[1])
    setattr(module, name, cls)
    return cls


PyExpr.__module__ = "renpy.ast"
ast_mod.PyExpr = PyExpr
Label = node("Label", slots=True)
Say = node("Say", slots=True)
Menu = node("Menu", slots=True)
Translate = node("Translate", slots=True)
Define = node("Define", slots=True)
Python = node("Python", slots=True)
PyCode = node("PyCode")
Screen = node("Screen", slots=True)
SLScreen = node("SLScreen", slast)
SLDisplayable = node("SLDisplayable", slast)


def rpyc(root_nodes):
    body = zlib.compress(pickle.dumps(({"version": 5003000}, root_nodes), protocol=2))
    header_len = 10 + 12 * 2
    return (b"RENPY RPC2" + (1).to_bytes(4, "little") + header_len.to_bytes(4, "little") + len(body).to_bytes(4, "little")
            + (0).to_bytes(12, "little") + body)


def rpa(entries):
    key = 0x42424242
    data = b""
    index = {}
    offset = 34
    for name, blob in entries.items():
        index[name] = [(offset + len(data) ^ key, len(blob) ^ key, b"")]
        data += blob
    payload = data
    index_offset = offset + len(payload)
    header = b"RPA-3.0 %016x %08x\n" % (index_offset, key)
    assert len(header) == offset
    return header + payload + zlib.compress(pickle.dumps(index, protocol=2))


def main(root):
    game = os.path.join(root, "game")
    os.makedirs(os.path.join(root, "renpy"), exist_ok=True)
    os.makedirs(os.path.join(game, "fonts"), exist_ok=True)
    open(os.path.join(game, "fonts", "Story.ttf"), "wb").write(b"font")
    script = [
        Define(varname="e", store="store", code=PyCode(source=PyExpr('Character("Eileen", color="#c8ffc8")')), linenumber=0),
        Label(name="start", linenumber=1, block=[
            Say(who="e", what="Hello, [player]!", linenumber=3),
            Say(who=None, what="It is {b}late{/b}.", linenumber=4),
            Menu(linenumber=5, items=[
                ("Go home", PyExpr("True"), [Say(who="e", what="Bye.", linenumber=7)]),
                ("Stay", PyExpr("True"), [Python(code=PyCode(source=PyExpr("renpy.notify(_(\"Saved!\"))")), linenumber=9)]),
            ]),
        ]),
        Translate(language="french", identifier="start_1", linenumber=20, block=[Say(who="e", what="Bonjour", linenumber=21)]),
    ]
    screens = [Screen(linenumber=1, screen=SLScreen(name="main_menu", children=[
        SLDisplayable(positional=[PyExpr('"Start Game"')], linenumber=2),
        SLDisplayable(positional=[PyExpr('"gui/logo.png"')], linenumber=3),
        SLDisplayable(positional=[PyExpr('_("Preferences")')], linenumber=4),
    ]))]
    open(os.path.join(game, "archive.rpa"), "wb").write(rpa({"script.rpyc": rpyc(script), "fonts/Title.otf": b"otf"}))
    open(os.path.join(game, "screens.rpyc"), "wb").write(rpyc(screens))
    open(os.path.join(game, "screens.rpy"), "w").write('screen main_menu():\n    text "IGNORED because compiled"\n')
    open(os.path.join(game, "extra.rpy"), "w", encoding="utf-8").write(
        'define m = Character(_("Mai"))\nlabel extra:\n    m "Plain script line."\n    extend "and still talking."\n    centered "Chapter One begins"\n    "Lan" "Literal speaker line."\n    x "Unknown var line."\n    "Narration with \\"quotes\\"."\n'
        '    play music "theme.ogg"\n    menu:\n        "Left":\n            pass\n'
        'init python:\n    x = "not dialogue"\n')


if __name__ == "__main__":
    main(sys.argv[1])
