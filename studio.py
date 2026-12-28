"""Bridge to Refmods Studio (and the RefMod plugins it builds on), which run in the same process as the editor.

The editor only picks existing RefMods; making them and the Prompt Builder stay in Studio. It talks to Studio through
`refmods_studio_api` when Studio provides it (a small stable module: list_mods, thumb, state_rows, version), and until
then through Studio's own library module. Without Studio, the mod files of a RefMod plugin (Refmods For Wan GP and its
forks keep them in <WanGP>/loras/refmods_plugin/minimax_h3) are listed from their own metadata, and rows are written
in the same format: each plugin uses the per-mod options it understands."""

import json
import re
import os
import struct
import sys

# Per-mod options a row can carry (as Refmods Studio's Arm page names them)
SEND_AS = ("pictures", "sheet", "video", "group")


def _api():
    return sys.modules.get("refmods_studio_api")


def api_version():
    """refmods_studio_api's version: 2 (Studio 1.9) has cast() and each mod's saved settings, 3 (1.9.1) packs(); 0
    without it."""
    api = _api()
    return int(getattr(api, "version", 1) or 1) if api is not None else 0


def _library():
    """Studio's library module, whatever its plugin folder is called (it's loaded as <folder>.refmods.library_service)."""
    for name, module in list(sys.modules.items()):
        if module is not None and name.endswith(".refmods.library_service") and hasattr(module, "list_items"):
            return module
    return None


def files_root():
    return os.path.join(os.getcwd(), "loras", "refmods_plugin", "minimax_h3")


def _file_meta(path):
    """A mod file's own metadata (the RefMod plugin's "refmod_meta" in the safetensors header), or {}."""
    try:
        with open(path, "rb") as handle:
            size = struct.unpack("<Q", handle.read(8))[0]
            if size > 50_000_000:
                return {}
            head = json.loads(handle.read(size))
        meta = (head.get("__metadata__") or {}).get("refmod_meta")
        return json.loads(meta) if isinstance(meta, str) else {}
    except (OSError, ValueError, struct.error):
        pass
    try:
        with open(os.path.splitext(path)[0] + ".json", "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return {}


def mod_frames(name, limit=4, root=None):
    """The pictures a mod file keeps for the text encoder ("enc_0", "enc_1"…: encoded images), as image bytes."""
    root = root or files_root()
    path = os.path.join(root, *str(name).replace("\\", "/").split("/")) + ".safetensors"
    try:
        with open(path, "rb") as handle:
            size = struct.unpack("<Q", handle.read(8))[0]
            if size > 50_000_000:
                return []
            head = json.loads(handle.read(size))
            keys = sorted((k for k in head if re.fullmatch(r"enc_\d+", k)), key=lambda k: int(k[4:]))
            out = []
            for k in keys[:max(0, int(limit))]:
                a, b = head[k]["data_offsets"]
                handle.seek(8 + size + a)
                out.append(handle.read(b - a))
            return out
    except (OSError, ValueError, KeyError, struct.error):
        return []


def file_mods(root=None):
    """The RefMod plugin's mods, as list_mods() gives Studio's."""
    root = root or files_root()
    out = []
    if not os.path.isdir(root):
        return out
    for folder, _dirs, files in os.walk(root):
        for f in files:
            if not f.endswith(".safetensors"):
                continue
            rel = os.path.relpath(os.path.join(folder, f), root).replace("\\", "/")[:-len(".safetensors")]
            meta = _file_meta(os.path.join(folder, f))
            kind = meta.get("kind") or "image"
            frames = int(meta.get("latent_t") or 1)
            tags = " ".join(str(t) for t in meta.get("tags") or [])
            pictures = None
            m = re.match(r"(\d+) img", tags)
            if m:
                pictures = int(m.group(1))
            length = "audio" if kind == "audio" else "video" if kind == "video" else (f"{pictures} picture{'s' if pictures != 1 else ''}" if pictures else "pictures")
            out.append({"id": f"h3:{rel}", "model": "h3", "name": rel, "folder": os.path.dirname(rel), "leaf": os.path.basename(rel),
                        "kind": kind, "length": length, "pictures": pictures, "frames": frames,
                        "has_audio": "soundtrack" in tags or kind == "audio", "description": meta.get("description") or "",
                        "concept": meta.get("concept_type") or "", "packs": [], "usable": True})
    return sorted(out, key=lambda x: x["name"].lower())


def studio():
    return _api() is not None or _library() is not None


def available():
    return studio() or bool(file_mods())


def list_mods():
    """[{id, model, name, folder, kind, length, has_audio, description, concept, packs}] or [] without Studio."""
    api = _api()
    if not studio():
        return file_mods()
    try:
        items = api.list_mods() if api is not None else (_library().list_items() if _library() is not None else [])
    except Exception as error:
        print(f"[Video Editor] Couldn't read the RefMods library: {error!r}")
        return []
    keep = ("id", "model", "name", "folder", "leaf", "kind", "length", "has_audio", "description", "concept", "packs", "usable",
            "cast", "defaults")       # (cast, defaults: API version 2)
    return [{k: it.get(k) for k in keep} for it in items or [] if isinstance(it, dict) and it.get("id")]


def thumb(mod_id, big=False):
    """JPEG bytes of a mod's preview, or None."""
    api = _api()
    if not studio():
        model, _, name = str(mod_id).partition(":")
        frames = mod_frames(name, 1) if model == "h3" else []
        return _small_jpeg(frames[0], 512 if big else 160) if frames else None
    try:
        data = api.thumb(mod_id, big) if api is not None else (_library().thumb(mod_id, big) if _library() is not None else None)
    except Exception:
        return None
    if isinstance(data, str):
        try:
            with open(data, "rb") as handle:
                return handle.read()
        except OSError:
            return None
    return data


def _small_jpeg(data, edge):
    try:
        import io
        from PIL import Image
        im = Image.open(io.BytesIO(data)).convert("RGB")
        im.thumbnail((edge, edge))
        out = io.BytesIO()
        im.save(out, "JPEG", quality=85)
        return out.getvalue()
    except Exception:
        return None


def mod_pictures(name, limit=4):
    """A mod's pictures as PIL images (from the file itself, else Studio's preview), for the prompt enhancer."""
    import io
    from PIL import Image
    frames = mod_frames(name, limit)
    if not frames and studio():
        data = thumb(f"h3:{name}", True)
        frames = [data] if data else []
    out = []
    for f in frames:
        try:
            out.append(Image.open(io.BytesIO(f)).convert("RGB"))
        except Exception:
            pass
    return out


def state_rows(picks):
    """(rows, options) for the editor's picks [{id, strength, on, ...}]: Refmods Studio's own builder when it has one
    (it returns the whole h3_refmod_state value: the rows and the panel's default options), else the basic row its
    picker writes and no options."""
    import json
    api = _api()
    picks = [dict(p) for p in picks or [] if isinstance(p, dict)]
    # Studio 1.9+ fills what a pick leaves out from the mod's saved settings; before it (and without Studio) the rest
    # is sent at full strength. A video mod is sent as a video unless its saved settings say otherwise.
    v2, info = api_version() >= 2, None
    for p in picks:
        if p.get("send_as") is None and p.get("as_video") is None:
            if info is None:
                info = {m["id"]: m for m in list_mods()}
            mod = info.get(p.get("id")) or {}
            if mod.get("kind") == "video" and not (v2 and (mod.get("defaults") or {}).get("send_as")):
                p["send_as"], p["as_video"] = "video", True
        if p.get("strength") is None and not v2:
            p["strength"] = 1.0
    if api is not None and hasattr(api, "state_rows"):
        value = api.state_rows(picks)
        if value is None:
            return [], {}
        if isinstance(value, str):
            value = json.loads(value)
        if isinstance(value, list):
            return list(value), {}
        return list(value.get("rows") or []), {k: v for k, v in value.items() if k != "rows"}
    rows = [r for r in (pick_row(p) for p in picks or []) if r]
    return rows, {}


def pick_row(pick):
    """One row from a pick, with the per-mod options it carries (Refmods Studio's own rules, for when it isn't here)."""
    if not isinstance(pick, dict):
        return None
    if pick.get("mod"):
        model, name = "h3", str(pick["mod"])
    else:
        model, _, name = str(pick.get("id") or "").partition(":")
    if model != "h3" or not name or pick.get("on") is False:
        return None
    try:
        strength = max(0.0, min(2.0, float(pick.get("strength", 1.0))))
    except (TypeError, ValueError):
        strength = 1.0
    if strength <= 0:
        return None
    send_as = pick.get("send_as") if pick.get("send_as") in SEND_AS else ("video" if pick.get("as_video") else "pictures")
    row = {"mod": name, "strength": strength, "as_video": send_as == "video", "use_audio": pick.get("use_audio", True) is not False}
    if send_as in ("sheet", "group"):
        row["send_as"] = send_as
    for key, high in (("label", 20), ("audio_label", 9)):
        try:
            n = int(pick.get(key))
        except (TypeError, ValueError):
            continue
        if 1 <= n <= high and (key == "label" or row["use_audio"]):
            row[key] = n
    try:
        influence = max(0, min(100, round(float(pick["influence_pct"]))))
        if influence < 100:
            row["influence_pct"] = influence
    except (KeyError, TypeError, ValueError):
        pass
    if pick.get("clean"):
        row["clean"] = True
    return row


def cast_sections(rows, settings=None):
    """Refmods Studio's cast for these RefMod rows (API version 2): {"subject_definitions", "summary",
    "retention_analysis", "subjects", "text"} written from the mods' and packs' saved cast, numbered after the
    generation's own references when its settings are given. None without it, or when no mod has a cast."""
    api = _api()
    if api_version() < 2 or not hasattr(api, "cast"):
        return None
    rows = [r for r in rows or [] if isinstance(r, dict) and r.get("mod") and r.get("on", True) is not False]
    if not rows:
        return None
    try:
        return api.cast(rows, settings or None)
    except Exception as error:
        print(f"[Video Editor] Refmods Studio couldn't write the cast: {error!r}")
        return None


def packs():
    """Refmods Studio's saved packs (API version 3), or []."""
    api = _api()
    if api_version() < 3 or not hasattr(api, "packs"):
        return []
    try:
        return [p for p in api.packs() or [] if isinstance(p, dict) and p.get("name")]
    except Exception as error:
        print(f"[Video Editor] Couldn't read Refmods Studio's packs: {error!r}")
        return []


def pack_state(pack):
    """(rows, options) of a pack's switched-on members with the pack's own settings."""
    import json
    value = pack.get("state_value")
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            value = None
    if not isinstance(value, dict):
        return [], {}
    return list(value.get("rows") or []), {k: v for k, v in value.items() if k != "rows"}
