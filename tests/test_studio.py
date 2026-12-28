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


def test_file_mods_and_rows(tmp_path):
    import json as _json, struct
    from ve import studio as ST
    def mod(path, meta):
        head = _json.dumps({"__metadata__": {"refmod_meta": _json.dumps(meta)}}).encode()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(struct.pack("<Q", len(head)) + head)
    mod(tmp_path / "chars" / "Mara.safetensors", {"kind": "image", "latent_t": 1, "tags": ["3 img, 0 vid", "with soundtrack"], "description": "Mara"})
    mod(tmp_path / "Walk.safetensors", {"kind": "video", "latent_t": 9, "tags": ["0 img, 1 vid"]})
    (tmp_path / "broken.safetensors").write_bytes(b"xx")
    got = {m["name"]: m for m in ST.file_mods(str(tmp_path))}
    assert (got["chars/Mara"]["kind"], got["chars/Mara"]["pictures"], got["chars/Mara"]["has_audio"]) == ("image", 3, True)
    assert got["Walk"]["kind"] == "video" and got["Walk"]["has_audio"] is False
    assert "broken" in got                                     # listed, with what can be told
    assert ST.pick_row({"id": "h3:chars/Mara", "strength": 0.8, "send_as": "group", "influence_pct": 70, "label": 2, "audio_label": 1, "use_audio": False, "clean": True}) == \
        {"mod": "chars/Mara", "strength": 0.8, "as_video": False, "use_audio": False, "send_as": "group", "label": 2, "influence_pct": 70, "clean": True}
    assert ST.pick_row({"id": "flux:style"}) is None
    assert ST.pick_row({"mod": "Walk", "as_video": True})["as_video"] is True


def test_send_block_with_cast(tmp_path, monkeypatch):
    sent = tmp_path / "sends"; sent.mkdir()
    a, b, v = sent / "a.png", sent / "b.png", sent / "v.wav"
    for f in (a, b, v):
        f.write_bytes(b"x")
    monkeypatch.setattr(IB, "RECEIVE_DIR", str(tmp_path / "received"))
    IB.take()
    assert IB.CAST_VERSION >= 1
    rows = json.dumps({"rows": [{"mod": "m1", "strength": 1}, {"mod": "m2", "strength": 1}]})
    assert IB.send_block("p", 3, refmods=rows, references=[str(a), str(sent / "gone.png"), str(b)], audio=[str(v)],
                         cast=[{"name": "Ilan", "pictures": [2]}, {"name": "Mara", "kind": "Robot", "pictures": [0, 1, 9], "voice": [0], "refmods": [1, 5]},
                               {"name": " "}, "junk"], future_option=True)
    [item] = IB.take()
    assert [os.path.basename(p) for p in item["references"]] == ["a.png", "b.png"]
    ilan, mara = item["cast"]
    assert ilan["pictures"] == [1]                       # b.png, now second (the missing one was left out)
    assert (mara["kind"], mara["pictures"], mara["voice"], mara["refmods"]) == ("Character", [0], [0], [1])


def _fake_api(version, mods, monkeypatch):
    import types, sys
    calls = []
    api = types.ModuleType("refmods_studio_api")
    api.version = version
    api.list_mods = lambda: [dict(m) for m in mods]
    def state_rows(picks):
        calls.append([dict(p) for p in picks])
        return json.dumps({"rows": [{"mod": p["id"].split(":", 1)[1], **{k: v for k, v in p.items() if k not in ("id", "on")}} for p in picks]})
    api.state_rows = state_rows
    if version >= 2:
        api.cast = lambda value, settings=None: calls.append(("cast", value, settings)) or {"subject_definitions": "<Subject 1> is Karina.", "subjects": 1}
    monkeypatch.setitem(sys.modules, "refmods_studio_api", api)
    return calls


def test_saved_mod_settings_v2(monkeypatch):
    from ve import studio as ST
    mods = [{"id": "h3:karina", "name": "karina", "kind": "image", "defaults": {"send_as": "sheet", "strength": 0.8}},
            {"id": "h3:walk", "name": "walk", "kind": "video", "defaults": None},
            {"id": "h3:dance", "name": "dance", "kind": "video", "defaults": {"send_as": "pictures"}}]
    calls = _fake_api(2, mods, monkeypatch)
    ST.state_rows([{"id": "h3:karina", "on": True}, {"id": "h3:walk", "on": True}, {"id": "h3:dance", "on": True}])
    karina, walk, dance = calls[-1]
    assert "strength" not in karina and "send_as" not in karina      # Studio fills them from the mod's saved settings
    assert walk["send_as"] == "video"                                 # a video mod with nothing saved: as a video
    assert "send_as" not in dance                                     # what's saved for it wins
    assert ST.cast_sections([{"mod": "karina"}], {"image_refs": ["a"]})["subjects"] == 1
    assert calls[-1][2] == {"image_refs": ["a"]}
    assert ST.cast_sections([{"mod": "karina", "on": False}]) is None


def test_v1_and_no_cast(monkeypatch):
    from ve import studio as ST
    calls = _fake_api(1, [{"id": "h3:walk", "name": "walk", "kind": "video"}], monkeypatch)
    ST.state_rows([{"id": "h3:walk", "on": True}])
    assert calls[-1][0]["strength"] == 1.0 and calls[-1][0]["send_as"] == "video"
    assert ST.cast_sections([{"mod": "walk"}]) is None                # version 1 has no cast()


def test_packs_v3(monkeypatch):
    from ve import studio as ST
    _fake_api(2, [], monkeypatch)
    assert ST.packs() == []                                         # version 2 has no packs()
    import sys
    api = sys.modules["refmods_studio_api"]
    api.version = 3
    api.packs = lambda: [{"name": "Mara", "kind": "character", "state_value": json.dumps({"rows": [{"mod": "face"}], "compress": True})}, {"kind": "mixed"}]
    [pack] = ST.packs()
    assert ST.pack_state(pack) == ([{"mod": "face"}], {"compress": True})
    assert ST.pack_state({"state_value": None}) == ([], {})
