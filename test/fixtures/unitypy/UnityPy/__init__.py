"""Stand-in for UnityPy in test/unity-write.js: an "asset file" is JSON [{type, name, text | tree}]."""
import json


class Kind:
    def __init__(self, name): self.name = name


class Text:
    def __init__(self, obj): self.obj, self.m_Name, self.m_Script = obj, obj.item["name"], obj.item["text"]
    def save(self): self.obj.new = dict(self.obj.item, text=self.m_Script)


class Obj:
    def __init__(self, index, item): self.path_id, self.item, self.new, self.type = index, item, None, Kind(item["type"])
    def read(self): return Text(self)
    def read_typetree(self): return json.loads(json.dumps(self.item["tree"]))
    def get_raw_data(self): return json.dumps(self.item).encode()
    def save_typetree(self, tree):
        self.new = dict(self.item, tree=tree)
        return json.dumps(self.new).encode()


class SerializedFile:
    def __init__(self, env): self.env = env
    def save(self): return json.dumps([o.new or o.item for o in self.env.objects]).encode()


class Env:
    def __init__(self, items):
        self.objects, self.file, self.assets = [Obj(i, item) for i, item in enumerate(items)], SerializedFile(self), []


def load(source):
    if isinstance(source, str):
        with open(source, "rb") as handle: source = handle.read()
    return Env(json.loads(source.decode()))
