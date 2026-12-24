"""Send to the Video Generator: the settings WanGP's form is refilled from."""
import pytest

from ve import sendgen as G

H3 = {"fps": 24, "image_prompt_types_allowed": "TSEVL", "end_frames_always_enabled": True,
      "image_ref_choices": {"choices": [("None", ""), ("KI", "KI"), ("I", "I"), ("Inject", "FI")], "letters_filter": "KFI"}}
T2V = {"image_prompt_types_allowed": "T"}


def test_start_image_replaces_source_modes():
    s = {"image_prompt_type": "VE"}
    G.apply(s, H3, "start", "/x/a.png")
    assert s["image_prompt_type"] == "SE" and s["image_start"] == ["/x/a.png"]


def test_source_video():
    s = {"image_prompt_type": "S"}
    G.apply(s, H3, "source", "/x/a.mp4")
    assert s["image_prompt_type"] == "V" and s["video_source"] == "/x/a.mp4"


def test_injected_frames_go_before_reference_images():
    s = {"video_prompt_type": "KI", "image_refs": ["ref.png"], "frames_positions": ""}
    G.apply(s, H3, "inject", "/x/f1.png", 9)
    assert s["video_prompt_type"] == "FI" and s["image_refs"] == ["/x/f1.png", "ref.png"] and s["frames_positions"] == "9"
    G.apply(s, H3, "inject", "/x/f2.png", "L")
    assert s["image_refs"] == ["/x/f1.png", "/x/f2.png", "ref.png"] and s["frames_positions"] == "9 L"


def test_model_that_cannot_take_it():
    with pytest.raises(ValueError):
        G.apply({}, T2V, "start", "/x/a.png")
    assert G.capabilities(T2V) == {"start": False, "end": False, "source": False, "inject": False}
    assert G.capabilities(H3) == {"start": True, "end": True, "source": True, "inject": True}
