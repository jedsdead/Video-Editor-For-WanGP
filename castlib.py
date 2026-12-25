"""The shared cast library: cast members saved from one project to use in others.

Each member is a folder under <data>/cast/<id>/ with member.json and copies of its pictures and voice samples (a
picture taken from a video is saved as that frame), so a member keeps working when the project it came from, or the
files it was made from, are gone. A project's own cast lives in the project; this is only the library."""

import json
import os
import re
import shutil
import threading
import time
import uuid

_lock = threading.Lock()
KEEP = ("name", "desc", "refmods", "refmodOptions", "audioMode", "color")


def _safe(name, default="file"):
    stem = re.sub(r"[^\w.\- ]+", "_", str(name or "")).strip(" .") or default
    return stem[:80]


class CastLibrary:
    def __init__(self, root, extract_frame=None):
        self.root = root
        self.extract_frame = extract_frame
        os.makedirs(root, exist_ok=True)

    def _path(self, mid):
        if not re.fullmatch(r"[0-9a-f]{12}", str(mid or "")):
            raise ValueError("Unknown cast member")
        folder = os.path.join(self.root, mid)
        if not os.path.isfile(os.path.join(folder, "member.json")):
            raise ValueError("That cast member isn't in the library any more")
        return folder

    def list(self):
        out = []
        for mid in os.listdir(self.root):
            try:
                with open(os.path.join(self._path(mid), "member.json"), "r", encoding="utf-8") as handle:
                    m = json.load(handle)
            except (OSError, ValueError):
                continue
            out.append({"id": mid, "name": m.get("name") or "Unnamed", "desc": m.get("desc") or "", "saved": m.get("saved"),
                        "pictures": len(m.get("pictures") or []), "voice": len(m.get("voice") or []), "refmods": len(m.get("refmods") or []),
                        "thumb": (m.get("pictures") or [{}])[0].get("file")})
        return sorted(out, key=lambda m: m["name"].lower())

    def save(self, member, items):
        """member: the project's member; items: mediaId -> registry item (for its files). Replaces a saved member of the
        same name. Returns the library entry."""
        name = str(member.get("name") or "").strip() or "Unnamed"
        with _lock:
            older = [old["id"] for old in self.list() if old["name"].lower() == name.lower()]
            mid = uuid.uuid4().hex[:12]
            folder = os.path.join(self.root, mid)
            os.makedirs(folder)
            try:
                data = {k: member[k] for k in KEEP if member.get(k) is not None}
                data.update(name=name, saved=time.time(), pictures=[], voice=[])
                for n, ref in enumerate(member.get("pictures") or []):
                    item = items.get(ref.get("mediaId"))
                    if not item or not os.path.isfile(item.get("path") or ""):
                        continue
                    stem = _safe(os.path.splitext(item.get("name") or "picture")[0], "picture")
                    if item.get("kind") == "video" or (ref.get("t") or 0) > 0 and item.get("kind") != "image":
                        target = os.path.join(folder, f"p{n:02d}_{stem}.png")
                        self.extract_frame(item["path"], float(ref.get("t") or 0), target)
                    else:
                        target = os.path.join(folder, f"p{n:02d}_{stem}{os.path.splitext(item['path'])[1]}")
                        shutil.copy2(item["path"], target)
                    data["pictures"].append({"file": os.path.basename(target), "name": ref.get("name") or item.get("name")})
                for n, ref in enumerate(member.get("voice") or []):
                    item = items.get(ref.get("mediaId"))
                    if not item or not os.path.isfile(item.get("path") or ""):
                        continue
                    target = os.path.join(folder, f"v{n:02d}_{_safe(os.path.basename(item['path']), 'voice')}")
                    shutil.copy2(item["path"], target)
                    data["voice"].append({"file": os.path.basename(target), "name": ref.get("name") or item.get("name")})
                with open(os.path.join(folder, "member.json"), "w", encoding="utf-8") as handle:
                    json.dump(data, handle, indent=1)
            except Exception:
                shutil.rmtree(folder, ignore_errors=True)
                raise
            # the new copy is saved: the one it replaces can go
            for old in older:
                shutil.rmtree(os.path.join(self.root, old), ignore_errors=True)
        return {"id": mid, "name": name}

    def load(self, mid, register):
        """The saved member with its files registered: pictures / voice as [{mediaId, t, name}], plus the media items."""
        folder = self._path(mid)
        with open(os.path.join(folder, "member.json"), "r", encoding="utf-8") as handle:
            data = json.load(handle)
        media, member = [], {k: data[k] for k in KEEP if k in data}
        for key in ("pictures", "voice"):
            member[key] = []
            for ref in data.get(key) or []:
                path = os.path.join(folder, os.path.basename(ref.get("file") or ""))
                if not os.path.isfile(path):
                    continue
                item = register(path)
                media.append(item)
                member[key].append({"mediaId": item["id"], "t": 0, "name": ref.get("name") or item.get("name")} if key == "pictures"
                                   else {"mediaId": item["id"], "name": ref.get("name") or item.get("name")})
        member["source"] = {"kind": "library", "id": mid}
        return {"member": member, "media": media}

    def file(self, mid, name):
        path = os.path.join(self._path(mid), os.path.basename(name))
        if not os.path.isfile(path):
            raise ValueError("No such file")
        return path

    def delete(self, mid):
        shutil.rmtree(self._path(mid), ignore_errors=True)
