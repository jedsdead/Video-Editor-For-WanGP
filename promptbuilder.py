"""Prompt Builder's saved subjects (Refmods Studio's H3 Prompt Builder): read so they can join a project's cast.

They live in <WanGP>/loras/h3_prompt_builder/subjects/<name>.json ({"kind": "subject", "subject": {...}}): a character's
creator fields (gender, age, ethnicity, height, build, hair, eyes, clothing, details, accent) or a location / prop /
style. They hold no pictures or voice (those belong to each prompt), so a member made from one has a description only.
The description is written by Prompt Builder's own describe() when Studio is loaded, so it reads the same as there."""

import json
import os
import re
import sys

from . import showrunner as SR


def folder():
    return os.path.join(SR._wangp_root(), "loras", "h3_prompt_builder", "subjects")


def _core():
    for name, module in list(sys.modules.items()):
        if module is not None and name.endswith("studio_core") and callable(getattr(module, "describe", None)):
            return module
    return None


def _s(v):
    return str(v or "").strip()


def describe(subject):
    """One phrase for the subject (Prompt Builder's own when it's loaded)."""
    core = _core()
    if core is not None:
        try:
            return _s(core.describe(subject))
        except Exception:                                   # noqa: BLE001
            pass
    kind = subject.get("kind") or "Character"
    details = _s(subject.get("details")).rstrip(".")
    if kind != "Character":
        return details
    gender = _s(subject.get("gender")) or "person"
    head = " ".join(x for x in (_s(subject.get("height")), f"{subject['age']}-year-old" if _s(subject.get("age")).isdigit() else _s(subject.get("age")),
                                _s(subject.get("ethnicity")), gender) if x)
    withs = []
    if _s(subject.get("build")):
        withs.append(f"a {_s(subject['build'])} build" if "build" not in _s(subject["build"]).lower() else _s(subject["build"]))
    hair = " ".join(x for x in (_s(subject.get("hairstyle")), _s(subject.get("haircolor"))) if x)
    if hair:
        withs.append(hair if hair.lower().endswith("hair") else f"{hair} hair")
    if _s(subject.get("eyecolor")):
        eyes = _s(subject["eyecolor"])
        withs.append(eyes if eyes.lower().endswith("eyes") else f"{eyes} eyes")
    text = f"{'an' if head[:1].lower() in 'aeiou' else 'a'} {head}"
    if withs:
        text += " with " + (", ".join(withs[:-1]) + " and " + withs[-1] if len(withs) > 1 else withs[0])
    if _s(subject.get("clothing")):
        text += f", wearing {_s(subject['clothing'])}"
    if details:
        text += f", {details}"
    return text


def _read(path):
    with open(path, "r", encoding="utf-8") as handle:
        data = json.load(handle)
    subject = data.get("subject") if isinstance(data.get("subject"), dict) else data
    if not isinstance(subject, dict):
        raise ValueError("not a saved subject")
    return data, subject


def list_subjects():
    root = folder()
    out = []
    if not os.path.isdir(root):
        return {"available": False, "folder": root, "subjects": out}
    for f in sorted(os.listdir(root), key=str.lower):
        if not f.lower().endswith(".json"):
            continue
        try:
            data, subject = _read(os.path.join(root, f))
        except (OSError, ValueError):
            continue
        name = _s(subject.get("name")) or _s(data.get("name")) or os.path.splitext(f)[0]
        out.append({"file": f, "name": name, "kind": subject.get("kind") or "Character", "desc": describe(subject), "saved": data.get("saved")})
    return {"available": True, "folder": root, "subjects": out}


def load(file):
    if not re.fullmatch(r"[^/\\]+\.json", str(file or "")) or file.startswith("."):
        raise ValueError("Unknown subject")
    path = os.path.join(folder(), file)
    if not os.path.isfile(path):
        raise ValueError("That subject isn't in Prompt Builder any more")
    data, subject = _read(path)
    name = _s(subject.get("name")) or _s(data.get("name")) or os.path.splitext(file)[0]
    return {"name": name, "desc": describe(subject), "pictures": [], "voice": [],
            "source": {"kind": "promptbuilder", "file": file, "title": name}, "pb": subject}
