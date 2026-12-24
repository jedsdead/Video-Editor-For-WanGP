"""The Refmods Studio bridge: blocks and RefMods sent in, the editor's picks in the run's settings."""
import json
import os
import sys
import types

from ve import inbox as IB, regen as RG, studio as ST


def test_send_block_and_refmods(tmp_path, monkeypatch):
    sent = tmp_path / "editor_sends"
    sent.mkdir()
    pic, voice = sent / "mara.png", sent / "voice.wav"
    pic.write_bytes(b"x"); voice.write_bytes(b"x")
    monkeypatch.setattr(IB, "RECEIVE_DIR", str(tmp_path / "received"))
    IB.take()
    rows = [{"mod": "chars/mara", "strength": 0.9, "as_video": False, "use_audio": True}]
    value = json.dumps({"rows": rows, "compress": True, "sliding": "every window"})     # Studio's whole value
    assert IB.send_block("  ", 3) is False
    assert IB.send_block("<Picture 1> Mara turns.", 4, name="Mara", refmods=value,
                         references=[str(pic), str(sent / "gone.png")], audio=str(voice))
    pic.unlink(); voice.unlink()                     # the sender cleans up straight after: the editor kept copies
    assert IB.send_refmods(value) and IB.available()
    block, armed = IB.take()
    assert block["kind"] == "block" and block["seconds"] == 4 and block["refmods"] == rows
    assert block["refmodOptions"] == {"compress": True, "sliding": "every window"}
    assert len(block["references"]) == 1 and block["references"][0].endswith("mara.png") and os.path.isfile(block["references"][0])
    assert os.path.isfile(block["audio"][0]) and str(tmp_path / "received") in block["audio"][0]
    assert armed["refmods"] == rows and armed["refmodOptions"]["compress"] is True


def test_picks_replace_the_settings_refmods():
    settings = {"model_type": "minimax_h3_ref2va", "custom_settings": {"h3_refmod_state": json.dumps({"rows": [
        {"mod": "old/ilan", "strength": 1.0}, {"mod": "x", "strength": 1.0, "on": False}]}), "other": 1}}
    assert RG.armed_refmods(settings) == ["ilan"] and len(RG.refmod_rows(settings)) == 2
    assert RG.apply_refmod_pick(settings, None) is settings                       # not changed: the settings' own
    picked = RG.apply_refmod_pick(settings, [{"mod": "chars/mara", "strength": 0.8}])
    assert RG.armed_refmods(picked) == ["mara"] and picked["custom_settings"]["other"] == 1
    none = RG.apply_refmod_pick(settings, [])
    assert "h3_refmod_state" not in none["custom_settings"]
    # panel options: sent with the rows > the settings' own > Studio's defaults for new picks
    own = {"model_type": "m", "custom_settings": {"h3_refmod_state": {"rows": [{"mod": "a", "strength": 1}], "compress": False, "x": 1}}}
    state = json.loads(RG.apply_refmod_pick(own, [{"mod": "b", "strength": 1}], {"compress": True}, {"x": 9, "y": 2})["custom_settings"]["h3_refmod_state"])
    assert state == {"x": 1, "y": 2, "compress": True, "rows": [{"mod": "b", "strength": 1}]}


def test_library_and_rows_without_studio_api():
    lib = types.ModuleType("Fake-Studio.refmods.library_service")
    lib.list_items = lambda: [{"id": "h3:chars/mara", "model": "h3", "name": "chars/mara", "kind": "image", "usable": True}]
    lib.thumb = lambda mod_id, big=False: b"jpeg"
    sys.modules["Fake-Studio.refmods.library_service"] = lib
    try:
        assert ST.available() and ST.list_mods()[0]["id"] == "h3:chars/mara" and ST.thumb("h3:chars/mara") == b"jpeg"
        rows, options = ST.state_rows([{"id": "h3:chars/mara", "strength": 0.7}, {"id": "flux:x", "strength": 1}, {"id": "h3:y", "strength": 1, "on": False}])
        assert rows == [{"mod": "chars/mara", "strength": 0.7, "as_video": False, "use_audio": True}] and options == {}
        api = types.ModuleType("refmods_studio_api")      # Studio 1.7.1: the whole value as JSON, or None
        api.state_rows = lambda picks: json.dumps({"rows": [{"mod": "from-api", "strength": 1}], "compress": True}) if picks else None
        api.list_mods = lambda: []
        sys.modules["refmods_studio_api"] = api
        assert ST.state_rows([{"id": "h3:a"}]) == ([{"mod": "from-api", "strength": 1}], {"compress": True})
        assert ST.state_rows([]) == ([], {})
    finally:
        sys.modules.pop("Fake-Studio.refmods.library_service", None)
        sys.modules.pop("refmods_studio_api", None)


def test_copy_failure_refuses_the_block(tmp_path, monkeypatch):
    import shutil
    a, b = tmp_path / "a.png", tmp_path / "b.png"
    a.write_bytes(b"x"); b.write_bytes(b"x")
    monkeypatch.setattr(IB, "RECEIVE_DIR", str(tmp_path / "received"))
    real = shutil.copyfile
    calls = []
    def flaky(src, dst, *k, **kw):
        calls.append(src)
        if len(calls) == 2:
            raise OSError("disk full")
        return real(src, dst, *k, **kw)
    monkeypatch.setattr(shutil, "copyfile", flaky)
    IB.take()
    assert IB.keeps_copies()
    assert IB.send_block("p", references=[str(a), str(b)]) is False
    assert IB.take() == [] and not any((tmp_path / "received").rglob("*.png"))
    monkeypatch.setattr(IB, "RECEIVE_DIR", None)
    assert not IB.keeps_copies()
