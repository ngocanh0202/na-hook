#!/usr/bin/env python3
"""na-hook: copy title pictures out of a game for the translation's website.

usage: site_images.py renpy|unity <game_dir> <out_dir>
Prints a JSON list [{"file": name in out_dir, "from": where it was}]. The game folder is only read.
"""
import json
import os
import re
import sys

import renpy_extract
import unity_extract

LIMIT = 12
NAME = re.compile(r"title|logo|key.?(visual|art)|main.?menu|splash|cover|background|^bg", re.I)


def renpy(game, out):
    found = []
    folder = os.path.join(game, "game")
    for archive in sorted(name for name in os.listdir(folder) if name.lower().endswith(".rpa")):
        for name, data in renpy_extract.read_rpa(os.path.join(folder, archive)):
            match = re.search(r"(?:^|/)gui/((?:main_menu|game_menu|window_icon)\.(?:png|jpe?g|webp))$", name, re.I)
            if match:
                with open(os.path.join(out, match.group(1)), "wb") as handle:
                    handle.write(data)
                found.append({"file": match.group(1), "from": archive + ":" + name})
    return sorted(found, key=lambda item: "main_menu" not in item["file"])


def unity(game, out):
    import UnityPy
    found = []
    for file in unity_extract.find_inputs(game):
        try:
            objects = UnityPy.load(file).objects
        except Exception:  # not a Unity file
            continue
        for obj in objects:
            if obj.type.name != "Texture2D":
                continue
            try:
                data = obj.read()
                if data.m_Width >= 512 and NAME.search(data.m_Name):
                    found.append((data.m_Width * data.m_Height, data.m_Name, file, data))
            except Exception:  # unreadable texture
                continue
    found.sort(key=lambda item: -item[0])
    saved = []
    for _size, name, file, data in found[:LIMIT]:
        target = "%02d-%s.png" % (len(saved) + 1, re.sub(r"[^\w-]+", "_", name)[:60])
        try:
            data.image.save(os.path.join(out, target))
        except Exception:  # unknown texture format
            continue
        saved.append({"file": target, "from": os.path.basename(file) + ":" + name})
    return saved


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] not in ("renpy", "unity"):
        sys.exit(__doc__)
    print(json.dumps({"renpy": renpy, "unity": unity}[sys.argv[1]](sys.argv[2], sys.argv[3])))
