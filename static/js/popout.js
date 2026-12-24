// The viewer in its own window, for a second monitor. The window shows the viewer's picture (copied from it every
// frame, at the project's full resolution while it's open) with the timecode; keys pressed in it work as in the editor
// (Space, J / K / L, arrows...), double-click or F goes full screen there.
import { bus, P } from "./model.js";
import { toast, clock } from "./util.js";
import * as M from "./model.js";

export class ViewerPopout {
  constructor(app) {
    this.app = app;
    this.win = null;
    window.addEventListener("beforeunload", () => this.close());
  }
  get open() { return !!(this.win && !this.win.closed); }

  toggle() { if (this.open) this.close(); else this.show(); }

  close() {
    if (this.win && !this.win.closed) this.win.close();
    this.closed();
  }
  closed() {
    this.win = null;
    this.app.playback.fullBacking = false;
    this.app.playback.layout();
    bus.emit("popout", false);
  }

  show() {
    const w = window.open("", "ve_viewer_popout", "popup,width=1280,height=760");
    if (!w) { toast("The browser blocked the new window: allow pop-ups for this page, then try again", "warn", 8000); return; }
    this.win = w;
    const doc = w.document;
    doc.open();
    doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>Viewer – ${(P()?.name || "Video Editor").replace(/</g, "")}</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden;color:#cfd3da;font:12px/1.3 system-ui,sans-serif}
canvas{position:absolute;left:0;top:0}#tc{position:absolute;left:12px;bottom:10px;padding:3px 8px;border-radius:5px;background:rgba(0,0,0,.55);
font:13px ui-monospace,Consolas,monospace;transition:opacity .3s}#hint{position:absolute;right:12px;bottom:10px;padding:3px 8px;border-radius:5px;
background:rgba(0,0,0,.55);transition:opacity .3s}body.idle #tc,body.idle #hint{opacity:0}body.idle{cursor:none}</style></head>
<body><canvas id="c"></canvas><div id="tc"></div><div id="hint">Space plays · F or double-click: full screen</div></body></html>`);
    doc.close();
    this.app.playback.fullBacking = true;
    this.app.playback.layout();
    bus.emit("popout", true);
    const canvas = doc.getElementById("c"), ctx = canvas.getContext("2d");
    const tc = doc.getElementById("tc");
    const src = this.app.renderer.canvas;
    let idle = 0;
    const wake = () => { doc.body.classList.remove("idle"); clearTimeout(idle); idle = setTimeout(() => doc.body.classList.add("idle"), 2500); };
    wake();
    w.addEventListener("mousemove", wake);
    const fullscreen = () => { if (doc.fullscreenElement) doc.exitFullscreen(); else doc.documentElement.requestFullscreen?.(); };
    w.addEventListener("dblclick", fullscreen);
    // keys work as in the editor: sent on to its window
    for (const type of ["keydown", "keyup"]) w.addEventListener(type, (e) => {
      if (type === "keydown" && (e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); fullscreen(); return; }
      if (e.key === "Escape" && doc.fullscreenElement) return;
      e.preventDefault();
      document.dispatchEvent(new KeyboardEvent(type, { key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat, bubbles: true, cancelable: true }));
    });
    w.addEventListener("pagehide", () => { if (this.win === w) this.closed(); });
    const draw = () => {
      if (w.closed) { if (this.win === w) this.closed(); return; }
      const dpr = w.devicePixelRatio || 1;
      const W = w.innerWidth, H = w.innerHeight;
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
        canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
      }
      const s = P()?.settings || { width: 16, height: 9 };
      const scale = Math.min(canvas.width / s.width, canvas.height / s.height);
      const dw = s.width * scale, dh = s.height * scale;
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = "high";
      try { if (src.width > 2) ctx.drawImage(src, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh); } catch (_) { /* the viewer lost its GPU context */ }
      tc.textContent = clock(M.state.playhead, M.fps());
      w.requestAnimationFrame(draw);
    };
    w.requestAnimationFrame(draw);
    w.focus();
  }
}
