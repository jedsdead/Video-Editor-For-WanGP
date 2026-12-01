// Source viewer: the media bin's own little player for the selected item. Scrub through a clip, mark an in and an out
// point (I / O, or the buttons) and drag the marked part onto the timeline instead of the whole file. The marks are
// kept with the media item in the project (undoable), shown on its tile, and cleared from the tile's right-click menu.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { el, clock, clamp } from "./util.js";

export class SourceViewer {
  constructor(app) {
    this.app = app;
    this.item = null;
    this.video = el("video", { playsInline: true, preload: "auto" });
    this.video.addEventListener("timeupdate", () => this.paintTime());
    this.video.addEventListener("seeked", () => this.paintTime());
    this.video.addEventListener("loadedmetadata", () => this.paintTime());
    this.video.addEventListener("play", () => { this.playBtn.textContent = "❚❚"; this.loop(); });
    this.video.addEventListener("pause", () => { this.playBtn.textContent = "▶"; this.paintTime(); });
    this.picture = el("div.sv-picture", { title: "Drag onto the timeline to add the marked part (or all of it)",
      onpointerdown: (e) => this.drag(e), ondblclick: () => this.toggle() }, this.video, el("div.sv-audio", {}, "♪"));
    this.range = el("div.sv-range");
    this.head = el("div.sv-head");
    this.bar = el("div.sv-bar", { title: "Click or drag to scrub" }, this.range, this.head);
    this.bar.addEventListener("pointerdown", (e) => this.scrub(e));
    this.timeLabel = el("span.sv-time", {});
    this.markLabel = el("span.sv-marks", {});
    this.playBtn = el("button.small.icon", { title: "Play / pause (Space)", onclick: () => this.toggle() }, "▶");
    const btn = (text, title, fn) => el("button.small", { title, onclick: fn }, text);
    this.node = el("div.source-viewer", { tabindex: 0, hidden: true },
      el("div.sv-title", {}, this.name = el("span.sv-name", {}), el("button.small.icon", { title: "Close the source viewer", onclick: () => this.hide() }, "✕")),
      this.picture, this.bar,
      el("div.sv-controls", {},
        btn("◀", "Back a frame (←)", () => this.step(-1)), this.playBtn, btn("▶|", "Forward a frame (→)", () => this.step(1)),
        this.timeLabel,
        btn("In", "Mark in at this frame (I)", () => this.mark("in")),
        btn("Out", "Mark out at this frame (O)", () => this.mark("out")),
        btn("Clear", "Clear the in and out points (Alt+X)", () => this.clearMarks()),
        el("span.sv-grip", { title: "Drag onto the timeline to add the marked part", onpointerdown: (e) => this.drag(e) }, "⠿ Drag")),
      this.markLabel);
    this.node.addEventListener("keydown", (e) => this.key(e));
    bus.on("media-selected", (id) => this.show(P().media[id]));
    bus.on("change", () => this.item && this.paintMarks());
    bus.on("project", () => { if (this.item && !P()?.media[this.item.id]) this.hide(); });
    bus.on("playstate", (playing) => { if (playing) this.video.pause(); });
  }

  fps() { return this.item?.fps || M.fps(); }
  duration() { return this.item?.duration || this.video.duration || 0; }

  show(item) {
    if (!item || !["video", "audio"].includes(item.kind) || item.missing) { this.hide(); return; }
    if (this.item?.id !== item.id) {
      this.video.pause();
      this.item = item;
      this.video.src = this.app.playback.url(item, false, "video");
      this.video.currentTime = M.markedRange(item).a;
      this.name.textContent = item.name;
      this.node.classList.toggle("audio", item.kind === "audio");
    }
    this.node.hidden = false;
    this.paintMarks();
    this.paintTime();
  }

  hide() {
    this.video.pause();
    this.node.hidden = true;
    this.item = null;
    this.video.removeAttribute("src");
    this.video.load();
  }

  current() { return clamp(this.video.currentTime || 0, 0, this.duration()); }
  seek(t) { this.video.currentTime = clamp(Math.round(t * this.fps()) / this.fps(), 0, Math.max(0, this.duration() - 1 / this.fps())); this.paintTime(); }
  step(n) { this.video.pause(); this.seek(this.current() + n / this.fps()); }
  toggle() {
    if (!this.item) return;
    if (this.video.paused) {
      this.app.playback.pause();
      const r = M.markedRange(this.item);
      if (r.marked && (this.current() < r.a || this.current() >= r.b - 1 / this.fps())) this.video.currentTime = r.a;
      this.video.play().catch(() => {});
    } else this.video.pause();
  }
  loop() {   // stop at the out point, and keep the playhead moving smoothly
    if (this.video.paused || !this.item) return;
    const r = M.markedRange(this.item);
    if (r.marked && this.current() >= r.b) { this.video.pause(); this.seek(r.b - 1 / this.fps()); return; }
    this.paintTime();
    requestAnimationFrame(() => this.loop());
  }

  scrub(e) {
    if (!this.item || e.button !== 0) return;
    this.video.pause();
    const rect = this.bar.getBoundingClientRect();
    const at = (ev) => this.seek(clamp((ev.clientX - rect.left) / rect.width, 0, 1) * this.duration());
    at(e);
    const move = (ev) => at(ev);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  mark(which) {
    if (!this.item || state.readOnly) return;
    const t = this.current(), id = this.item.id, f = 1 / this.fps();
    M.edit(which === "in" ? "Mark in" : "Mark out", () => {
      const item = P().media[id];
      if (which === "in") { item.markIn = t; if (item.markOut != null && item.markOut <= t + f / 2) item.markOut = null; }
      else { item.markOut = Math.min(this.duration(), t + f); if (item.markIn != null && item.markIn >= item.markOut - f / 2) item.markIn = null; }
    });
    bus.emit("media");
  }
  clearMarks() {
    if (!this.item) return;
    clearMediaMarks(this.item.id, "both");
  }

  key(e) {
    const k = e.key.toLowerCase();
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.ctrlKey || e.metaKey) return;
    if (k === " ") { done(); this.toggle(); }
    else if (k === "i") { done(); this.mark("in"); }
    else if (k === "o") { done(); this.mark("out"); }
    else if (k === "x" && e.altKey) { done(); this.clearMarks(); }
    else if (k === "arrowleft") { done(); this.step(e.shiftKey ? -10 : -1); }
    else if (k === "arrowright") { done(); this.step(e.shiftKey ? 10 : 1); }
    else if (k === "home") { done(); this.video.pause(); this.seek(M.markedRange(this.item).a); }
    else if (k === "end") { done(); this.video.pause(); this.seek(M.markedRange(this.item).b - 1 / this.fps()); }
  }

  drag(e) {
    if (!this.item || e.button !== 0) return;
    this.video.pause();
    this.app.bin.pointerDrag(e, P().media[this.item.id]);
  }

  paintTime() {
    if (!this.item) return;
    const d = this.duration(), t = this.current(), fps = this.fps();
    this.head.style.left = `${d ? (t / d) * 100 : 0}%`;
    this.timeLabel.textContent = `${clock(t, fps)} / ${clock(d, fps)}`;
  }
  paintMarks() {
    const item = this.item && P().media[this.item.id];
    if (!item) return;
    const d = this.duration(), r = M.markedRange(item), fps = this.fps();
    this.range.style.left = `${d ? (r.a / d) * 100 : 0}%`;
    this.range.style.width = `${d ? ((r.b - r.a) / d) * 100 : 100}%`;
    this.range.classList.toggle("marked", r.marked);
    this.markLabel.textContent = r.marked ? `In ${clock(r.a, fps)} · Out ${clock(Math.max(r.a, r.b - 1 / fps), fps)} · ${clock(r.b - r.a, fps)} goes onto the timeline`
      : "Mark in (I) and out (O) to add only part of the clip; Space plays, ← → step";
  }
}

export function clearMediaMarks(id, which) {
  M.edit(which === "both" ? "Clear in/out points" : which === "in" ? "Clear in point" : "Clear out point", () => {
    const item = P().media[id];
    if (which !== "out") delete item.markIn;
    if (which !== "in") delete item.markOut;
  });
  bus.emit("media");
}
