"""The shared cast library: saving copies a member's files, loading registers them again."""
from ve import castlib as CL


def test_save_load_delete(tmp_path):
    src = tmp_path / "src"; src.mkdir()
    (src / "mara.png").write_bytes(b"png"); (src / "voice.wav").write_bytes(b"wav"); (src / "clip.mp4").write_bytes(b"mp4")
    frames = []
    def extract(path, t, out):
        frames.append((path, t)); open(out, "wb").write(b"frame"); return out
    lib = CL.CastLibrary(str(tmp_path / "cast"), extract)
    items = {"p": {"id": "p", "kind": "image", "path": str(src / "mara.png"), "name": "mara.png"},
             "v": {"id": "v", "kind": "audio", "path": str(src / "voice.wav"), "name": "voice.wav"},
             "c": {"id": "c", "kind": "video", "path": str(src / "clip.mp4"), "name": "clip.mp4"}}
    member = {"name": "Mara", "desc": "silver hair", "pictures": [{"mediaId": "p", "t": 0}, {"mediaId": "c", "t": 2.5}, {"mediaId": "gone"}],
              "voice": [{"mediaId": "v"}], "refmods": [{"mod": "chars/mara", "strength": 0.9}]}
    saved = lib.save(member, items)
    assert frames == [(str(src / "clip.mp4"), 2.5)]          # a video's frame is saved as a picture
    [entry] = lib.list()
    assert (entry["name"], entry["pictures"], entry["voice"], entry["refmods"]) == ("Mara", 2, 1, 1)
    lib.save({**member, "desc": "newer"}, items)              # the same name replaces it
    assert [e["desc"] for e in lib.list()] == ["newer"]
    mid = lib.list()[0]["id"]
    got = lib.load(mid, lambda p: {"id": p.rsplit("/", 1)[-1], "name": p.rsplit("/", 1)[-1]})
    assert got["member"]["source"] == {"kind": "library", "id": mid}
    assert [r["mediaId"].split("_", 1)[1] for r in got["member"]["pictures"]] == ["mara.png", "clip.png"]
    assert got["member"]["refmods"] == [{"mod": "chars/mara", "strength": 0.9}]
    lib.delete(mid)
    assert lib.list() == []
    assert saved["name"] == "Mara"
