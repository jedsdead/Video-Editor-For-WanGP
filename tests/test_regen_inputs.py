"""Regenerating a clip keeps what it was made with (references, voice, RefMods), whatever the settings' source."""
import json

from ve import regen as RG


def service(meta):
    svc = RG.RegenService.__new__(RG.RegenService)
    svc._meta = lambda item: dict(meta)
    svc._with_embedded_refs = lambda m, item: {**m, "image_refs": ["/refs/mara.png"]} if not m.get("image_refs") else m
    return svc


def test_carry_clip_inputs():
    rows = {"rows": [{"mod": "chars/mara", "strength": 0.9, "send_as": "sheet"}]}
    meta = {"model_type": "h3", "video_prompt_type": "KI", "audio_prompt_type": "A", "audio_guide": "/voice.wav",
            "custom_settings": {RG.REFMOD_SETTING: json.dumps(rows)}}
    preset = {"model_type": "h3", "num_inference_steps": 6, "video_prompt_type": "K", "audio_prompt_type": ""}
    svc = service(meta)
    out, carried = svc._carry_clip_inputs(preset, {"id": "x"}, False, "p1")
    assert carried
    assert out["image_refs"] == ["/refs/mara.png"] and "I" in out["video_prompt_type"]
    assert out["audio_guide"] == "/voice.wav" and "A" in out["audio_prompt_type"]
    assert RG.refmod_rows(out)[0]["mod"] == "chars/mara"
    assert out["num_inference_steps"] == 6                      # the preset's own settings stay
    # the clip's own settings: nothing to carry (they already have it)
    assert svc._carry_clip_inputs(preset, {"id": "x"}, False, None) == (preset, False)
    # a kept soundtrack is the clip's own sound, not a reference
    svc = service({**meta, "audio_prompt_type": "AS"})
    out, _ = svc._carry_clip_inputs(preset, {"id": "x"}, True, None)
    assert "audio_guide" not in out
