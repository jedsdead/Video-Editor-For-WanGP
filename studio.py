"""Bridge to Refmods Studio (and the older Refmods For Wan GP), which run in the same process as the editor.

The editor only picks existing RefMods; making them and the Prompt Builder stay in Studio. It talks to Studio through
`refmods_studio_api` when Studio provides it (a small stable module: list_mods, thumb, state_rows, version), and until
then through Studio's own library module. Without either, RefMods simply aren't offered."""

import sys


def _api():
    return sys.modules.get("refmods_studio_api")


def _library():
    """Studio's library module, whatever its plugin folder is called (it's loaded as <folder>.refmods.library_service)."""
    for name, module in list(sys.modules.items()):
        if module is not None and name.endswith(".refmods.library_service") and hasattr(module, "list_items"):
            return module
    return None


def available():
    return _api() is not None or _library() is not None


def list_mods():
    """[{id, model, name, folder, kind, length, has_audio, description, concept, packs}] or [] without Studio."""
    api = _api()
    try:
        items = api.list_mods() if api is not None else (_library().list_items() if _library() is not None else [])
    except Exception as error:
        print(f"[Video Editor] Couldn't read the RefMods library: {error!r}")
        return []
    keep = ("id", "model", "name", "folder", "leaf", "kind", "length", "has_audio", "description", "concept", "packs", "usable")
    return [{k: it.get(k) for k in keep} for it in items or [] if isinstance(it, dict) and it.get("id")]


def thumb(mod_id, big=False):
    """JPEG bytes of a mod's preview, or None."""
    api = _api()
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


def state_rows(picks):
    """(rows, options) for the editor's picks [{id, strength, on, ...}]: Refmods Studio's own builder when it has one
    (it returns the whole h3_refmod_state value: the rows and the panel's default options), else the basic row its
    picker writes and no options."""
    import json
    api = _api()
    if api is not None and hasattr(api, "state_rows"):
        value = api.state_rows(picks)
        if value is None:
            return [], {}
        if isinstance(value, str):
            value = json.loads(value)
        if isinstance(value, list):
            return list(value), {}
        return list(value.get("rows") or []), {k: v for k, v in value.items() if k != "rows"}
    rows = []
    for p in picks or []:
        model, _, name = str(p.get("id") or "").partition(":")
        if model != "h3" or not name or p.get("on") is False:
            continue
        try:
            strength = float(p.get("strength", 1.0))
        except (TypeError, ValueError):
            strength = 1.0
        if strength <= 0:
            continue
        rows.append({"mod": name, "strength": strength, "as_video": False, "use_audio": p.get("use_audio", True) is not False})
    return rows, {}
