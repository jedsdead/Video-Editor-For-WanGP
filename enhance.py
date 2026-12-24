"""Enhance: run one of WanGP's spatial or temporal upsamplers (DLSS 5 Neural Rendering, SeedVR2, FlashVSR, Lanczos,
RIFE...) on a clip, as WanGP's own media post-processing ("edit_postprocessing" tasks in its queue).

A preview processes the frame at the playhead (or a short piece around it) so settings can be tried before the whole
clip is rendered; a render processes the part of the clip in use, plus handles, and the editor adds the result to the
clip as a take. The methods and their settings are read from WanGP's own definitions, so new upsamplers show up here
without changes."""

import hashlib
import json
import os
import shutil
import threading
import time
import uuid

from . import media as M
from .regen import extract_frame, _run

IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff")
VIDEO_EXTS = (".mp4", ".mkv", ".mov", ".webm", ".avi")
MIN_SPAN = 0.4          # seconds: the shortest piece a video preview processes (temporal upsamplers need several frames)
HANDLE = 0.5            # seconds processed on each side of the clip's used part, so it can still be trimmed


def _wangp():
    """WanGP's post-processing modules (only importable inside WanGP)."""
    from postprocessing import parameter_ui as PU
    from postprocessing import spatial_upsamplers as SU
    from postprocessing import temporal_upsamplers as TU
    return SU, TU, PU


def _json_safe(value):
    try:
        json.dumps(value)
        return value
    except TypeError:
        if isinstance(value, (list, tuple)):
            return [_json_safe(v) for v in value]
        if isinstance(value, dict):
            return {str(k): _json_safe(v) for k, v in value.items()}
        return str(value)


def _choices(raw):
    out = []
    for choice in raw or ():
        if isinstance(choice, (list, tuple)) and len(choice) == 2:
            out.append([str(choice[0]), _json_safe(choice[1])])
        else:
            out.append([str(choice), _json_safe(choice)])
    return out


def _params(PU, slot, method, context):
    out = []
    for p in PU.slot_parameters(slot, method, context):
        kind = PU.parameter_component_type(p)
        if kind == "images":
            continue        # reference images: not offered here
        entry = {"name": str(p["name"]), "label": str(p.get("label") or str(p["name"]).replace("_", " ").title()), "kind": kind,
                 "default": _json_safe(PU.parameter_default(p)), "description": str(p.get("description") or "")}
        if kind == "slider":
            entry.update(min=p.get("minimum", 0), max=p.get("maximum", 1), step=p.get("step", 1))
        elif kind == "dropdown":
            entry["choices"] = _choices(p.get("choices", p.get("enum", ())))
        elif kind == "textbox":
            entry["lines"] = int(p.get("lines", 1) or 1)
        out.append(entry)
    return out


class EnhanceService:
    def __init__(self, registry, data_root, host):
        self.registry = registry
        self.host = host
        self.root = os.path.join(data_root, "enhance")
        self.previews = os.path.join(self.root, "previews")
        os.makedirs(self.previews, exist_ok=True)
        self.jobs = {}
        self.handles = {}
        self.lock = threading.Lock()
        self._methods = None
        self._clean_previews()

    def _clean_previews(self):
        """Previews from earlier sessions."""
        try:
            cutoff = time.time() - 6 * 3600
            for name in os.listdir(self.previews):
                path = os.path.join(self.previews, name)
                if os.path.isfile(path) and os.path.getmtime(path) < cutoff:
                    os.remove(path)
        except OSError:
            pass

    # ------------------------------------------------------------------ methods
    def methods(self, refresh=False):
        ok, why = self.host.available()
        if not ok:
            return {"available": False, "reason": why}
        if self._methods is not None and not refresh:
            return self._methods
        try:
            SU, TU, PU = _wangp()
        except Exception as error:
            return {"available": False, "reason": f"WanGP's post-processing isn't reachable: {error}"}
        context = getattr(SU, "PARAMETER_UI_LATE_POSTPROCESSING", "late_postprocessing")

        def unavailable(check):
            """WanGP's own check for a method at its default setting: why it can't run on this machine (DLSS 5 needs
            an NVIDIA RTX card and Windows 11, say), or "" when it can."""
            try:
                return str(check() or "")
            except Exception as error:
                return str(error)

        def spatial(choices, for_images=False):
            out = []
            for label, method in choices:
                if not method:
                    continue
                try:
                    ratios = [[str(l), float(s)] for l, s in SU.ratio_choices_for_method(method)]
                    default = SU.default_multiplier_for_method(method) if ratios else None
                    value = SU.build_upsampling_value(method, default if default is not None else 1.0) or method
                    out.append({"method": method, "label": str(label), "ratios": ratios, "default": default,
                                "image": not SU.validate_postprocessing_spatial_upsampling(value, 1),
                                "unavailable": unavailable(lambda: SU.validate_postprocessing_spatial_upsampling(value, 1 if for_images else 0)),
                                "description": str(SU.method_description(method) or ""),
                                "params": _params(PU, PU.SPATIAL, method, context)})
                except Exception as error:      # one broken handler shouldn't hide the others
                    print(f"[Video Editor] Enhance: skipped {method}: {error}")
            return out

        video_choices, _ = SU.query_postprocessing_method_choices(image_outputs=False, late_postprocessing=True)
        _, image_only = SU.query_postprocessing_method_choices(image_outputs=True, late_postprocessing=True)
        temporal = []
        for label, method in TU.query_method_choices(enabled_only=False, media_kind=getattr(TU, "MEDIA_VIDEO", "video")):
            if not method:
                continue
            try:
                mult = [[str(l), float(s)] for l, s in TU.multiplier_choices_for_method(method)]
                default = TU.default_multiplier_for_method(method) if mult else None
                value = TU.build_temporal_upsampling_value(method, default if default is not None else 2.0) or method
                temporal.append({"method": method, "label": str(label), "ratios": mult, "default": default,
                                 "unavailable": unavailable(lambda: TU.validate_temporal_upsampling(value)),
                                 "params": _params(PU, PU.TEMPORAL, method, context)})
            except Exception as error:
                print(f"[Video Editor] Enhance: skipped {method}: {error}")
        self._methods = {"available": True, "spatial": spatial(video_choices), "spatialImage": spatial(image_only, True), "temporal": temporal}
        return self._methods

    # ------------------------------------------------------------------ requests
    def _values(self, req):
        """The spatial and temporal values ("method*scale") of a request, checked with WanGP's own validation."""
        SU, TU, _ = _wangp()

        def value(slot, build):
            s = req.get(slot) or {}
            method = str(s.get("method") or "")
            if not method:
                return "", {}
            scale = s.get("scale")
            v = build(method, float(scale) if scale is not None else 1.0) or method
            return v, dict(s.get("params") or {})

        spatial, sp = value("spatial", SU.build_upsampling_value)
        temporal, tp = value("temporal", TU.build_temporal_upsampling_value)
        if not spatial and not temporal:
            raise ValueError("Choose a spatial or a temporal upsampler")
        return SU.normalize_upsampling_value(spatial) if spatial else "", TU.normalize_temporal_upsampling_value(temporal) if temporal else "", sp, tp

    def _validate(self, spatial, temporal, image):
        SU, TU, _ = _wangp()
        error = TU.validate_temporal_upsampling(temporal, source_is_image=image) if temporal else ""
        if not error and spatial:
            error = SU.validate_postprocessing_spatial_upsampling(spatial, 1 if image else 0)
        if error:
            raise ValueError(error)

    def _item(self, media_id):
        item = self.registry.get(media_id)
        if not item or not os.path.isfile(item.get("path") or ""):
            raise ValueError("The clip's media file is missing")
        return item

    def _settings(self, source, spatial, temporal, sp, tp, seed):
        try:
            from shared.api import build_media_postprocessing_settings
            return build_media_postprocessing_settings(source, temporal_upsampling=temporal, spatial_upsampling=spatial,
                                                       spatial_postprocessing_parameters=sp, temporal_postprocessing_parameters=tp, seed=seed)
        except ImportError:
            return {"mode": "edit_postprocessing", "prompt": "Media postprocessing", "image_mode": 0, "video_source": source,
                    "temporal_upsampling": temporal, "spatial_upsampling": spatial, "spatial_postprocessing_parameters": sp,
                    "temporal_postprocessing_parameters": tp, "postprocessing_reference_images": [], "film_grain_intensity": 0,
                    "film_grain_saturation": 0.5, "postprocess_audio": "", "repeat_generation": 1, "batch_size": 1, "seed": seed}

    def preview(self, req):
        """Process the frame at source time t (or a piece `span` seconds long around it)."""
        ok, why = self.host.available()
        if not ok:
            raise ValueError(why)
        item = self._item(req.get("mediaId"))
        spatial, temporal, sp, tp = self._values(req)
        path = item["path"]
        is_image = item.get("kind") == "image"
        duration = float(item.get("duration") or 0)
        t = max(0.0, min(float(req.get("t") or 0), max(0.0, duration - 0.02)))
        span = float(req.get("span") or 0)
        SU, _, _ = _wangp()
        image_ok = not spatial or not SU.validate_postprocessing_spatial_upsampling(spatial, 1)
        still = is_image or (span <= 0 and not temporal and image_ok)
        fps = float(item.get("fps") or 24) or 24
        if still:
            key = hashlib.sha1(f"{item['id']}|{round(t * fps)}".encode()).hexdigest()[:12]
            source = os.path.join(self.previews, f"src_{key}.png")
            if not os.path.isfile(source):
                if is_image:
                    from PIL import Image
                    Image.open(path).convert("RGB").save(source)
                else:
                    extract_frame(path, t, source)
            offset = 0.0
        else:
            span = max(MIN_SPAN, span)
            a = max(0.0, t - span / 2)
            b = min(duration, a + span) if duration else a + span
            a = max(0.0, b - span)
            key = hashlib.sha1(f"{item['id']}|{a:.3f}|{b:.3f}".encode()).hexdigest()[:12]
            source = os.path.join(self.previews, f"src_{key}.mp4")
            if not os.path.isfile(source):
                _run([M.ffmpeg_path(), "-v", "error", "-y", "-ss", f"{a:.4f}", "-t", f"{b - a:.4f}", "-i", path, "-an", "-c:v", "libx264",
                      "-crf", "10", "-preset", "veryfast", "-pix_fmt", "yuv420p", source])
            offset = t - a
        self._validate(spatial, temporal, still)
        # one preview at a time: a newer one replaces any still waiting or running
        for job in list(self.jobs.values()):
            if job["kind"] == "preview" and job["status"] in ("queued", "running"):
                self.cancel(job["id"])
        job = self._job("preview", source=source, offset=offset, still=still, label="")
        task = self._settings(source, spatial, temporal, sp, tp, int(req.get("seed") if req.get("seed") is not None else 1))
        threading.Thread(target=self._run, args=(job["id"], task, True), daemon=True, name=f"video_editor_enhance_{job['id']}").start()
        return self.public(job)

    def render(self, req):
        """Process source seconds a..b of a clip's media (its used part with handles); the result becomes a take."""
        ok, why = self.host.available()
        if not ok:
            raise ValueError(why)
        item = self._item(req.get("mediaId"))
        spatial, temporal, sp, tp = self._values(req)
        is_image = item.get("kind") == "image"
        self._validate(spatial, temporal, is_image)
        duration = float(item.get("duration") or 0)
        job = self._job("render", clipId=req.get("clipId"), label=str(req.get("label") or "Enhanced"), mediaId=item["id"],
                        reqA=float(req.get("a") or 0), reqB=float(req.get("b") or 0))
        if is_image:
            source, a = item["path"], 0.0
        else:
            a = max(0.0, float(req.get("a") or 0) - HANDLE)
            b = min(duration, float(req.get("b") or duration) + HANDLE) if duration else float(req.get("b") or 0) + HANDLE
            if b - a <= 0.02:
                raise ValueError("The clip has no frames to process")
            if a < 0.02 and (not duration or b > duration - 0.02):
                source, a = item["path"], 0.0
            else:
                folder = os.path.join(self.root, job["id"])
                os.makedirs(folder, exist_ok=True)
                source = os.path.join(folder, "source.mp4")
                self._extract(job, [M.ffmpeg_path(), "-v", "error", "-y", "-ss", f"{a:.4f}", "-t", f"{b - a:.4f}", "-i", item["path"], "-c:v", "libx264",
                                   "-crf", "10", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", source])
        job["segStart"] = a
        job["source"] = source
        task = self._settings(source, spatial, temporal, sp, tp, int(req.get("seed") if req.get("seed") is not None else 1))
        threading.Thread(target=self._run, args=(job["id"], task, False), daemon=True, name=f"video_editor_enhance_{job['id']}").start()
        return self.public(job)

    def _extract(self, job, args):
        try:
            _run(args)
        except Exception as error:
            with self.lock:
                self.jobs.pop(job["id"], None)
            raise ValueError(f"Could not cut the clip's part: {error}")

    # ------------------------------------------------------------------ jobs
    def _job(self, kind, **extra):
        job = {"id": uuid.uuid4().hex[:12], "kind": kind, "status": "queued", "progress": 0.0, "message": "Waiting in WanGP's queue…",
               "error": None, "result": None, "created": time.time(), **extra}
        with self.lock:
            self.jobs[job["id"]] = job
            # forget old finished previews
            old = [j for j in self.jobs.values() if j["kind"] == "preview" and j["status"] not in ("queued", "running")]
            for j in sorted(old, key=lambda j: j["created"])[:-6]:
                self.jobs.pop(j["id"], None)
                if j.get("result"):
                    try:
                        os.remove(j["result"])
                    except OSError:
                        pass
        return job

    def _update(self, job_id, **fields):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is not None and job.get("status") != "cancelled":
                job.update(fields)

    def _run(self, job_id, task, preview):
        service = self

        class Callbacks:
            def on_status(self, status):
                text = str(status or "").strip()
                if text:
                    service._update(job_id, message=text)

            def on_progress(self, update):
                try:
                    p = float(getattr(update, "progress", 0) or 0) / 100.0
                except (TypeError, ValueError):
                    p = 0.0
                service._update(job_id, status="running", progress=max(0.0, min(1.0, p)), message=str(getattr(update, "status", "") or "Processing…"))

            def on_preview(self, update):
                pass

        try:
            handle = self.host.submit(task, Callbacks(), edit=True, priority=preview)
            self.handles[job_id] = handle
            if (self.jobs.get(job_id) or {}).get("status") == "cancelled":
                handle.cancel()
            result = handle.result()
            if getattr(result, "cancelled", False) or (self.jobs.get(job_id) or {}).get("status") == "cancelled":
                self._update(job_id, status="cancelled", message="Cancelled")
                for f in getattr(result, "generated_files", None) or []:
                    if preview and os.path.isfile(f):
                        self._discard(f)
                return
            files = [f for f in (getattr(result, "generated_files", None) or []) if os.path.isfile(f)]
            if not getattr(result, "success", False) or not files:
                errors = getattr(result, "errors", None) or []
                message = "; ".join(str(getattr(e, "message", e)) for e in errors) or "WanGP produced no file"
                self._update(job_id, status="error", error=message, message=message)
                return
            media = [f for f in files if os.path.splitext(f)[1].lower() in VIDEO_EXTS + IMAGE_EXTS]
            out = media[0] if media else files[0]
            if preview:
                target = os.path.join(self.previews, f"{job_id}{os.path.splitext(out)[1].lower()}")
                shutil.copyfile(out, target)
                self._discard(out)
                info = {}
                try:
                    probe = M.probe(target)
                    info = {"width": probe.get("width"), "height": probe.get("height"), "fps": probe.get("fps"), "duration": probe.get("duration")}
                except Exception:
                    pass
                self._update(job_id, status="done", progress=1.0, message="Done", result=target, info=info)
            else:
                item = self.registry.register(out)
                self._update(job_id, status="done", progress=1.0, message="Done", result=out, media=self.registry.public(item))
        except Exception as error:
            self._update(job_id, status="error", error=str(error), message=str(error))
        finally:
            self.handles.pop(job_id, None)

    def _discard(self, path):
        """A preview's file in WanGP's outputs: off WanGP's gallery, then deleted."""
        try:
            self.host.forget_output(path)
        except Exception:
            pass
        try:
            os.remove(path)
        except OSError:
            pass

    def cancel(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is None or job["status"] not in ("queued", "running"):
                return {"ok": True}
            job.update(status="cancelled", message="Cancelled")
        handle = self.handles.get(job_id)
        if handle is not None:
            try:
                handle.cancel()
            except Exception:
                pass
        return {"ok": True}

    def dismiss(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
            if job and job["status"] in ("queued", "running"):
                raise ValueError("Still running")
            self.jobs.pop(job_id, None)
        if job and job.get("kind") == "render":
            shutil.rmtree(os.path.join(self.root, job_id), ignore_errors=True)
        return {"ok": True}

    def public(self, job):
        keys = ("id", "kind", "status", "progress", "message", "error", "offset", "still", "clipId", "label", "segStart", "media", "info", "mediaId", "reqA", "reqB")
        return {k: job.get(k) for k in keys if k in job}

    def get(self, job_id):
        job = self.jobs.get(job_id)
        if job is None:
            raise ValueError("Unknown job")
        return self.public(job)

    def list(self):
        return [self.public(j) for j in self.jobs.values() if j["kind"] == "render"]

    def file(self, job_id, which):
        job = self.jobs.get(job_id)
        if job is None:
            raise ValueError("Unknown job")
        path = job.get("source") if which == "original" else job.get("result")
        if not path or not os.path.isfile(path):
            raise ValueError("Not ready")
        return path
