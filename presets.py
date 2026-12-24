"""Generation presets: snapshots of the Media Generator's settings (model, steps, guidance, LoRAs, size...) saved in the
editor, so a generation can use them whatever the Media Generator shows later. References (pictures, voice / audio
samples) and RefMods aren't part of a preset: they're chosen per shot.

Each preset is a folder under <data>/presets/<id>/ with its preset.json. Shared by every project."""

import copy
import json
import os
import re
import shutil
import threading
import time
import uuid

from . import media as M

# inputs that belong to one run, not to a preset (the editor sets its own for each generation)
RUN_ONLY = {"image_start", "image_end", "video_source", "video_guide", "video_guide2", "video_guide3", "video_mask",
            "image_guide", "image_mask", "keep_frames_video_source", "frames_positions", "state", "client_id", "plugin_data",
            "output_filename", "type", "generation_time", "creation_date", "creation_timestamp", "model_filename",
            "config", "extra_info", "window_no", "output_role"}
AUDIO_KEYS = (("A", "audio_guide"), ("B", "audio_guide2"), ("D", "audio_guide3"))

_lock = threading.Lock()


def _json_safe(value):
    """The value if it survives JSON, else None (pictures and arrays are saved as files separately)."""
    try:
        json.dumps(value)
        return copy.deepcopy(value)
    except (TypeError, ValueError):
        return None


class Presets:
    def __init__(self, root):
        self.root = root
        os.makedirs(root, exist_ok=True)

    def _dir(self, pid):
        if not re.fullmatch(r"[a-f0-9]{12}", str(pid or "")):
            raise ValueError("Unknown preset")
        return os.path.join(self.root, pid)

    def _read(self, pid):
        with open(os.path.join(self._dir(pid), "preset.json"), "r", encoding="utf-8") as handle:
            return json.load(handle)

    def _write(self, pid, data):
        path = os.path.join(self._dir(pid), "preset.json")
        with open(path + ".part", "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=1)
        os.replace(path + ".part", path)

    def public(self, data):
        s = data.get("settings") or {}
        loras = [os.path.basename(str(x)) for x in s.get("activated_loras") or []]
        refmods = [r[0] for r in ((s.get("custom_settings") or {}).get("h3_refmod_state") or []) if isinstance(r, (list, tuple)) and r and (len(r) < 9 or r[-1])]
        return {"id": data["id"], "name": data["name"], "created": data.get("created"), "modelType": s.get("model_type"),
                "model": data.get("model_name") or s.get("model_type"),
                "summary": {"steps": s.get("num_inference_steps"), "resolution": s.get("resolution"), "loras": loras,
                            "refmods": refmods, "refs": len(data.get("refs") or []), "audio": len(data.get("audio") or {}),
                            "seed": s.get("seed")}}

    def list(self):
        out = []
        for pid in sorted(os.listdir(self.root)):
            try:
                out.append(self.public(self._read(pid)))
            except (OSError, ValueError, KeyError):
                continue
        out.sort(key=lambda p: (p["name"] or "").lower())
        return out

    def save(self, name, settings, model_name=None, replace_id=None):
        """A new preset (or replace_id overwritten) from a settings dict as WanGP collects it (with its media)."""
        from . import regen as RG
        name = (name or "").strip()
        if not name:
            raise ValueError("Give the preset a name")
        if not settings or not settings.get("model_type"):
            raise ValueError("No Media Generator settings yet: open the Video Generator tab, then come back to the Video Editor")
        with _lock:
            pid = replace_id or uuid.uuid4().hex[:12]
            folder = self._dir(pid)
            if replace_id and os.path.isdir(folder):
                shutil.rmtree(folder)
            os.makedirs(folder, exist_ok=True)
            clean = {}
            for key, value in settings.items():
                if key.startswith("_") or key in RUN_ONLY or key == "image_refs" or key in dict(AUDIO_KEYS).values():
                    continue
                safe = _json_safe(value)
                if safe is not None or value is None:
                    clean[key] = safe
            # no references: reference pictures and voice / audio samples are chosen per shot, like RefMods
            clean["video_prompt_type"] = str(clean.get("video_prompt_type") or "").replace("I", "")
            clean["audio_prompt_type"] = "".join(ch for ch in str(clean.get("audio_prompt_type") or "") if ch not in "ABD")
            refs, audio = [], {}
            # RefMods aren't part of a preset: they're chosen per shot (Refmods Studio, or the editor's own picks)
            custom = clean.get("custom_settings")
            if isinstance(custom, dict):
                clean["custom_settings"] = {k: v for k, v in custom.items() if "refmod" not in k.lower()}
            data = {"id": pid, "name": name, "created": time.time(), "model_name": model_name, "settings": clean, "refs": refs, "audio": audio}
            self._write(pid, data)
            return self.public(data)

    def settings(self, pid):
        """The preset's settings as a run starts from them: its pictures and audio as file paths WanGP can read."""
        data = self._read(pid)
        out = copy.deepcopy(data.get("settings") or {})
        # references are never part of a preset (older presets kept some: they're left out)
        out["image_refs"] = None
        out["video_prompt_type"] = str(out.get("video_prompt_type") or "").replace("I", "")
        out["audio_prompt_type"] = "".join(ch for ch in str(out.get("audio_prompt_type") or "") if ch not in "ABD")
        for key in dict(AUDIO_KEYS).values():
            out.pop(key, None)
        custom = out.get("custom_settings")
        if isinstance(custom, dict):
            out["custom_settings"] = {k: v for k, v in custom.items() if "refmod" not in k.lower()}
        return out

    def rename(self, pid, name):
        name = (name or "").strip()
        if not name:
            raise ValueError("Give the preset a name")
        with _lock:
            data = self._read(pid)
            data["name"] = name
            self._write(pid, data)
            return self.public(data)

    def delete(self, pid):
        with _lock:
            folder = self._dir(pid)
            if os.path.isdir(folder):
                shutil.rmtree(folder)

    def name_of(self, pid):
        try:
            return self._read(pid)["name"]
        except (OSError, ValueError, KeyError):
            return None
