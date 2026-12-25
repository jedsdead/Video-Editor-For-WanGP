"""Showrunner productions: listing, Showrunner's timing (overlaps on transitions, none on a song) and what a shot becomes."""
import json

from ve import showrunner as SR


def take(id, path, dur):
    return {"id": id, "path": path, "kind": "video", "duration_s": dur, "fps": 24, "has_audio": True}


def shot(id, dur, takes, chosen=None, trim=None, tr=None, included=True, settings=None):
    return {"id": id, "title": id.upper(), "notes": "", "duration_s": dur, "trim": trim or [0.0, None], "speed": 1.0, "sound": True,
            "transition": tr or {"type": "cut", "duration_s": 0.0}, "included": included, "takes": takes, "chosen_take": chosen,
            "generation": {"template": None, "settings": settings or {}}}


def make(tmp_path, song=None, mode="clips"):
    folder = tmp_path / "p1"
    (folder / "media").mkdir(parents=True)
    for name in ("a.mp4", "b.mp4", "b2.mp4", "ref.png", "song.mp3"):
        (folder / "media" / name).write_bytes(b"x")
    doc = {"schema": 1, "title": "Test", "revision": 4, "brief": {"kind": "free", "song": song},
           "shots": [shot("s1", 3.0, [take("t1", "media/a.mp4", 5.0)], trim=[0.5, 3.5]),
                     shot("s2", 4.0, [take("t1", "media/b.mp4", 4.0), take("t2", "media/b2.mp4", 4.0)], chosen="t1", tr={"type": "crossfade", "duration_s": 1.0}),
                     shot("s3", 2.0, [], settings={"model_type": "h3", "prompt": "Blue", "image_refs": ["media/ref.png"], "video_length": "2s"}),
                     shot("s4", 2.0, [take("t1", "media/a.mp4", 2.0)], included=False)],
           "edit": {"audio_mode": mode, "song_start_s": 1.5, "audio_tracks": [], "subtitles": [], "overlays": [], "fps": 24}}
    (folder / "production.json").write_text(json.dumps(doc))
    return tmp_path


def test_list(tmp_path):
    root = make(tmp_path)
    (tmp_path / "broken").mkdir()
    assert [(p["id"], p["shots"], p["shot"]) for p in SR.list_productions(str(root))] == [("p1", 4, 3)]


def test_overlap_on_transitions(tmp_path):
    doc = json.loads((make(tmp_path) / "p1" / "production.json").read_text())
    assert [(t["shot"], t["start_s"], t["duration_s"]) for t in SR._timeline(doc)] == [("s1", 0.0, 3.0), ("s2", 2.0, 4.0), ("s3", 6.0, 2.0)]


def test_no_overlap_on_a_song(tmp_path):
    doc = json.loads((make(tmp_path, song="media/song.mp3", mode="song") / "p1" / "production.json").read_text())
    assert [t["start_s"] for t in SR._timeline(doc)] == [0.0, 3.0, 7.0]


def test_read(tmp_path):
    root = make(tmp_path, song="media/song.mp3", mode="mix")
    r = SR.read("p1", lambda p: {"id": p.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]}, root=str(root))
    s1, s2, s3 = r["shots"]
    assert s1["take"] == {"id": "t1", "mediaId": "a.mp4", "in": 0.5, "out": 3.5, "kind": "video"}
    assert [t["mediaId"] for t in s2["takes"]] == ["b2.mp4"]
    assert s3["take"] is None and s3["prompt"] == "Blue" and [m["id"] for m in s3["refs"]] == ["ref.png"]
    assert s3["settings"] == {"model_type": "h3"}                      # no prompt, length or media: the block gives those
    assert r["song"] == {"mediaId": "song.mp3", "start": 1.5, "length": 9.0, "mix": True}
    assert set(r["media"]) == {"a.mp4", "b.mp4", "b2.mp4", "ref.png", "song.mp3"}


def test_unknown(tmp_path):
    import pytest
    root = str(make(tmp_path))
    for pid in ("../etc", "nope"):
        with pytest.raises(ValueError):
            SR.read(pid, lambda p: {"id": p}, root=root)


def test_cast_mods():
    assert SR.mod_rows({"refmod": {"mod": "eliza", "strength": 1, "sheet": True, "use_audio": True},
                        "refmod_video": {"mod": "olsen", "strength": 0.7, "use_audio": False}}) == [
        {"mod": "eliza", "strength": 1.0, "as_video": False, "use_audio": True, "send_as": "sheet"},
        {"mod": "olsen", "strength": 0.7, "as_video": True, "use_audio": False}]


def test_cast(tmp_path):
    root = make(tmp_path)
    doc_path = root / "p1" / "production.json"
    doc = json.loads(doc_path.read_text())
    doc["cast"] = [{"id": "c1", "name": "Eliza", "description": "A woman in red.", "images": ["media/ref.png", {"path": "media/ref.png"}], "voice": "media/song.mp3"},
                   {"id": "c2", "name": "Bar", "master": "media/missing.png"}]
    doc["shots"][0]["cast"] = ["c1"]
    doc_path.write_text(json.dumps(doc))
    r = SR.read("p1", lambda p: {"id": p.rsplit("/", 1)[-1]}, root=str(root))
    c1, c2 = r["cast"]
    assert (c1["desc"], [m["id"] for m in c1["pictures"]], [m["id"] for m in c1["voice"]]) == ("a woman in red.", ["ref.png"], ["song.mp3"])
    assert c2["pictures"] == [] and r["shots"][0]["cast"] == ["c1"]
