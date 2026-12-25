"""The Prompt Enhancer: the mode a text-only request uses."""
import types

from ve import promptenhance as PE


def fake_wgp():
    w = types.SimpleNamespace()
    def choices(md, audio_only, image_mode, include_disabled=True, **k):
        letter = "P" if image_mode else "V"
        return [(lab, key.replace("V", "").replace("P", "")) for key, lab in md["labels"].items() if letter in key], "", None
    w.get_prompt_enhancer_choices = choices
    return w


def test_text_mode():
    w, md = fake_wgp(), {"labels": {"TV": "H3", "TIV": "H3 + images", "T1V": "dialogue", "T1P": "image prompt"}}
    assert PE.text_mode(w, md, 0) == "T"
    assert PE.text_mode(w, md, 0, "TI1") == "T1"           # the Media Generator's pick, without its image letter
    assert PE.text_mode(w, md, 1) == "T1"                  # an image model
    assert PE.text_mode(w, md, 0, "Q") == "T"


def test_clean_output():
    assert PE.clean_output("<think>hmm</think>\nHere is the prompt:\n```\n[Shot 1] A\n```") == "[Shot 1] A"
