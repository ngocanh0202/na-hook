import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/py"))
from game_payload import translate

source = 'ID\tEN\tDE\r\nHello\t"Hello"\tHello\r\n2\t"One\ntwo"\tZ\r\n'
result, count = translate(source, {"Hello": "Chào", "One\ntwo": "Một\nhai"})
assert count == 2 and result == 'ID\tEN\tDE\r\nHello\tChào\tHello\r\n2\t"Một\nhai"\tZ\r\n'
assert translate(source, {"stale": "other"}) == (source, 0)
assert translate("ID\tFR\n1\tHello", {"Hello": "x"})[1] == 0
print("Unity TSV checks passed")
