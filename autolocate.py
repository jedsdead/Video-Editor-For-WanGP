"""Finding missing media files by themselves: where a moved, renamed-drive or copied project's files most likely are.

For each missing file it looks, in this order, at
  1. the same path on every other drive (a drive letter that changed, a USB disk that came back as another letter),
  2. the folders around where it was (up to three folders up, and down from there),
  3. the folders the project's other files are in now, and the folders around them,
  4. WanGP's outputs, the editor's own folders, Showrunner's productions, and your Videos, Downloads, Desktop and
     Pictures folders,
matching the file's name (any case). When there are several files of that name, the one whose length and size fit
best is taken. Each search has a time limit, so a huge folder can't hang it."""

import os
import string
import time

SKIP = {"$recycle.bin", "system volume information", "windows", "program files", "program files (x86)", "programdata",
        "appdata", "node_modules", "__pycache__", ".git", ".cache", "proxies", "thumbs", "waves"}


def _drives():
    if os.name != "nt":
        return []
    return [f"{d}:\\" for d in string.ascii_uppercase if os.path.isdir(f"{d}:\\")]


def _same_path_elsewhere(path):
    """The same path on the other drives (Windows), or under another mount point's root (elsewhere)."""
    out = []
    drive, rest = os.path.splitdrive(path)
    if drive and len(drive) == 2:
        for d in _drives():
            if d[0].lower() != drive[0].lower():
                out.append(d + rest.lstrip("\\/"))
    return out


def _around(path, up=3):
    """The folder a file was in and the folders above it (the nearest first)."""
    out, folder = [], os.path.dirname(os.path.abspath(path)) if path else ""
    for _ in range(up + 1):
        if not folder:
            break
        out.append(folder)
        parent = os.path.dirname(folder)
        if parent == folder:
            break
        folder = parent
    return out


def candidate_roots(missing_paths, present_paths, extra=()):
    roots, seen = [], set()

    def add(folder):
        if not folder:
            return
        key = os.path.normcase(os.path.abspath(folder))
        if key in seen:
            return
        seen.add(key)
        if os.path.isdir(folder):
            roots.append(folder)

    for p in missing_paths:                       # where they were, on another drive too
        for q in _same_path_elsewhere(p):
            for f in _around(q, 2):
                add(f)
        for f in _around(p, 3):
            add(f)
    for p in present_paths:                       # where the project's other files are now
        for f in _around(p, 2):
            add(f)
    for f in extra:
        add(f)
    home = os.path.expanduser("~")
    for name in ("Videos", "Downloads", "Desktop", "Pictures", "Music", "Documents"):
        add(os.path.join(home, name))
    return roots


def search(wanted, roots, depth=4, seconds=20.0):
    """{name lower: [paths]} for the names wanted, in these folders and the folders under them (to depth)."""
    found = {n: [] for n in wanted}
    if not wanted:
        return found
    until = time.time() + seconds
    walked = set()
    for root in roots:
        base = root.rstrip("\\/").count(os.sep)
        for folder, dirs, files in os.walk(root):
            key = os.path.normcase(folder)
            if key in walked:
                dirs[:] = []
                continue
            walked.add(key)
            if folder.rstrip("\\/").count(os.sep) - base >= depth:
                dirs[:] = []
            dirs[:] = [d for d in dirs if not d.startswith(".") and d.lower() not in SKIP]
            for f in files:
                n = f.lower()
                if n in found:
                    p = os.path.join(folder, f)
                    if p not in found[n]:
                        found[n].append(p)
            if time.time() > until:
                return found
    return found


def best(paths, known, probe):
    """The likeliest file of several with the right name: the same size, else the closest length."""
    if len(paths) == 1:
        return paths[0]
    size = known.get("size")
    if size:
        same = [p for p in paths if _size(p) == size]
        if same:
            return same[0]
    want = float(known.get("duration") or 0)
    if want:
        scored = []
        for p in paths[:8]:
            try:
                scored.append((abs(float(probe(p).get("duration") or 0) - want), p))
            except Exception:
                continue
        if scored:
            return min(scored)[1]
    return paths[0]


def _size(p):
    try:
        return os.path.getsize(p)
    except OSError:
        return None
