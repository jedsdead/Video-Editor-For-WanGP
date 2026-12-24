"""Generation presets: a snapshot of the Media Generator's settings with its pictures, used whatever WanGP shows later."""
import pytest

from ve import presets as PR


def test_save_and_use(tmp_path):
    ref = tmp_path / "mara.png"
    ref.write_bytes(b"\x89PNG fake")
    voice = tmp_path / "voice.wav"
    voice.write_bytes(b"RIFF fake")
    store = PR.Presets(str(tmp_path / "presets"))
    current = {"model_type": "minimax_h3_ref2va", "num_inference_steps": 8, "prompt": "p", "image_refs": [[str(ref), "caption"]],
               "audio_prompt_type": "A", "audio_guide": str(voice), "video_prompt_type": "KI", "image_start": ["/tmp/x.png"], "video_source": "/tmp/x.mp4",
               "state": {"x": 1}, "_captured_at": 1.0, "activated_loras": ["a.safetensors"], "unpicklable": object(),
               "custom_settings": {"h3_refmod_state": [["mara", 1.0]], "other": 1}}
    p = store.save("Night", current, model_name="H3")
    assert p["summary"]["refs"] == 0 and p["summary"]["audio"] == 0 and p["summary"]["loras"] == ["a.safetensors"]
    s = store.settings(p["id"])
    assert s["model_type"] == "minimax_h3_ref2va" and s["num_inference_steps"] == 8
    assert "image_start" not in s and "video_source" not in s and "state" not in s and "_captured_at" not in s and s.get("unpicklable") is None
    assert s["custom_settings"] == {"other": 1}          # RefMods aren't part of a preset
    # references aren't part of a preset: no pictures, no voice samples, nothing asking for them
    assert s["image_refs"] is None and "audio_guide" not in s
    assert "I" not in s["video_prompt_type"] and not set("ABD") & set(s["audio_prompt_type"])
    store.rename(p["id"], "Night 2")
    assert [x["name"] for x in store.list()] == ["Night 2"]
    store.delete(p["id"])
    assert store.list() == []


def test_needs_settings(tmp_path):
    store = PR.Presets(str(tmp_path))
    with pytest.raises(ValueError):
        store.save("x", {})
    with pytest.raises(ValueError):
        store.settings("../../etc")
