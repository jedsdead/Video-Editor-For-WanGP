"""Files handed to the editor from outside it: other plugins, and the right-click menu on WanGP's pages.

Other plugins can send files in two ways, neither of which needs this plugin's folder name:

    import video_editor_inbox                      # registered in sys.modules when the editor loads
    video_editor_inbox.enqueue(["/path/clip.mp4"], place="timeline")   # or place="bin" (the default)

Refmods Studio's Prompt Builder (or any plugin) can send a planned shot, and arm RefMods:

    video_editor_inbox.send_block(prompt, seconds=None, name=None, refmods=rows, references=[pictures], audio=[samples])
    video_editor_inbox.send_refmods(state)         # Refmods Studio's custom_settings["h3_refmod_state"] value (or its rows)

or, with no import at all, add file paths to the browser's WanGP state:

    state.setdefault("video_editor_inbox", []).append("/path/clip.mp4")   # picked up when the editor's tab opens

The editor's page asks for queued files every couple of seconds and adds them to the open project's media bin (and,
with place="timeline", to the end of the timeline). Files are used in place, as with Browse outputs.
"""

import os
import sys
import threading
import time
from urllib.parse import unquote, urlparse

STATE_KEY = "video_editor_inbox"
MAX_QUEUE = 500
MEDIA_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".gif", ".png", ".jpg", ".jpeg", ".webp", ".bmp",
              ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus"}

_lock = threading.Lock()
_queue = []        # [{path, place, at}]


def _normalise(item, place):
    if isinstance(item, dict):
        path, place = item.get("path"), item.get("place") or place
    else:
        path = item
    path = str(path or "").strip()
    if not path:
        return None
    path = os.path.abspath(path)
    if not os.path.isfile(path) or os.path.splitext(path)[1].lower() not in MEDIA_EXTS:
        return None
    return {"path": path, "place": "timeline" if place == "timeline" else "bin", "at": time.time()}


def enqueue(paths, place="bin"):
    """Queue one path or a list of them (or {path, place} dicts) for the editor. Returns how many were queued:
    missing files and types the editor can't use are skipped."""
    if isinstance(paths, (str, bytes, os.PathLike, dict)):
        paths = [paths]
    items = [x for x in (_normalise(p if not isinstance(p, bytes) else p.decode(), place) for p in (paths or [])) if x]
    with _lock:
        _queue.extend(items)
        del _queue[:-MAX_QUEUE]
    return len(items)


def _files(paths, exts):
    out = []
    for p in [paths] if isinstance(paths, (str, os.PathLike)) else (paths or []):
        p = os.path.abspath(str(p))
        if os.path.isfile(p) and os.path.splitext(p)[1].lower() in exts:
            out.append(p)
    return out


IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".mp4", ".mov", ".mkv", ".webm"}


def _state(refmods):
    """(rows, options) from what a sender passes: the rows, Refmods Studio's whole h3_refmod_state value
    ({"rows": [...], ...panel options}) or that as JSON. (None, None) for nothing."""
    import json
    if refmods is None:
        return None, None
    if isinstance(refmods, str):
        try:
            refmods = json.loads(refmods)
        except ValueError:
            return None, None
    options = None
    if isinstance(refmods, dict):
        options = {k: v for k, v in refmods.items() if k != "rows"}
        refmods = refmods.get("rows")
    return [dict(r) for r in refmods or [] if isinstance(r, dict) and r.get("mod")], options


RECEIVE_DIR = None     # set by the plugin: <WanGP outputs>/video_editor/received


class CopyFailed(OSError):
    pass


def keeps_copies():
    """True when send_block copies the files it's given into the editor's own folder (so the sender may delete its
    own as soon as send_block returns True)."""
    return bool(RECEIVE_DIR)


def _keep(paths, stamp=None):
    """Copies of the sent files in the editor's own folder, made during the call, so the sender can delete its own
    straight after (Refmods Studio's editor_sends, say). Raises CopyFailed if any copy fails (nothing is kept then).
    Without a folder (outside WanGP) the paths themselves are used."""
    if not paths or not RECEIVE_DIR:
        return paths
    import shutil
    folder = os.path.join(RECEIVE_DIR, stamp or (time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"))
    out = []
    try:
        os.makedirs(folder, exist_ok=True)
        for n, p in enumerate(paths, 1):
            target = os.path.join(folder, os.path.basename(p))
            if os.path.exists(target):
                target = os.path.join(folder, f"{n:02d}_{os.path.basename(p)}")
            shutil.copyfile(p, target)
            out.append(target)
    except OSError as error:
        for f in out:
            try:
                os.remove(f)
            except OSError:
                pass
        try:
            os.rmdir(folder)
        except OSError:
            pass
        raise CopyFailed(str(error)) from error
    return out


def send_block(prompt, seconds=None, name=None, refmods=None, references=None, audio=None):
    """A planned shot for the editor's timeline (a block): its prompt, length, RefMods (Refmods Studio's
    h3_refmod_state value, or its rows), reference pictures and voice / audio samples (file paths, which must exist).
    The files are copied into the editor's folder before this returns (see keeps_copies()), so the sender may delete
    its own once it returns True; if any copy fails nothing is taken and it returns False. Nothing is generated until
    the user does so in the editor."""
    prompt = str(prompt or "").strip()
    if not prompt:
        return False
    try:
        seconds = float(seconds) if seconds else None
    except (TypeError, ValueError):
        seconds = None
    rows, options = _state(refmods)
    stamp = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"
    pictures, samples = _files(references, IMAGE_EXTS), _files(audio, AUDIO_EXTS)[:3]
    try:
        kept = _keep(pictures + samples, stamp)
    except CopyFailed as error:
        print(f"[Video Editor] A block's files couldn't be copied ({error}); the block wasn't taken")
        return False
    item = {"kind": "block", "prompt": prompt, "seconds": seconds, "name": str(name or "").strip() or None,
            "refmods": rows, "refmodOptions": options or None,
            "references": kept[:len(pictures)], "audio": kept[len(pictures):], "at": time.time()}
    with _lock:
        _queue.append(item)
        del _queue[:-MAX_QUEUE]
    return True


def send_refmods(refmods):
    """Arm RefMods (Refmods Studio's h3_refmod_state value, or its rows) on the editor. Returns True when queued."""
    rows, options = _state(refmods)
    if rows is None:
        return False
    with _lock:
        _queue.append({"kind": "refmods", "refmods": rows, "refmodOptions": options or None, "at": time.time()})
    return True


def available():
    """True: the editor is loaded and takes files, blocks and RefMods."""
    return True


def take():
    """Everything queued, oldest first, emptying the queue."""
    with _lock:
        items = list(_queue)
        _queue.clear()
    return items


def drain_state(state, host=None):
    """Move paths other plugins left in the WanGP state into the queue (on tab selection)."""
    if not isinstance(state, dict):
        return 0
    with _lock:
        box = state.get(STATE_KEY) or []
        state[STATE_KEY] = []
    return enqueue(list(box))


def path_from_url(src, root=None):
    """The local file behind a media URL on WanGP's page (Gradio's /file= and /gradio_api/file= links), or None."""
    src = str(src or "").strip()
    if not src or src.startswith(("blob:", "data:")):
        return None
    marker = "file="
    if marker in src:
        path = unquote(src.split(marker, 1)[1].split("?", 1)[0].split("#", 1)[0])
    else:
        parsed = urlparse(src)
        if parsed.scheme in ("http", "https"):
            return None
        path = unquote(parsed.path if parsed.scheme == "file" else src)
        if parsed.scheme == "file" and len(path) > 2 and path[0] == "/" and path[2] == ":":
            path = path[1:]          # file:///C:/...
    if not os.path.isabs(path):
        path = os.path.join(root or os.getcwd(), path)
    path = os.path.normpath(path)
    return path if os.path.isfile(path) and os.path.splitext(path)[1].lower() in MEDIA_EXTS else None


def register(plugin=None, receive_dir=None):
    """Make this module importable as video_editor_inbox, whatever the plugin's folder is called."""
    global RECEIVE_DIR
    if receive_dir:
        RECEIVE_DIR = receive_dir
    sys.modules.setdefault("video_editor_inbox", sys.modules[__name__])


# Right-click menu on WanGP's own pages: "Video Editor: add to …" on any picture or video WanGP serves. It joins the
# shared menu saintorphan's plugins use (window.SaintorphanMenu, the "OrphanSuite" menu), with the same API, so with
# those plugins installed there's one menu with everyone's items; without them the editor sets up the same menu. Shift +
# right-click keeps the browser's own menu.
MENU_JS = r"""
(function () {
  if (window.__videoEditorMenu) return;
  window.__videoEditorMenu = true;
  function scaffold() {
    if (window.SaintorphanMenu) return window.SaintorphanMenu;
    var M = window.SaintorphanMenu = { items: [], present: {}, _w: {} };
    M.announce = function (n) { M.present[n] = true; (M._w[n] || []).forEach(function (f) { try { f(); } catch (e) { console.error(e); } }); M._w[n] = []; };
    M.whenPresent = function (n, cb) { if (M.present[n]) { try { cb(); } catch (e) { console.error(e); } } else { (M._w[n] || (M._w[n] = [])).push(cb); } };
    M.register = function (match, label, handler) { M.items.push({ match: match, label: label, handler: handler }); };
    M.srcOf = function (el) {
      if (!el) return "";
      var a = el.getAttribute && el.getAttribute("data-media-src"); if (a) return a;
      if (el.currentSrc || el.src) return el.currentSrc || el.src;
      var q = el.querySelector && el.querySelector("img,video,source"); return q ? (q.currentSrc || q.src || "") : "";
    };
    function hit(match, el) {
      if (match === "image") return el.closest("img");
      if (match === "video") return el.closest("video");
      try { return el.closest(match); } catch (e) { return null; }
    }
    function close() { var m = document.getElementById("saintorphan-ctx"); if (m) m.remove(); }
    function build(x, y, hits) {
      close();
      var menu = document.createElement("div"); menu.id = "saintorphan-ctx";
      menu.style.cssText = "position:fixed;z-index:99999;background:#1f2430;border:1px solid #3a3f4b;border-radius:8px;padding:4px 0;" +
        "box-shadow:0 6px 24px rgba(0,0,0,.5);min-width:210px;font-family:sans-serif;font-size:13px;color:#e5e7eb;";
      var ours = hits.every(function (h) { return h.it.owner === "video-editor"; });
      var h = document.createElement("div"); h.textContent = ours ? "Video Editor" : "OrphanSuite";
      h.style.cssText = "padding:4px 14px;font-weight:700;color:" + (ours ? "#4d8dff" : "#e83e8c") + ";cursor:default;user-select:none;";
      menu.appendChild(h);
      var hr = document.createElement("div"); hr.style.cssText = "height:1px;background:#3a3f4b;margin:4px 0;"; menu.appendChild(hr);
      hits.forEach(function (hk) {
        var it = document.createElement("div"); it.textContent = hk.it.label;
        it.style.cssText = "padding:6px 14px;cursor:pointer;white-space:nowrap;";
        it.onmouseenter = function () { it.style.background = "#2d3340"; };
        it.onmouseleave = function () { it.style.background = ""; };
        it.addEventListener("click", function (ev) { ev.stopPropagation(); close(); try { hk.it.handler(hk.el); } catch (err) { console.error(err); } });
        menu.appendChild(it);
      });
      document.body.appendChild(menu);
      var r = menu.getBoundingClientRect();
      if (x + r.width > window.innerWidth) x = window.innerWidth - r.width - 6;
      if (y + r.height > window.innerHeight) y = window.innerHeight - r.height - 6;
      menu.style.left = x + "px"; menu.style.top = y + "px";
    }
    document.addEventListener("contextmenu", function (e) {
      if (e.shiftKey) return;
      var hits = [];
      M.items.forEach(function (it) { var el = hit(it.match, e.target); if (el) hits.push({ it: it, el: el }); });
      if (!hits.length) return;
      e.preventDefault(); build(e.clientX, e.clientY, hits);
    }, true);
    document.addEventListener("click", close);
    document.addEventListener("scroll", close, true);
    return M;
  }
  function note(text, bad) {
    var n = document.createElement("div"); n.textContent = text;
    n.style.cssText = "position:fixed;z-index:99999;right:18px;bottom:18px;padding:9px 14px;border-radius:8px;font:13px sans-serif;" +
      "color:#fff;background:" + (bad ? "#8a2f35" : "#2a4f8f") + ";box-shadow:0 6px 24px rgba(0,0,0,.4)";
    document.body.appendChild(n); setTimeout(function () { n.remove(); }, 3500);
  }
  function send(place) {
    return function (el) {
      var M = window.SaintorphanMenu, src = M.srcOf(el);
      fetch("/video_editor/api/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ src: src, place: place }) })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.detail || r.statusText); return j; }); })
        .then(function (j) { note(place === "timeline" ? "Added to the Video Editor's timeline: " + j.name : "Added to the Video Editor's media bin: " + j.name); })
        .catch(function (e) { note("Video Editor: " + e.message, true); });
    };
  }
  var M = scaffold();
  var match = "img[src*='file='],video[src*='file=']";
  var add = function (label, place) { M.register(match, label, send(place)); M.items[M.items.length - 1].owner = "video-editor"; };
  add("Video Editor: add to the media bin", "bin");
  add("Video Editor: add to the timeline", "timeline");
  M.announce("video-editor");
})();
"""
