"""Video Editor plugin: a WanGP tab hosting a full non-linear editor served as a plugin web app."""

import gradio as gr

from shared.utils.plugins import WAN2GPPlugin

WEB_PATH = "/video_editor"


class VideoEditorPlugin(WAN2GPPlugin):
    def __init__(self):
        super().__init__()
        self.name = "Video Editor"
        self.version = "5.3.2"
        self.description = ("Multi-track video editor: magnetic or free timeline, blade and range tools, transitions, "
                            "colour wheels, scopes, audio mixer, speed ramps with optical flow and export.")

    def setup_ui(self):
        self.request_global("server_config")
        for name in ("get_model_def", "get_model_name", "collect_current_model_settings_with_media", "get_current_model_settings"):
            self.request_global(name)
        # the Media Generator's form refresh and the main tabs: "Send to the Video Generator" refills the form and opens it
        for name in ("state", "main_tabs", "refresh_form_trigger"):
            self.request_component(name)
        from . import inbox
        inbox.register(self)
        self.add_custom_js(inbox.MENU_JS)
        self.add_tab(tab_id="video_editor", label="Video Editor", component_constructor=self.create_ui)
        self.register_web_app(WEB_PATH, self.create_web_app)

    def _host(self):
        if getattr(self, "_wangp_host", None) is None:
            from .host import WanGPHost
            self._wangp_host = WanGPHost(self)
        return self._wangp_host

    def _data_root(self):
        import os
        config = self._config() or {}
        return os.path.join(os.path.abspath(config.get("save_path") or "outputs"), "video_editor")

    def _install_h3(self):
        """The H3 latent add-on: saves latents with every H3 video and applies the editor's pins."""
        if getattr(self, "_h3_installed", False):
            return
        self._h3_installed = True
        try:
            from . import h3pins
            h3pins.install(self, self._data_root())
        except Exception as error:
            print(f"[Video Editor] H3 latent add-on not installed: {error!r}")

    def post_ui_setup(self, components):
        self._install_h3()
        try:
            import os
            from . import inbox
            inbox.register(self, os.path.join(self._data_root(), "received"))
        except Exception as error:
            print(f"[Video Editor] inbox: {error}")
        return {}

    def on_tab_select(self, state):
        try:
            self._host().capture(state)
        except Exception as error:
            print(f"[Video Editor] {error}")
        try:
            from . import inbox
            inbox.drain_state(state, self._host())
        except Exception as error:
            print(f"[Video Editor] inbox: {error}")

    def _config(self):
        return getattr(self, "server_config", None) or {}

    def create_ui(self):
        # .wangp-addon-web-view: WanGP's own full screen (its button sits in the editor's top bar) sizes the frame.
        # ?embedded=1: with the editor registered for WanGP's navigation, the bare folder URL is WanGP's own page
        # opened on the editor (what full screen and a reload use); the frame asks for the editor itself.
        gr.HTML(
            f'<div class="wangp-addon-web-view"><iframe src="{WEB_PATH}/?embedded=1" title="Video Editor" '
            'style="width:100%;height:calc(100vh - 150px);min-height:640px;border:0;border-radius:8px;background:#16171b" '
            'allow="fullscreen; autoplay; clipboard-write"></iframe></div>'
        )
        self._bridge_ui()

    def _bridge_ui(self):
        """A hidden box the editor writes to after it has changed the Media Generator's settings (Send to the Video
        Generator): WanGP refills its form from them and switches to its tab."""
        state, tabs, refresh = (getattr(self, name, None) for name in ("state", "main_tabs", "refresh_form_trigger"))
        if state is None or tabs is None or refresh is None:
            print("[Video Editor] Send to the Video Generator isn't available: WanGP didn't hand over its form refresh")
            return
        import time
        bridge = gr.Textbox(visible=False, elem_id="video_editor_bridge", interactive=True)

        def go(_value, state):
            return str(time.time()), gr.Tabs(selected="media_gen")

        bridge.change(go, inputs=[bridge, state], outputs=[refresh, tabs], show_progress="hidden")

    def create_web_app(self):
        from .server import create_app
        self._install_h3()
        return create_app(self._config, host=self._host())
