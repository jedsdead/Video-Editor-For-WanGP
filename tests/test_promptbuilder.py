"""Prompt Builder's saved subjects as cast members."""
import json

from ve import promptbuilder as PB


def test_subjects(tmp_path, monkeypatch):
    folder = tmp_path / "loras" / "h3_prompt_builder" / "subjects"
    folder.mkdir(parents=True)
    (folder / "Eliza.json").write_text(json.dumps({"kind": "subject", "name": "Eliza", "subject": {
        "kind": "Character", "name": "Eliza", "gender": "woman", "age": "40", "ethnicity": "white", "build": "slim",
        "haircolor": "auburn", "clothing": "a black dress"}}))
    (folder / "broken.json").write_text("{")
    monkeypatch.setattr(PB, "folder", lambda: str(folder))
    listed = PB.list_subjects()
    assert [s["name"] for s in listed["subjects"]] == ["Eliza"]
    m = PB.load("Eliza.json")
    assert m["desc"] == "a 40-year-old white woman with a slim build and auburn hair, wearing a black dress"
    assert m["source"]["kind"] == "promptbuilder" and m["pictures"] == []
