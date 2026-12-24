"""Bridge between the editor's server and the running WanGP: the Media Generator's current settings and WanGP's main
generation queue. Regeneration tasks join that queue like "Add New Prompt To Queue", so they show in WanGP's queue and
progress bar and run after whatever is already waiting."""

import copy
import sys
import time


class WanGPHost:
    def __init__(self, plugin):
        self.plugin = plugin
        self._service = None
        self._current = None
        self._state = None
        self.inbox = []           # files other plugins (or WanGP's right-click menu) handed to the editor

    # Called from the plugin's on_tab_select with the browser's state: WanGP has just saved the Media Generator form
    # into it, so this is the moment to remember the current model and settings.
    def capture(self, state):
        if isinstance(state, dict):
            self._state = state
        try:
            from shared.deepy.hybrid import service_for
            service = service_for(state)
            if service is not None:
                self._service = service
        except Exception:
            pass
        collect = getattr(self.plugin, "collect_current_model_settings_with_media", None)
        if callable(collect):
            try:
                settings = collect(state)
                try:
                    settings = copy.deepcopy(settings)
                except Exception:
                    settings = dict(settings)
                settings.pop("state", None)
                settings["_captured_at"] = time.time()
                self._current = settings
            except Exception as error:
                print(f"[Video Editor] Could not read the Media Generator settings: {error}")

    def _find_service(self):
        if self._service is not None:
            return self._service
        for module in list(sys.modules.values()):
            service = getattr(module, "_deepy_hybrid", None) if module is not None else None
            if service is not None and hasattr(service, "load_inline_queue"):
                self._service = service
                return service
        return None

    def available(self):
        if self._find_service() is None:
            return False, "WanGP's generation queue isn't reachable yet: open the Video Generator tab once, then come back"
        return True, ""

    def current_settings(self):
        return self._current

    def model_def(self, model_type):
        fn = getattr(self.plugin, "get_model_def", None)
        try:
            return fn(model_type) if callable(fn) and model_type else None
        except Exception:
            return None

    def model_name(self, model_type):
        fn = getattr(self.plugin, "get_model_name", None)
        try:
            return fn(model_type) if callable(fn) and model_type else (model_type or "")
        except Exception:
            return model_type or ""

    def submit(self, settings, callbacks, plugin_data=None, edit=False, priority=False):
        """edit: a post-processing edit of a file (Enhance), whose edit_ mode is kept. priority: the task goes to the front of
        WanGP's queue, and its file is not added to WanGP's gallery (Enhance previews)."""
        service = self._find_service()
        if service is None:
            raise RuntimeError("WanGP's generation queue isn't reachable")
        try:
            from . import h3pins
            h3pins.ensure_installed()   # make sure our job hooks are still the outermost ones
        except Exception:
            pass
        from shared.api import WanGPSession
        session = WanGPSession(webui_state=service._state, console_output=False, console_isatty=False, webui_append=not priority)
        session._gradio_webui_context = {"load_queue": service.load_inline_queue}
        if not edit and str(settings.get("mode", "") or "").startswith("edit_"):
            # the Media Generator's settings still hold the mode of a post-processing / remux edit made there: WanGP
            # would take this generation for that edit (and fail on its missing source)
            settings = {**settings, "mode": ""}
        task = {"params": settings, "plugin_data": dict(plugin_data or {})}
        return session.submit_task(task, callbacks=callbacks)

    def forget_output(self, path):
        """Take a file WanGP has just made off its Images / Videos gallery (an Enhance preview); best effort."""
        try:
            import os
            service = self._find_service()
            module = sys.modules.get("wgp") or sys.modules.get("__main__")
            if service is None or module is None or not hasattr(module, "lock"):
                return
            gen = service._state.get("gen") or {}
            target = os.path.normcase(os.path.abspath(path))
            with module.lock:
                files, settings = gen.get("file_list"), gen.get("file_settings_list")
                if not isinstance(files, list):
                    return
                for i in range(len(files) - 1, -1, -1):
                    if os.path.normcase(os.path.abspath(str(files[i]))) == target:
                        files.pop(i)
                        if isinstance(settings, list) and i < len(settings):
                            settings.pop(i)
                        selected = gen.get("selected")
                        if isinstance(selected, int) and selected >= len(files):
                            gen["selected"] = len(files) - 1
            changed = getattr(service, "host_changed", None)
            if callable(changed):
                changed()
        except Exception:
            pass

    # ------------------------------------------------------------------ Media Generator hand-off
    def _live_state(self):
        if self._state is not None:
            return self._state
        service = self._find_service()
        return getattr(service, "_state", None)

    def generator_target(self):
        """(settings dict WanGP's form is filled from, model_type, model_def), for the model now in the Media Generator."""
        state = self._live_state()
        get = getattr(self.plugin, "get_current_model_settings", None)
        if not isinstance(state, dict) or not callable(get):
            raise ValueError("WanGP's Media Generator isn't reachable: open the Video Editor from its tab in WanGP")
        model_type = state.get("model_type") if state.get("active_form", "add") == "add" else state.get("edit_model_type")
        if not model_type:
            raise ValueError("No model is selected in the Media Generator")
        return get(state), model_type, self.model_def(model_type) or {}

    def generator_caps(self):
        from . import sendgen
        try:
            _settings, model_type, model_def = self.generator_target()
        except ValueError as error:
            return {"available": False, "reason": str(error)}
        return {"available": True, "model": self.model_name(model_type), "fps": float(model_def.get("fps", 16) or 16),
                "can": sendgen.capabilities(model_def)}

    def send_to_generator(self, target, path, position=None):
        from . import sendgen
        settings, model_type, model_def = self.generator_target()
        name = self.model_name(model_type)
        note = sendgen.apply(settings, model_def, target, path, position, model_name=name)
        return f"{name}: {note}"

    def h3_status(self):
        try:
            from . import h3pins
            return h3pins.status()
        except Exception as error:
            return {"installed": False, "problems": [repr(error)]}
