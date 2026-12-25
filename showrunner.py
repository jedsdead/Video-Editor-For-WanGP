"""Import a Showrunner production (DeepBeepMeep's Showrunner app in WanGP) as a timeline, and read it again to refresh one.

A production is a folder with production.json (schema 1) and its media. The editor only reads it: the shots' chosen takes
with their trims, speed, sound and transitions at the times Showrunner's own edit plays them, the other takes, shots not
shot yet (as blocks, with the settings Showrunner would generate them with), the song, extra sound tracks, text and
picture overlays and subtitles. Showrunner's own module is used for the timing when it's loaded (it is, inside WanGP);
otherwise the same rules are applied here."""

import json
import os
import re
import sys

SCHEMA = 1
DOCUMENT = "production.json"


def _sr_model():
    """Showrunner's production module, when its plugin is loaded (exact timing rules)."""
    for name, module in list(sys.modules.items()):
        if module is not None and name.endswith(".production") and all(hasattr(module, a) for a in ("timeline", "chosen_take", "out_point", "speed_of")):
            if "showrunner" in name.lower():
                return module
    return None


def _wangp_root():
    for name in ("__main__", "wgp"):
        m = sys.modules.get(name)
        if m is not None and getattr(m, "__file__", None):
            return os.path.dirname(os.path.abspath(m.__file__))
    return os.getcwd()


def _settings_root():
    for name in ("__main__", "wgp"):
        m = sys.modules.get(name)
        args = getattr(m, "args", None) if m is not None else None
        if args is not None and getattr(args, "settings", None):
            return args.settings
    return os.path.join(_wangp_root(), "settings")


def productions_root():
    """Showrunner's productions folder (its config.json can move it)."""
    folder = os.path.join(_settings_root(), "showrunner")
    root = os.path.join(folder, "productions")
    try:
        with open(os.path.join(folder, "config.json"), "r", encoding="utf-8") as handle:
            root = json.load(handle).get("productions_root") or root
    except (OSError, ValueError):
        pass
    return os.path.expanduser(root)


def _doc_path(root, pid):
    if not re.fullmatch(r"[\w.\- ]+", str(pid or "")) or pid.startswith("."):
        raise ValueError("Unknown production")
    path = os.path.join(root, pid, DOCUMENT)
    if not os.path.isfile(path):
        raise ValueError("That production isn't there any more")
    return path


def read_document(root, pid):
    with open(_doc_path(root, pid), "rb") as handle:
        data = handle.read()
    return json.loads(data.replace(b"Infinity", b"null") if b"Infinity" in data else data)


def list_productions(root=None):
    root = root or productions_root()
    out = []
    if not os.path.isdir(root):
        return out
    for pid in sorted(os.listdir(root), reverse=True):
        if pid.startswith("."):
            continue
        try:
            d = read_document(root, pid)
        except (OSError, ValueError):
            continue
        if d.get("archived"):
            continue
        shots = d.get("shots") or []
        out.append({"id": pid, "title": d.get("title") or pid, "kind": (d.get("brief") or {}).get("kind"), "stage": d.get("stage"),
                    "updated": d.get("updated"), "revision": d.get("revision"), "shots": len(shots),
                    "shot": sum(1 for s in shots if s.get("takes")), "aspect": (d.get("brief") or {}).get("aspect")})
    return out


# ---------------------------------------------------------------- the rules, when Showrunner's module isn't loaded
def _chosen_take(shot):
    takes = shot.get("takes") or []
    for t in takes:
        if shot.get("chosen_take") and t.get("id") == shot["chosen_take"]:
            return t
    return takes[-1] if takes else None


def _speed_of(shot, take):
    return 1.0 if (take or {}).get("kind") == "image" else float(shot.get("speed") or 1.0)


def _out_point(shot, length):
    planned = shot.get("duration_s")
    return min(float(length), float(planned)) if planned else float(length)


def _timeline(doc):
    included = [s for s in doc.get("shots") or [] if s.get("included", True)]
    fps = _fps(doc)
    song_driven = bool((doc.get("brief") or {}).get("song")) and (doc.get("edit") or {}).get("audio_mode") != "clips"
    position, result = 0.0, []
    for shot in included:
        take = _chosen_take(shot)
        start_trim, end_trim = (list(shot.get("trim") or [0.0, None]) + [None, None])[:2]
        length = (take or {}).get("duration_s") or shot.get("duration_s") or 0.0
        end = end_trim if end_trim is not None else length if take is None else _out_point(shot, length)
        duration = round(max(0.0, float(end) - float(start_trim or 0.0)) / _speed_of(shot, take) * fps) / fps
        transition = shot.get("transition") or {}
        if result and not song_driven and transition.get("type", "cut") != "cut":
            overlap = min(float(transition.get("duration_s") or 0.5), duration / 2, position / 2)
            position -= overlap if overlap > 0.04 else 0.0
        result.append({"shot": shot["id"], "start_s": round(position, 3), "duration_s": round(duration, 3)})
        position += duration
    return result


def _fps(doc):
    included = [s for s in doc.get("shots") or [] if s.get("included", True)]
    return float((doc.get("edit") or {}).get("fps") or next(((t or {}).get("fps") for s in included if (t := _chosen_take(s)) and t.get("fps")), None) or 24.0)


# ---------------------------------------------------------------- reading a production for the editor
MEDIA_KEYS = ("image_refs", "image_start", "image_end", "audio_guide", "audio_guide2", "audio_guide3", "video_guide", "video_source")


def _resolve(folder, path):
    if not path:
        return None
    p = str(path)
    return os.path.normpath(p if os.path.isabs(p) else os.path.join(folder, p))


def template_settings(name):
    """A Deepy template's settings ("task/name"), from WanGP's shared/deepy/settings (or the user's own)."""
    if not name:
        return {}
    rel = str(name).replace("\\", "/").strip("/") + ".json"
    if ".." in rel.split("/"):
        return {}
    for base in (os.path.join(_wangp_root(), "shared", "deepy", "settings"), os.path.join(_settings_root(), "deepy")):
        path = os.path.join(base, *rel.split("/"))
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as handle:
                    return json.load(handle)
            except (OSError, ValueError):
                return {}
    return {}


def shot_settings(shot, folder):
    """The settings Showrunner would generate a shot with: its template under the shot's own (model, size, flags), minus
    what the block gives itself (prompt, length) and its media (which become the block's references and audio)."""
    gen = shot.get("generation") or {}
    own = dict(gen.get("settings") or {})
    base = template_settings(gen.get("template"))
    settings = {**base, **{k: v for k, v in own.items() if k not in MEDIA_KEYS}}
    for k in ("prompt", "video_length", "duration_seconds", "type", "settings_version", *MEDIA_KEYS):
        settings.pop(k, None)
    refs = [_resolve(folder, p) for p in (own.get("image_refs") or base.get("image_refs") or []) if isinstance(p, str)]
    audio = [_resolve(folder, own[k]) for k in ("audio_guide", "audio_guide2", "audio_guide3") if isinstance(own.get(k), str)]
    return (settings if settings.get("model_type") else None), [p for p in refs if p and os.path.isfile(p)], [p for p in audio if p and os.path.isfile(p)]


def _srt_cues(text):
    out = []
    stamp = lambda s: (lambda m: int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]) + int(m[4].ljust(3, "0")[:3]) / 1000)(re.match(r"(\d+):(\d+):(\d+)[,.](\d+)", s.strip()))
    for block in re.split(r"\n\s*\n", str(text).replace("\r", "")):
        lines = block.strip().split("\n")
        i = next((n for n, l in enumerate(lines) if "-->" in l), None)
        if i is None:
            continue
        try:
            a, b = (stamp(x) for x in lines[i].split("-->"))
        except (TypeError, AttributeError):
            continue
        body = re.sub(r"<[^>]+>", "", "\n".join(lines[i + 1:])).strip()
        if body:
            out.append({"start": a, "end": b, "text": body})
    return out


def _paths(value):
    out = []
    for x in value if isinstance(value, list) else [value]:
        if isinstance(x, dict):
            x = x.get("path") or x.get("image") or x.get("file")
        if isinstance(x, str) and x:
            out.append(x)
    return out


def mod_rows(member):
    """A Showrunner cast member's RefMods (Showrunner Refmods Integration's fields) as Refmods Studio rows."""
    rows = []
    for key, video in (("refmod", False), ("refmod_video", True), ("refmod_audio", False)):
        m = member.get(key)
        if not isinstance(m, dict) or not m.get("mod"):
            continue
        try:
            strength = float(m.get("strength", 1.0))
        except (TypeError, ValueError):
            strength = 1.0
        row = {"mod": str(m["mod"]), "strength": strength, "as_video": video, "use_audio": m.get("use_audio", True) is not False}
        if m.get("sheet") and not video:
            row["send_as"] = "sheet"
        rows.append(row)
    return rows


def read_cast(doc, reg):
    """The production's cast: [{id, name, role, desc, pictures: [item], voice: [item], refmods: [row]}]."""
    out = []
    for c in doc.get("cast") or []:
        if not isinstance(c, dict) or not c.get("id"):
            continue
        pics = [m for m in (reg(p) for p in _paths(c.get("master")) + _paths(c.get("images"))) if m]
        seen, pictures = set(), []
        for m in pics:
            if m["id"] not in seen:
                seen.add(m["id"]); pictures.append(m)
        voice = [m for m in (reg(p) for p in _paths(c.get("voice"))) if m]
        desc = str(c.get("description") or "").strip()
        out.append({"id": c["id"], "name": str(c.get("name") or "").strip() or "Unnamed", "role": str(c.get("role") or ""),
                    # ("A woman in her mid 30's…" reads after "Elizabeth, " as "a woman…")
                    "desc": desc[0].lower() + desc[1:] if desc.split(" ", 1)[0] in ("A", "An", "The") else desc,
                    "pictures": pictures, "voice": voice[:1], "refmods": mod_rows(c)})
    return out


def read_cast_only(pid, register, root=None):
    root = os.path.abspath(root or productions_root())
    doc = read_document(root, pid)
    folder = os.path.join(root, pid)
    media = {}

    def reg(path):
        p = _resolve(folder, path)
        if not p or not os.path.isfile(p):
            return None
        if p not in media:
            try:
                media[p] = register(p)
            except Exception:
                media[p] = None
        return media[p]
    cast = read_cast(doc, reg)
    return {"id": pid, "title": doc.get("title") or pid, "cast": cast, "media": {i["id"]: i for i in media.values() if i}}


def read(pid, register, root=None):
    """The production as the page builds a timeline from it. register(path) -> the media registry's public item."""
    root = os.path.abspath(root or productions_root())
    doc = read_document(root, pid)
    if int(doc.get("schema") or SCHEMA) > SCHEMA:
        raise ValueError(f"This production was saved by a newer Showrunner (schema {doc.get('schema')}): update the Video Editor")
    folder = os.path.join(root, pid)
    sr = _sr_model()
    try:
        times = sr.timeline(doc) if sr else _timeline(doc)
    except Exception:
        times, sr = _timeline(doc), None
    chosen = sr.chosen_take if sr else _chosen_take
    speed_of = sr.speed_of if sr else _speed_of
    out_point = sr.out_point if sr else _out_point
    when = {t["shot"]: t for t in times}
    notes = []
    media = {}

    def reg(path):
        p = _resolve(folder, path)
        if not p or not os.path.isfile(p):
            return None
        if p not in media:
            try:
                media[p] = register(p)
            except Exception as error:
                notes.append(f"{os.path.basename(p)}: {error}")
                media[p] = None
        return media[p]

    brief, edit = doc.get("brief") or {}, doc.get("edit") or {}
    song_driven = bool(brief.get("song")) and edit.get("audio_mode") != "clips"
    shots, missing = [], 0
    for shot in doc.get("shots") or []:
        if not shot.get("included", True) or shot["id"] not in when:
            continue
        t = when[shot["id"]]
        take = chosen(shot)
        entry = {"id": shot["id"], "title": shot.get("title") or "", "notes": shot.get("notes") or "", "start": t["start_s"], "dur": t["duration_s"],
                 "cast": [str(x) for x in shot.get("cast") or [] if x],
                 "transition": shot.get("transition") or {"type": "cut"}, "sound": shot.get("sound", True) is not False, "speed": speed_of(shot, take),
                 "prompt": str(((shot.get("generation") or {}).get("settings") or {}).get("prompt") or shot.get("intent") or ""), "take": None, "takes": []}
        if take is not None:
            item = reg(take.get("path"))
            if item is None:
                missing += 1
            else:
                start, end = (list(shot.get("trim") or [0.0, None]) + [None, None])[:2]
                length = float(take.get("duration_s") or shot.get("duration_s") or 5.0)
                start = float(start or 0.0)
                end = float(end) if end is not None else out_point(shot, length)
                entry["take"] = {"id": take["id"], "mediaId": item["id"], "in": start, "out": max(start + 0.04, end), "kind": take.get("kind", "video")}
                for other in shot.get("takes") or []:
                    if other.get("id") == take["id"] or other.get("kind", "video") not in ("video", "image"):
                        continue
                    o = reg(other.get("path"))
                    if o is not None:
                        entry["takes"].append({"id": other["id"], "mediaId": o["id"], "length": float(other.get("duration_s") or 0) or None})
        if entry["take"] is None:
            settings, refs, audio = shot_settings(shot, folder)
            entry["settings"] = settings
            entry["refs"] = [m for m in (reg(p) for p in refs) if m]
            entry["audio"] = [m for m in (reg(p) for p in audio) if m]
        shots.append(entry)
    if missing:
        notes.append(f"{missing} take{'s are' if missing > 1 else ' is'} missing from the production's folder: those shots come in as blocks")
    total = max([s["start"] + s["dur"] for s in shots] or [0.0])
    song = None
    if brief.get("song") and edit.get("audio_mode") in ("song", "mix"):
        item = reg(brief["song"])
        if item:
            song = {"mediaId": item["id"], "start": float(edit.get("song_start_s") or 0.0), "length": total, "mix": edit.get("audio_mode") == "mix"}
    tracks = []
    for tr in edit.get("audio_tracks") or []:
        item = reg(tr.get("path"))
        if item:
            tracks.append({"mediaId": item["id"], "start": float(tr.get("start_s") or 0.0), "in": float(tr.get("in_s") or 0.0),
                           "out": None if tr.get("out_s") is None else float(tr["out_s"]), "fadeIn": float(tr.get("fade_in_s") or 0.0),
                           "fadeOut": float(tr.get("fade_out_s") or 0.0), "gainDb": float(tr.get("gain_db") or 0.0)})
    overlays = []
    for ov in edit.get("overlays") or []:
        item = reg(ov.get("path"))
        if item:
            start, end = float(ov.get("start_s") or 0.0), min(float(ov.get("end_s") or 3.0), total or 1e9)
            if ov.get("style") == "end_card" and total - end < 1.0:
                end = total
            if end - start > 0.05:
                overlays.append({"mediaId": item["id"], "start": start, "end": end, "fade": float(ov.get("fade_s") or 0.0), "text": ov.get("text") or ""})
    cues = []
    for sub in edit.get("subtitles") or []:
        p = _resolve(folder, sub.get("path"))
        if not p or not os.path.isfile(p):
            continue
        try:
            with open(p, "r", encoding="utf-8-sig") as handle:
                these = _srt_cues(handle.read())
        except OSError:
            continue
        # a file timed on an earlier cut: its lines follow their shots onto this one (Showrunner's own recut, when loaded)
        if sub.get("cut") and sr is not None and not song_driven:
            try:
                asm = sys.modules.get(sr.__name__.rsplit(".", 1)[0] + ".assemble")
                places = sr.cut_places(doc)
                if asm is not None and sub["cut"] != places:
                    these = [{"start": a, "end": b, "text": x} for a, b, x in asm.recut_cues([(c["start"], c["end"], c["text"]) for c in these], sub["cut"], places)]
            except Exception:
                pass
        cues.extend(these)
        break                     # the first subtitle track (one language)
    cast = read_cast(doc, reg)
    return {"id": pid, "title": doc.get("title") or pid, "revision": doc.get("revision"), "fps": _fps(doc), "songDriven": song_driven, "cast": cast,
            "audioMode": edit.get("audio_mode", "clips"), "shots": shots, "song": song, "tracks": tracks, "overlays": overlays, "subtitles": cues,
            "notes": notes, "exact": sr is not None, "media": {item["id"]: item for item in media.values() if item}}
