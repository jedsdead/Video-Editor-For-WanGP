"""Auto-locate: missing files found by name around where they were and beside the project's other files."""
import os

from ve import autolocate as AL


def test_finds_moved_files(tmp_path):
    old = tmp_path / "proj" / "shots"
    new = tmp_path / "proj" / "shots_v2" / "day1"
    other = tmp_path / "elsewhere" / "music"
    for d in (new, other):
        d.mkdir(parents=True)
    (new / "Shot 1.MP4").write_bytes(b"x" * 10)
    (other / "song.mp3").write_bytes(b"y")
    (other / "present.wav").write_bytes(b"z")
    roots = AL.candidate_roots([str(old / "shot 1.mp4"), str(old / "song.mp3")], [str(other / "present.wav")])
    found = AL.search({"shot 1.mp4", "song.mp3", "nowhere.png"}, roots)
    assert found["shot 1.mp4"] == [str(new / "Shot 1.MP4")]                 # around where it was (any case)
    assert found["song.mp3"] == [str(other / "song.mp3")]                   # beside the project's other files
    assert found["nowhere.png"] == []


def test_best_of_several(tmp_path):
    a, b = tmp_path / "a" / "clip.mp4", tmp_path / "b" / "clip.mp4"
    for p, n in ((a, 5), (b, 9)):
        p.parent.mkdir()
        p.write_bytes(b"x" * n)
    assert AL.best([str(a), str(b)], {"size": 9}, None) == str(b)
    durations = {str(a): 3.0, str(b): 8.0}
    assert AL.best([str(a), str(b)], {"duration": 7.5}, lambda p: {"duration": durations[p]}) == str(b)
    assert AL.best([str(a)], {}, None) == str(a)


def test_time_limit(tmp_path):
    (tmp_path / "deep").mkdir()
    assert AL.search({"x.mp4"}, [str(tmp_path)], seconds=0) == {"x.mp4": []}
