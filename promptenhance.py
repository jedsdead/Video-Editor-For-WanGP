"""The Prompt Enhancer for the editor's prompts (the Generate page, the generate dialog, blocks).

It runs WanGP's own enhancer (exec_prompt_enhancer_engine, the one behind the Media Generator's Enhance / Write button)
for the model the run uses, so it writes in that model's format (an H3 prompt for MiniMax H3, an H3 image prompt for
its image models...) with whichever enhancer is set up in WanGP's Configuration (local or remote). WanGP loads and
releases the enhancer and takes its turn on the GPU. The same route Refmods Studio's Prompt Builder takes."""

import re
import sys
import threading
import time
import uuid


def _wgp():
    for name in ("__main__", "wgp"):
        module = sys.modules.get(name)
        if module is not None and hasattr(module, "exec_prompt_enhancer_engine"):
            return module
    return None


class _Progress:
    """Enough of WangpProgress for the enhancer, read by the page."""

    def __init__(self):
        self.gen = {"abort": False}
        self.done = 0
        self.total = 0
        self.desc = ""

    def __call__(self, value=None, desc=None, total=None, unit=None, **_kwargs):
        if isinstance(value, (tuple, list)) and len(value) == 2:
            self.done, self.total = value
        elif isinstance(value, (int, float)):
            self.done = value
        if desc:
            self.desc = str(desc)
        return self

    def stream_tokens(self, *, token_count=0, max_tokens=0, description="Enhancing", **_kwargs):
        self.done, self.total, self.desc = token_count, max_tokens, description

    def check_cancelled(self):
        if self.gen.get("abort"):
            raise InterruptedError("Stopped")

    def changed(self):
        pass

    def tqdm(self, iterable, *args, **kwargs):
        return iterable


def clean_output(text):
    text = re.sub(r"(?s)<think>.*?</think>", "", str(text or ""))
    text = re.sub(r"(?m)^\s*```[a-zA-Z]*\s*$", "", text)
    text = re.sub(r"^\s*(Here is|Here's)[^\n]*:\s*\n", "", text, flags=re.I)
    return text.strip()


def available(w=None):
    w = w or _wgp()
    if w is None:
        return False, "WanGP's Prompt Enhancer isn't reachable"
    config = getattr(w, "server_config", {}) or {}
    if config.get("enhancer_enabled", 0):
        return True, ""
    try:
        from shared.remote_llm import is_remote_engine, resolve_role_engine
        if is_remote_engine(resolve_role_engine(config, "prompt_enhancer")):
            return True, ""
    except Exception:
        pass
    return False, "No Prompt Enhancer is set up: turn one on in WanGP's Configuration (a local model or a remote LLM)"


def text_mode(w, model_def, image_mode, wanted=""):
    """The enhancer mode for a text-only request: the one picked in the Media Generator (without its image letter)
    when the model offers it, else the model's first text mode."""
    try:
        choices, _default, _def = w.get_prompt_enhancer_choices(model_def, model_def.get("audio_only", False), image_mode, include_disabled=False)
        values = [v for _label, v in choices if v]
    except Exception:
        values = ["T"]
    texts = [v for v in values if "I" not in v and "A" not in v]
    mine = str(wanted or "").replace("I", "").replace("K", "")
    if mine and mine in texts:
        return mine
    return texts[0] if texts else "T"


class PromptEnhancer:
    def __init__(self, host, regen):
        self.host = host
        self.regen = regen
        self.jobs = {}
        self.lock = threading.Lock()

    def status(self):
        ok, reason = available()
        return {"available": ok, "reason": reason}

    def start(self, req):
        prompt = str(req.get("prompt") or "").strip()
        if not prompt:
            raise ValueError("Write something first: the enhancer expands it")
        ok, reason = available()
        if not ok:
            raise ValueError(reason)
        job = {"id": uuid.uuid4().hex[:12], "done": False, "text": "", "error": "", "progress": _Progress(), "created": time.time()}
        with self.lock:
            self.jobs[job["id"]] = job
            for jid in [j for j, v in self.jobs.items() if v["done"] and time.time() - v["created"] > 3600]:
                self.jobs.pop(jid, None)
        threading.Thread(target=self._run, args=(job, req), daemon=True, name=f"video_editor_enhance_{job['id']}").start()
        return {"id": job["id"]}

    def _run(self, job, req):
        try:
            job["text"] = self._enhance(req, job["progress"])
        except InterruptedError:
            job["error"] = "Stopped"
        except Exception as error:
            job["error"] = str(error) or type(error).__name__
        job["done"] = True

    def _enhance(self, req, progress):
        w = _wgp()
        state = self.host._live_state() if self.host is not None else None
        if w is None or not isinstance(state, dict):
            raise RuntimeError("Open the Video Generator tab once, then come back, so the editor can reach WanGP's enhancer")
        # the run's model: given by the page, else from its settings (a preset or the Media Generator's)
        settings = {}
        try:
            settings = self.regen._settings_for(None, True, req.get("preset"), req.get("inline") if isinstance(req.get("inline"), dict) else None) or {}
        except Exception:
            pass
        model_type = req.get("modelType") or settings.get("model_type") or state.get("model_type")
        model_def = dict(w.get_model_def(model_type) or {})
        if not model_def:
            raise RuntimeError("No model to write the prompt for")
        image_mode = 1 if model_def.get("image_outputs") else 0
        mode = text_mode(w, model_def, image_mode, settings.get("prompt_enhancer"))
        if req.get("think"):
            try:
                mode = w.build_prompt_enhancer_value(mode, True)
            except Exception:
                mode = mode + "K"
        EnhancementProgress = getattr(w, "EnhancementProgress", None)
        if EnhancementProgress is None:
            from shared.prompt_enhancer.progress import EnhancementProgress
        kwargs = {"image_prompt_type": "", "video_prompt_type": "", "audio_prompt_type": "",
                  "generation_callbacks": {"stop_requested": lambda: progress.gen["abort"],
                                           "enhancement_progress": EnhancementProgress(progress, progress.stream_tokens)}}
        seconds = float(req.get("seconds") or 0)
        if seconds > 0 and not image_mode:
            fps = float(model_def.get("fps", 16) or 16)
            kwargs.update(video_duration_seconds=seconds, fps=fps, frame_count=int(round(seconds * fps)) + 1, duration_seconds=seconds)
        if settings.get("resolution"):
            kwargs["resolution"] = settings["resolution"]
        prompt = str(req.get("prompt")).replace("@", "(at)")
        result = w.exec_prompt_enhancer_engine(state, model_type, model_def, mode, [prompt], [None], None, bool(image_mode), False, -1,
                                               progress, -1, enhancer_kwargs=kwargs)
        progress.check_cancelled()
        flat = []
        for item in result or []:
            flat.extend(item if isinstance(item, (list, tuple)) else [item])
        text = clean_output(next((x for x in flat if x), ""))
        try:
            text = w.normalize_generated_prompt_lines(text, "") or text
        except Exception:
            pass
        failures = getattr(kwargs["generation_callbacks"]["enhancement_progress"], "failures", None)
        if not text.strip() or text.strip() == prompt.strip():
            raise RuntimeError("The enhancer returned nothing usable" + (f" ({failures})" if failures else "") + ", so the prompt is unchanged")
        return text

    def poll(self, job_id):
        job = self.jobs.get(job_id)
        if job is None:
            return {"done": True, "error": "That enhancement is gone"}
        p = job["progress"]
        return {"done": job["done"], "text": job["text"], "error": job["error"], "progress": {"done": p.done, "total": p.total, "desc": p.desc}}

    def stop(self, job_id):
        job = self.jobs.get(job_id)
        if job is not None:
            job["progress"].gen["abort"] = True
        return {"ok": True}
