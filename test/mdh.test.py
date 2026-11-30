"""Run: python3 test/mdh.test.py"""
import importlib.machinery, importlib.util, os
p = os.path.join(os.path.dirname(__file__), "..", "mods", "herdr-md", "mdh")
m = importlib.util.module_from_spec(importlib.util.spec_from_loader("mdh", importlib.machinery.SourceFileLoader("mdh", p)))
m.__loader__.exec_module(m)

def ls(*terms):
    return {"spaces": [{"tabs": [{"terminals": list(terms)}]}]}
T = lambda t, pane, subs=(): {"terminal": t, "pane": pane, "sub_agents": list(subs)}

bare = ls(T("t1", "pA"), T("t1r9", "pB"))
assert m.find_pane(bare, "t1r9") == "pB"
pre = ls(T("ska/t19", "ska/pX"), T("t19", "pLocal"))
assert m.find_pane(pre, "t19") == "pLocal"              # exact beats suffix
assert m.find_pane(ls(T("ska/t19", "ska/pX")), "t19") == "ska/pX"
assert m.find_pane(ls(T("t5", "pP", [{"terminal": "t6"}])), "t6") == "pP"   # sub-agent -> parent
assert m.find_pane(ls(T("t5", "pP", ["t6"])), "t6") == "pP"
assert m.find_pane(bare, "t999") is None
assert m.find_pane(bare, None) is None and m.find_pane({}, "t1") is None
assert m.find_pane(ls(T("xt1", "pA")), "t1") is None    # suffix needs the slash

# Pins: one file per owner terminal, read before the shared one.
import json, tempfile
m.DIR = tempfile.mkdtemp()
assert m.sel_file() == os.path.join(m.DIR, "selection.json")
assert m.sel_file("ska/t19") == os.path.join(m.DIR, "selection-ska_t19.json")
assert m.read_sel("t3") is None and m.read_sel() is None
open(m.sel_file(), "w").write(json.dumps({"lines": [1, 1]}))
assert m.read_sel("t3") == {"lines": [1, 1]}            # no own pin: the shared one
open(m.sel_file("t3"), "w").write(json.dumps({"lines": [7, 9]}))
assert m.read_sel("t3") == {"lines": [7, 9]}            # own pin wins
assert m.read_sel("t4") == {"lines": [1, 1]} and m.read_sel() == {"lines": [1, 1]}
open(m.sel_file("t5"), "w").write("{broken")
assert m.read_sel("t5") == {"lines": [1, 1]}            # unreadable own pin falls back
assert m.open_props("/a.md") == {"file": "/a.md"}
assert m.open_props("/a.md", "t3") == {"file": "/a.md", "owner": "t3"}
assert m.open_props("/a.md", "t3", notify=True) == {"file": "/a.md", "owner": "t3", "notify": True}
assert m.open_props("/a.md", None, notify=True) == {"file": "/a.md"}   # nobody to tell
print("ok")
