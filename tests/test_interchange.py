"""OpenTimelineIO out and back in, and the FCP XML markers."""
from ve import interchange as IX


def project(tmp_path):
    f = tmp_path / "a.mp4"
    f.write_bytes(b"x")
    media = {"m1": {"id": "m1", "kind": "video", "name": "a.mp4", "path": str(f), "duration": 10, "has_audio": True},
             "__title__": {"id": "__title__", "kind": "title", "name": "Title", "generator": True}}
    clips = [
        {"id": "c1", "trackId": "v1", "mediaId": "m1", "start": 0, "in": 1, "out": 5, "speed": 1, "linkId": "l1", "grade": {"exposure": 0.2}},
        {"id": "c2", "trackId": "v1", "mediaId": "m1", "start": 4, "in": 2, "out": 8, "speed": 2, "reverse": True},
        {"id": "c3", "trackId": "v2", "mediaId": "__title__", "start": 1, "in": 0, "out": 3, "speed": 1, "title": {"text": "Hi"}},
        {"id": "c4", "trackId": "a1", "mediaId": "m1", "start": 0, "in": 1, "out": 5, "speed": 1, "linkId": "l1", "volume": -3},
    ]
    return {"name": "P", "settings": {"fps": 24, "width": 1280, "height": 720}, "media": media, "clips": clips,
            "tracks": [{"id": "v1", "kind": "video"}, {"id": "v2", "kind": "video"}, {"id": "a1", "kind": "audio"}],
            "transitions": [{"id": "t1", "a": "c1", "b": "c2", "type": "dissolve", "duration": 1}],
            "markers": [{"id": "k1", "t": 2.5, "name": "Beat", "color": "#ff5a5a"}]}


def test_otio_round_trip(tmp_path):
    doc, notes = IX.to_otio(project(tmp_path))
    back = IX.from_otio(doc)
    v1, v2, a1 = back["tracks"]
    assert [c["start"] for c in v1["clips"]] == [0, 4]
    rev = v1["clips"][1]
    assert rev["reverse"] and rev["speed"] == 2 and abs(rev["dur"] - 3) < 1e-6 and abs(rev["out"] - rev["in"] - 6) < 1e-6
    assert v1["clips"][0]["meta"]["grade"] == {"exposure": 0.2}
    assert v2["clips"][0]["generator"] == "title" and a1["kind"] == "audio"
    assert back["transitions"][0]["duration"] == 1 and back["markers"][0]["name"] == "Beat" and back["markers"][0]["t"] == 2.5
    assert any("generators" in n for n in notes)


def test_otio_library_reads_it(tmp_path):
    import json
    import pytest
    otio = pytest.importorskip("opentimelineio")
    doc, _ = IX.to_otio(project(tmp_path))
    t = otio.adapters.read_from_string(json.dumps(doc), "otio_json")
    assert len(list(t.find_clips())) == 4 and len(t.tracks.markers) == 1


def test_media_timecode_offset():
    rt = lambda v: {"OTIO_SCHEMA": "RationalTime.1", "rate": 24, "value": v}
    rng = lambda s, d: {"OTIO_SCHEMA": "TimeRange.1", "start_time": rt(s), "duration": rt(d)}
    doc = {"OTIO_SCHEMA": "Timeline.1", "name": "T", "tracks": {"OTIO_SCHEMA": "Stack.1", "children": [
        {"OTIO_SCHEMA": "Track.1", "kind": "Video", "children": [
            {"OTIO_SCHEMA": "Gap.1", "source_range": rng(0, 48)},
            {"OTIO_SCHEMA": "Clip.2", "name": "x", "source_range": rng(86400 + 24, 72), "active_media_reference_key": "DEFAULT_MEDIA",
             "media_references": {"DEFAULT_MEDIA": {"OTIO_SCHEMA": "ExternalReference.1", "target_url": "file:///C:/clips/x.mp4",
                                                    "available_range": rng(86400, 240)}}}]}]}}
    c = IX.from_otio(doc)["tracks"][0]["clips"][0]
    assert c["start"] == 2 and c["in"] == 1 and c["out"] == 4 and c["path"].replace("\\", "/") == "C:/clips/x.mp4"


def test_xml_markers_at_their_time(tmp_path):
    text, _ = IX.to_xmeml(project(tmp_path))
    assert "<in>60</in>" in text      # 2.5 s at 24 fps


def test_collect_includes_block_and_cast_media():
    from ve import interchange as IX
    media = {k: {"path": f"/m/{k}"} for k in ("clip", "start", "ref", "voice", "face", "castvoice", "old")}
    media["gen"] = {"path": "", "generator": True}
    project = {"media": media, "clips": [{"mediaId": "clip"}, {"mediaId": "gen", "block": {"startImage": {"mediaId": "start"}, "refs": [{"mediaId": "ref"}], "audio": [{"mediaId": "voice"}]}}],
               "timelines": [{"data": {"clips": [{"mediaId": "old"}]}}],
               "cast": [{"pictures": [{"mediaId": "face"}], "voice": [{"mediaId": "castvoice"}]}]}
    assert sorted(IX.used_media_ids(project)) == ["castvoice", "clip", "face", "old", "ref", "start", "voice"]
