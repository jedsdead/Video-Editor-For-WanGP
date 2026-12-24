"""Make a picture: a still from one of WanGP's image models (Flux, Qwen Image, Z-Image...), with the settings of a preset or
of the Media Generator, queued in WanGP's main queue. The pictures go to the project's media bin, ready for start / end
images, references or the timeline."""

import os
import threading
import time
import uuid

from . import regen as RG

IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp")


def is_image_model(model_def):
    return bool((model_def or {}).get("image_outputs"))


class PictureService:
    def __init__(self, registry, data_root, host, regen):
        self.registry = registry
        self.host = host
        self.regen = regen
        self.root = os.path.join(data_root, "pictures")
        os.makedirs(self.root, exist_ok=True)
        self.jobs, self.handles = {}, {}
        self.lock = threading.Lock()

    def _settings(self, req):
        if not req.get("preset") and not req.get("useCurrent", True):
            raise ValueError("Pick the Media Generator's settings or a preset")
        settings = RG.apply_refmod_pick(self.regen._settings_for(None, True, req.get("preset")), req.get("refmods"), req.get("refmodOptions"), req.get("refmodDefaults"))
        model_type = settings.get("model_type")
        model_def = self.host.model_def(model_type) or {}
        if not is_image_model(model_def):
            raise ValueError(f"{self.host.model_name(model_type) or 'This model'} makes videos. Pick an image model (Flux, Qwen Image, "
                             "Z-Image...) in the Video Generator tab, or a preset saved with one.")
        return settings, model_type, model_def

    def prepare(self, req):
        settings, model_type, model_def = self._settings(req)
        return {"model": {"type": model_type, "name": self.host.model_name(model_type)}, "prompt": str(settings.get("prompt") or ""),
                "refs": self.regen._public_refs(settings), "takesRefs": bool(model_def.get("image_ref_choices")),
                "resolution": settings.get("resolution"), "batch": int(settings.get("batch_size") or 1),
                "refmodsArmed": RG.armed_refmods(settings)}

    def submit(self, req):
        ok, reason = self.host.available()
        if not ok:
            raise ValueError(reason)
        settings, model_type, model_def = self._settings(req)
        task = RG.base_settings(settings)
        task, _ = RG.relink_refmods(task)
        task["prompt"] = str(req.get("prompt") or task.get("prompt") or "").strip()
        if not task["prompt"]:
            raise ValueError("Write a prompt first")
        task["image_mode"] = max(1, int(task.get("image_mode") or 1))
        seed = req.get("seed")
        task["seed"] = int(seed) if isinstance(seed, (int, float)) and seed >= 0 else -1
        if req.get("resolution"):
            task["resolution"] = str(req["resolution"])
        if req.get("count"):
            task["batch_size"] = max(1, min(8, int(req["count"])))
        job_id = uuid.uuid4().hex[:12]
        folder = os.path.join(self.root, job_id)
        os.makedirs(folder, exist_ok=True)
        self.regen._apply_refs(task, req, folder)
        if not model_def.get("image_ref_choices"):
            task["image_refs"] = None
        job = {"id": job_id, "kind": "picture", "status": "queued", "progress": 0.0, "message": "Waiting in WanGP's queue…", "error": None,
               "created": time.time(), "model": self.host.model_name(model_type), "prompt": task["prompt"], "media": [], "project": req.get("project"),
               "use": req.get("use")}
        with self.lock:
            self.jobs[job_id] = job
        threading.Thread(target=self._run, args=(job_id, task), daemon=True, name=f"video_editor_picture_{job_id}").start()
        return self.public(job)

    def _update(self, job_id, **fields):
        with self.lock:
            job = self.jobs.get(job_id)
            if job is not None and job.get("status") != "cancelled":
                job.update(fields)

    def _run(self, job_id, task):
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
                service._update(job_id, status="running", progress=max(0.0, min(1.0, p)), message=str(getattr(update, "status", "") or "Generating…"))

            def on_preview(self, update):
                pass

        try:
            handle = self.host.submit(task, Callbacks())
            self.handles[job_id] = handle
            if (self.jobs.get(job_id) or {}).get("status") == "cancelled":
                handle.cancel()
            result = handle.result()
            if getattr(result, "cancelled", False) or (self.jobs.get(job_id) or {}).get("status") == "cancelled":
                self._update(job_id, status="cancelled", message="Cancelled")
                return
            files = [f for f in (getattr(result, "generated_files", None) or []) if os.path.isfile(f) and f.lower().endswith(IMAGE_EXTS)]
            if not getattr(result, "success", False) or not files:
                errors = getattr(result, "errors", None) or []
                message = "; ".join(str(getattr(e, "message", e)) for e in errors) or "WanGP produced no picture"
                self._update(job_id, status="error", error=message, message=message)
                return
            media = [self.registry.public(self.registry.register(f)) for f in files]
            self._update(job_id, status="done", progress=1.0, message="Done", media=media)
        except Exception as error:
            self._update(job_id, status="error", error=str(error), message=str(error))
        finally:
            self.handles.pop(job_id, None)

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
        return {"ok": True}

    def public(self, job):
        return {k: job.get(k) for k in ("id", "kind", "status", "progress", "message", "error", "model", "prompt", "media", "use", "created")}

    def list(self):
        return [self.public(j) for j in sorted(self.jobs.values(), key=lambda j: j["created"])]
