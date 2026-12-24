"""File names: long names keep their extension and fit Linux's 255-byte limit."""
from ve import media as M


def test_long_name_keeps_extension():
    name = "a" * 300 + ".mp4"
    out = M.safe_file_name(name)
    assert out.endswith(".mp4")
    assert len(out.encode("utf-8")) <= 180


def test_multibyte_names_fit_in_bytes():
    out = M.safe_file_name("画" * 200 + ".png")
    assert out.endswith(".png") and len(out.encode("utf-8")) <= 180


def test_windows_forbidden_characters():
    out = M.safe_file_name('a:b*c?"d<e>f|g.mov')
    assert not set(':*?"<>|') & set(out) and out.endswith(".mov")


def test_fit_bytes():
    assert len(M.fit_bytes("é" * 100, 120).encode("utf-8")) <= 120
