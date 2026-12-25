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


def test_image_text_mode():
    w, md = fake_wgp(), {"labels": {"TV": "H3", "TIV": "H3 + images", "T1V": "dialogue", "T1P": "image prompt"}}
    assert PE.image_text_mode(w, md, 0) == "TI"
    assert PE.image_text_mode(w, md, 1) is None          # the image model here has no picture-reading mode


def test_mod_frames(tmp_path):
    import json as _json, struct
    from ve import studio as ST
    frames = [b"\x89PNG-one", b"\x89PNG-two"]
    head, data, off = {"__metadata__": {}}, b"", 0
    for i, f in enumerate(frames):
        head[f"enc_{i}"] = {"dtype": "U8", "shape": [len(f)], "data_offsets": [off, off + len(f)]}; data += f; off += len(f)
    h = _json.dumps(head).encode()
    (tmp_path / "Mara.safetensors").write_bytes(struct.pack("<Q", len(h)) + h + data)
    assert ST.mod_frames("Mara", 4, root=str(tmp_path)) == frames
    assert ST.mod_frames("Mara", 1, root=str(tmp_path)) == frames[:1]
    assert ST.mod_frames("missing", 4, root=str(tmp_path)) == []
