"""Files sent to the editor from other plugins and WanGP's right-click menu."""
import os

from ve import inbox as IB


def test_url_to_path(tmp_path):
    f = tmp_path / "clip one.mp4"
    f.write_bytes(b"x")
    assert IB.path_from_url(f"http://127.0.0.1:7860/gradio_api/file={f.as_posix().replace(' ', '%20')}") == os.path.normpath(str(f))
    assert IB.path_from_url(f"/file={f}") == os.path.normpath(str(f))
    assert IB.path_from_url("blob:http://x/123") is None
    assert IB.path_from_url("http://elsewhere.example/a.mp4") is None
    (tmp_path / "notes.txt").write_text("x")
    assert IB.path_from_url(f"/gradio_api/file={tmp_path / 'notes.txt'}") is None


def test_queue_and_state(tmp_path):
    a, b = tmp_path / "a.png", tmp_path / "b.wav"
    a.write_bytes(b"x"); b.write_bytes(b"x")
    IB.take()
    assert IB.enqueue([str(a), str(tmp_path / "missing.mp4")], place="timeline") == 1
    state = {IB.STATE_KEY: [str(b)]}
    assert IB.drain_state(state) == 1 and state[IB.STATE_KEY] == []
    items = IB.take()
    assert [(os.path.basename(i["path"]), i["place"]) for i in items] == [("a.png", "timeline"), ("b.wav", "bin")]
    assert IB.take() == []
