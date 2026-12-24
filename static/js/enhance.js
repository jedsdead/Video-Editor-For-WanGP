// Enhance: run one of WanGP's spatial / temporal upsamplers (DLSS 5 Neural Rendering, SeedVR2, FlashVSR, Lanczos,
// RIFE...) on a clip. The window previews the frame at the playhead (or a short piece around it) with the chosen
// settings, compared with the original by a wipe; Render clip processes the part of the clip in use (plus handles)
// and adds the result to the clip as a take. See enhance.py.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, modal, toast, timecode, clamp } from "./util.js";

const PREFS = "ve.enhance.v1";
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || "{}"); } catch (_) { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS, JSON.stringify(p)); } catch (_) { /* storage blocked */ } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// A clip can be enhanced when it shows a video or picture file.
export function canEnhance(clip) {
  if (!clip || M.trackKind(clip.trackId) !== "video" || M.isGenerator(clip)) return false;
  const item = M.mediaOf(clip);
  return !!(item && (item.kind === "video" || item.kind === "image") && !item.missing);
}

// ------------------------------------------------------------------ render jobs → takes
export class EnhanceJobs {
  constructor(app) {
    this.app = app;
    this.jobs = new Map();
    this.applying = new Set();
    this.timer = null;
    this.load();
  }

  async load() {
    try {
      for (const job of await api("api/enhance/jobs")) this.jobs.set(job.id, job);
      if (this.jobs.size) this.poll();
    } catch (_) { /* not inside WanGP */ }
  }

  add(job) {
    this.jobs.set(job.id, job);
    this.poll();
  }

  poll() {
    if (this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      for (const job of [...this.jobs.values()]) {
        if (job.status === "done" || job.status === "error" || job.status === "cancelled") { this.finish(job); continue; }
        try { const j = await api(`api/enhance/jobs/${job.id}`); this.jobs.set(j.id, j); if (j.status !== job.status || j.status !== "running") this.finish(j); }
        catch (_) { this.jobs.delete(job.id); }
      }
      bus.emit("enhance-jobs");
      if ([...this.jobs.values()].some(j => j.status === "queued" || j.status === "running")) this.poll();
    }, 1500);
  }

  running(clipId) {
    return [...this.jobs.values()].find(j => j.clipId === clipId && (j.status === "queued" || j.status === "running")) || null;
  }

  async finish(job) {
    if (this.applying.has(job.id)) return;
    if (job.status === "error") { toast(`Enhance failed: ${job.error || "unknown error"}`, "error", 8000); }
    else if (job.status === "done" && job.media) {
      this.applying.add(job.id);
      this.app.bin.register([job.media], null);
      const clip = M.getClip(job.clipId);
      if (!clip) toast(`Enhanced clip ready: ${job.media.name} (its clip is gone, so it is in the Media panel)`);
      else {
        const still = job.media.kind === "image";
        const a = Number(job.reqA) || 0, b = Number(job.reqB) || 0;
        const length = still ? Math.abs(clip.out - clip.in) : Math.max(M.frameDur(), b - a);
        const inT = still ? Math.min(clip.in, clip.out) : Math.max(0, a - (job.segStart || 0));
        M.edit("Add enhanced take", () => M.addTake(clip.id, { mediaId: job.media.id, in: inT, length, label: job.label || "Enhanced", audio: "keep", jobId: job.id }));
        toast(`“${job.label}” added as a take to ${clip.name || "the clip"} (switch back in its Takes menu)`);
      }
    } else if (job.status !== "cancelled") return;
    try { await api(`api/enhance/jobs/${job.id}/dismiss`, { method: "POST" }); } catch (_) { /* gone */ }
    this.jobs.delete(job.id);
    this.applying.delete(job.id);
  }
}

// ------------------------------------------------------------------ the Enhance window
export async function openEnhance(app, clipId) {
  const clip0 = M.getClip(clipId);
  if (!canEnhance(clip0)) { toast("Enhance works on video and picture clips", "warn"); return; }
  if (app.enhanceJobs?.running(clipId)) { toast("This clip is already being enhanced", "warn"); return; }
  app.playback?.pause?.();
  let methods;
  try { methods = await api("api/enhance/methods"); } catch (e) { toast(`Enhance unavailable: ${e.message}`, "error"); return; }
  if (!methods.available) { toast(methods.reason || "Enhance needs the editor running inside WanGP", "warn", 6000); return; }
  new EnhanceWindow(app, clipId, methods);
}

class EnhanceWindow {
  constructor(app, clipId, methods) {
    this.app = app;
    this.clipId = clipId;
    const clip = M.getClip(clipId);
    this.item = M.mediaOf(clip);
    this.still = this.item.kind === "image" || M.isStill(clip);
    this.spatialList = this.item.kind === "image" ? [...methods.spatial.filter(m => m.image), ...methods.spatialImage] : methods.spatial;
    this.temporalList = this.still ? [] : methods.temporal;
    this.prefs = loadPrefs();
    this.values = { spatial: this.prefs.spatial || {}, temporal: this.prefs.temporal || {} };   // {method, scale, params: {method: {...}}}
    this.span = this.prefs.span || 0;
    this.auto = this.prefs.auto !== false;
    this.mode = "wipe";
    this.wipe = 0.5;
    this.job = null;
    this.result = null;           // the last finished preview: {job, url, origUrl, video, tau}
    const dur = M.clipDur(clip);
    this.dur = dur;
    this.tau = this.still ? 0 : clamp(state.playhead - clip.start, 0, Math.max(0, dur - M.frameDur()));
    this.build();
    this.showOriginal();
    if (this.auto && this.ready()) this.schedule(50);
  }

  get clip() { return M.getClip(this.clipId); }
  fps() { return M.fps() || 24; }
  srcAt(tau) { return M.srcTime(this.clip, tau); }

  // ---------------------------------------------------------------- layout
  build() {
    const origUrl = `api/media/${this.item.id}/original?v=${encodeURIComponent(this.item.id)}`;
    this.origMedia = this.item.kind === "image" ? el("img.en-layer", { src: origUrl, draggable: false })
      : el("video.en-layer", { src: origUrl, muted: true, preload: "auto", playsInline: true });
    this.origPiece = el("video.en-layer", { muted: true, loop: true, playsInline: true, style: { display: "none" } });
    this.origStill = el("img.en-layer", { draggable: false, style: { display: "none" } });
    this.enhVideo = el("video.en-layer", { muted: true, loop: true, playsInline: true, style: { display: "none" } });
    this.enhImg = el("img.en-layer", { draggable: false, style: { display: "none" } });
    this.enhBox = el("div.en-enh", {}, this.enhImg, this.enhVideo);
    this.wipeLine = el("div.en-wipe");
    this.badge = el("div.en-badge");
    this.labels = el("div.en-labels", {}, el("span", {}, "Original"), el("span", {}, "Enhanced"));
    this.stage = el("div.en-stage", {}, this.origMedia, this.origPiece, this.origStill, this.enhBox, this.wipeLine, this.labels, this.badge);
    this.stage.addEventListener("pointerdown", (e) => this.dragWipe(e));

    const modeBtn = (id, label, title) => el("button.small", { title, onclick: () => { this.mode = id; this.layout(); } }, label);
    this.modeBtns = { wipe: modeBtn("wipe", "Wipe", "Original on the left, enhanced on the right: drag across the picture to move the line"),
                      orig: modeBtn("orig", "Original", "The clip as it is"), enh: modeBtn("enh", "Enhanced", "The preview of the enhanced clip") };
    this.scrub = el("input.en-scrub", { type: "range", min: 0, max: Math.max(0.001, this.dur), step: 1 / this.fps(), value: this.tau, disabled: this.still });
    this.scrub.addEventListener("input", () => { this.tau = parseFloat(this.scrub.value); this.showOriginal(); });
    this.scrub.addEventListener("change", () => { if (this.auto && this.ready()) this.schedule(250); });
    this.tc = el("span.en-tc");
    const step = (n) => el("button.small", { disabled: this.still, title: n < 0 ? "Previous frame" : "Next frame",
      onclick: () => { this.tau = clamp(this.tau + n / this.fps(), 0, Math.max(0, this.dur - M.frameDur())); this.scrub.value = this.tau; this.showOriginal(); if (this.auto && this.ready()) this.schedule(400); } }, n < 0 ? "◀" : "▶");
    const bar = el("div.en-bar", {}, step(-1), step(1), this.scrub, this.tc, el("div.spacer"), this.modeBtns.wipe, this.modeBtns.orig, this.modeBtns.enh);

    // settings
    this.side = el("div.en-side");
    this.spatialBox = el("div");
    this.temporalBox = el("div");
    this.spanSel = el("select", { title: "What the preview processes. DLSS 5 Neural Rendering and temporal upsamplers use the motion between frames, so a short piece shows them best.",
      onchange: () => { this.span = parseFloat(this.spanSel.value); this.persist(); if (this.auto && this.ready()) this.schedule(200); } },
      el("option", { value: 0 }, "The frame at the playhead"), el("option", { value: 1 }, "1 second around the playhead"), el("option", { value: 2 }, "2 seconds around the playhead"));
    this.spanSel.value = String(this.span);
    this.autoBox = el("input", { type: "checkbox", checked: this.auto, onchange: () => { this.auto = this.autoBox.checked; this.persist(); if (this.auto && this.ready()) this.schedule(100); } });
    this.status = el("div.en-status");
    this.bar = el("div.en-progress", {}, el("i"));
    this.previewBtn = el("button", { onclick: () => this.preview() }, "Preview");
    this.renderBtn = el("button.primary", { onclick: () => this.render(), title: "Process the part of the clip in use (and half a second each side) and add it to the clip as a take" }, "Render clip");
    this.side.append(
      el("div.en-sec", {}, el("h4", {}, "Spatial upscaler"), this.spatialBox),
      this.temporalList.length ? el("div.en-sec", {}, el("h4", {}, "Temporal upsampler"), this.temporalBox) : null,
      el("div.en-sec", {}, el("h4", {}, "Preview"),
        this.still ? null : el("div.field.wide", {}, el("label", {}, "Process"), this.spanSel),
        el("label.en-check", {}, this.autoBox, "Preview when a setting changes")),
      el("div.en-sec", {}, this.status, this.bar),
      el("div.en-actions", {}, this.previewBtn, el("div.spacer"), this.renderBtn),
      el("div.en-note.dim", {}, "Runs in WanGP's queue. Previews go to the front of it; the render waits its turn and becomes a take you can switch back from in the clip's Takes menu."));
    this.slot("spatial");
    this.slot("temporal");

    const body = el("div.en-body", {}, el("div.en-main", {}, this.stage, bar), this.side);
    this.m = modal({ title: `Enhance — ${this.clip.name || this.item.name}`, body, onClose: () => this.close() });
    this.m.box.classList.add("enhance");
    this.layout();
  }

  // one slot's selector, scale and settings
  slot(kind) {
    const box = kind === "spatial" ? this.spatialBox : this.temporalBox;
    const list = kind === "spatial" ? this.spatialList : this.temporalList;
    box.replaceChildren();
    if (!list.length) { if (kind === "spatial") box.append(el("div.dim", {}, "WanGP offers no upscaler here.")); return; }
    const v = this.values[kind];
    const def = list.find(m => m.method === v.method && !m.unavailable);
    if (!def) v.method = "";
    const sel = el("select", { onchange: () => { v.method = sel.value; v.scale = null; this.changed(); this.slot(kind); } },
      el("option", { value: "" }, "None"),
      list.map(m => el("option", { value: m.method, disabled: !!m.unavailable, title: m.unavailable || m.description || "" },
        m.unavailable ? `${m.label} (unavailable here)` : m.label)));
    sel.value = v.method || "";
    box.append(el("div.field.wide", {}, el("label", {}, "Method"), sel));
    const off = list.filter(m => m.unavailable);
    if (off.length) box.append(el("div.en-desc.dim", { title: off.map(m => `${m.label}: ${m.unavailable}`).join("\n") },
      `${off.length} can't run on this machine (hover for why)`));
    if (!def) return;
    if (def?.description) box.append(el("div.en-desc.dim", {}, def.description));
    if (def.ratios?.length) {
      if (v.scale == null || !def.ratios.some(r => r[1] === v.scale)) v.scale = def.default ?? def.ratios[0][1];
      const rs = el("select", { onchange: () => { v.scale = parseFloat(rs.value); this.changed(); } }, def.ratios.map(([l, s]) => el("option", { value: s }, l)));
      rs.value = String(v.scale);
      box.append(el("div.field.wide", {}, el("label", {}, kind === "spatial" ? "Scale" : "Multiplier"), rs));
    }
    v.params ||= {};
    const pv = v.params[def.method] ||= {};
    for (const p of def.params || []) {
      if (pv[p.name] === undefined) pv[p.name] = p.default;
      box.append(this.paramField(p, pv));
    }
  }

  paramField(p, pv) {
    const tip = p.description || undefined;
    if (p.kind === "slider") {
      const val = el("span.val");
      const show = () => { val.textContent = Number(pv[p.name]).toFixed(p.step < 1 ? Math.min(3, String(p.step).split(".")[1]?.length || 2) : 0); };
      const input = el("input", { type: "range", min: p.min, max: p.max, step: p.step || 1, value: pv[p.name] ?? p.default, title: tip });
      input.addEventListener("input", () => { pv[p.name] = parseFloat(input.value); show(); });
      input.addEventListener("change", () => this.changed());
      input.addEventListener("dblclick", () => { pv[p.name] = p.default; input.value = p.default; show(); this.changed(); });
      show();
      return el("div.field", {}, el("label", { title: tip }, p.label), input, val);
    }
    if (p.kind === "dropdown") {
      const choices = p.choices || [];
      const sel = el("select", { title: tip, onchange: () => { pv[p.name] = choices[+sel.value]?.[1]; this.changed(); } },
        choices.map(([l], i) => el("option", { value: i }, l)));
      const at = choices.findIndex(c => JSON.stringify(c[1]) === JSON.stringify(pv[p.name]));
      sel.value = String(Math.max(0, at));
      if (at < 0 && choices.length) pv[p.name] = choices[0][1];
      return el("div.field.wide", {}, el("label", { title: tip }, p.label), sel);
    }
    if (p.kind === "checkbox") {
      const cb = el("input", { type: "checkbox", checked: !!pv[p.name], onchange: () => { pv[p.name] = cb.checked; this.changed(); } });
      return el("label.en-check", { title: tip }, cb, p.label);
    }
    const input = (p.lines || 1) > 1 ? el("textarea", { rows: p.lines, title: tip }) : el("input", { type: "text", title: tip });
    input.value = pv[p.name] ?? "";
    input.addEventListener("change", () => { pv[p.name] = input.value; this.changed(); });
    return el("div.field.wide", {}, el("label", { title: tip }, p.label), input);
  }

  persist() { savePrefs({ spatial: this.values.spatial, temporal: this.values.temporal, span: this.span, auto: this.auto }); }

  changed() {
    this.persist();
    if (this.auto && this.ready()) this.schedule(700);
    else if (!this.ready()) this.setStatus("Choose a spatial or a temporal upscaler.");
  }

  ready() { return !!(this.values.spatial.method || this.values.temporal.method); }

  request() {
    const one = (kind) => {
      const v = this.values[kind];
      if (!v.method || !(kind === "spatial" ? this.spatialList : this.temporalList).some(m => m.method === v.method && !m.unavailable)) return null;
      return { method: v.method, scale: v.scale, params: (v.params || {})[v.method] || {} };
    };
    return { spatial: one("spatial"), temporal: one("temporal") };
  }

  // A take label like "DLSS 5 NR ×2 + RIFE ×2".
  takeLabel() {
    const parts = [];
    for (const kind of ["spatial", "temporal"]) {
      const v = this.values[kind];
      const def = (kind === "spatial" ? this.spatialList : this.temporalList).find(m => m.method === v.method);
      if (!def) continue;
      const r = def.ratios?.find(x => x[1] === v.scale);
      parts.push(r && def.ratios.length > 1 ? `${def.label} ${r[0]}` : def.label);
    }
    return parts.join(" + ") || "Enhanced";
  }

  // ---------------------------------------------------------------- viewing
  layout() {
    for (const [id, b] of Object.entries(this.modeBtns)) b.classList.toggle("active", this.mode === id);
    const fresh = this.result && Math.abs(this.result.tau - this.tau) < 0.5 / this.fps();
    const showEnh = !!this.result && this.mode !== "orig";
    this.enhBox.style.display = showEnh ? "" : "none";
    this.enhBox.style.clipPath = this.mode === "wipe" ? `inset(0 0 0 ${this.wipe * 100}%)` : "none";
    this.wipeLine.style.display = showEnh && this.mode === "wipe" ? "" : "none";
    this.wipeLine.style.left = `${this.wipe * 100}%`;
    this.labels.style.display = showEnh && this.mode === "wipe" ? "" : "none";
    this.enhBox.classList.toggle("stale", !!this.result && !fresh);
    this.tc.textContent = this.still ? "" : timecode(this.tau, this.fps());
  }

  dragWipe(e) {
    if (this.mode !== "wipe" || !this.result) return;
    const rect = this.stage.getBoundingClientRect();
    const move = (ev) => { this.wipe = clamp((ev.clientX - rect.left) / rect.width, 0, 1); this.layout(); };
    move(e);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // the original at the scrub position (the preview's own source while it is showing)
  showOriginal() {
    const fresh = this.result && Math.abs(this.result.tau - this.tau) < 0.5 / this.fps();
    this.origPiece.style.display = fresh && this.result.video ? "" : "none";
    this.origStill.style.display = fresh && !this.result.video ? "" : "none";
    this.origMedia.style.display = fresh ? "none" : "";
    if (!fresh && this.origMedia.tagName === "VIDEO") {
      const t = clamp(this.srcAt(this.tau), 0, Math.max(0, (this.item.duration || 0) - 0.02));
      if (this.origMedia.readyState >= 1) this.origMedia.currentTime = t;
      else this.origMedia.addEventListener("loadedmetadata", () => { this.origMedia.currentTime = clamp(this.srcAt(this.tau), 0, Math.max(0, (this.item.duration || 0) - 0.02)); }, { once: true });
    }
    this.layout();
  }

  setStatus(text, progress = null, cls = "") {
    this.status.textContent = text;
    this.status.className = `en-status ${cls}`;
    this.bar.style.visibility = progress == null ? "hidden" : "visible";
    this.bar.firstChild.style.width = `${Math.round((progress || 0) * 100)}%`;
  }

  schedule(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.preview(), ms);
  }

  async preview() {
    clearTimeout(this.timer);
    if (!this.ready()) { this.setStatus("Choose a spatial or a temporal upscaler."); return; }
    const tau = this.tau;
    const req = { mediaId: this.item.id, t: this.still ? 0 : this.srcAt(tau), span: this.still ? 0 : this.span, ...this.request() };
    const token = (this.token = (this.token || 0) + 1);
    this.setStatus("Sending the preview to WanGP…", 0);
    let job;
    try { job = await api("api/enhance/preview", { method: "POST", body: req }); }
    catch (e) { if (token === this.token) this.setStatus(e.message, null, "err"); return; }
    this.job = job;
    const started = Date.now();
    while (token === this.token && !this.closed) {
      if (job.status === "done") break;
      if (job.status === "error" || job.status === "cancelled") { this.setStatus(job.error || job.message || "Cancelled", null, job.status === "error" ? "err" : ""); return; }
      const secs = Math.round((Date.now() - started) / 1000);
      this.setStatus(`${job.status === "queued" ? "Waiting in WanGP's queue" : job.message || "Processing"}… ${secs}s`, job.progress || 0);
      await sleep(400);
      try { job = await api(`api/enhance/jobs/${job.id}`); } catch (e) { this.setStatus(e.message, null, "err"); return; }
    }
    if (token !== this.token || this.closed) return;
    this.show(job, tau);
  }

  show(job, tau) {
    const v = `?j=${job.id}`;
    const res = `api/enhance/jobs/${job.id}/file/result${v}`, orig = `api/enhance/jobs/${job.id}/file/original${v}`;
    const video = !job.still;
    this.result = { job, tau, video };
    this.enhImg.style.display = video ? "none" : "";
    this.enhVideo.style.display = video ? "" : "none";
    if (video) {
      // the original piece and the result play together; for a frame preview both hold the playhead's frame
      const loop = this.span > 0 || !!this.values.temporal.method;
      this.origPiece.src = orig; this.enhVideo.src = res;
      const sync = () => {
        if (loop) { this.origPiece.currentTime = 0; this.enhVideo.currentTime = 0; this.origPiece.play().catch(() => {}); this.enhVideo.play().catch(() => {}); }
        else { this.origPiece.currentTime = job.offset || 0; this.enhVideo.currentTime = job.offset || 0; }
      };
      let n = 0;
      const ready = () => { if (++n === 2) sync(); };
      this.origPiece.addEventListener("loadeddata", ready, { once: true });
      this.enhVideo.addEventListener("loadeddata", ready, { once: true });
      clearInterval(this.syncTimer);
      if (loop) this.syncTimer = setInterval(() => {
        if (Math.abs(this.origPiece.currentTime - this.enhVideo.currentTime) > 0.08) this.origPiece.currentTime = this.enhVideo.currentTime;
      }, 500);
    } else {
      this.origStill.src = orig; this.enhImg.src = res;
    }
    const info = job.info || {};
    const size = info.width ? `${info.width}×${info.height}` : "";
    const src = this.item.width ? `${this.item.width}×${this.item.height}` : "";
    this.badge.textContent = size ? `${src && src !== size ? `${src} → ` : ""}${size}${info.fps && video ? ` · ${Math.round(info.fps * 100) / 100} fps` : ""}` : "";
    this.setStatus(`Preview ready${this.still ? "" : ` at ${timecode(tau, this.fps())}`}.`, null, "ok");
    this.showOriginal();
  }

  async render() {
    if (!this.ready()) { this.setStatus("Choose a spatial or a temporal upscaler.", null, "err"); return; }
    const clip = this.clip;
    const a = Math.min(clip.in, clip.out), b = Math.max(clip.in, clip.out);
    const req = { mediaId: this.item.id, clipId: clip.id, a, b, label: this.takeLabel(), ...this.request() };
    let job;
    try { job = await api("api/enhance/render", { method: "POST", body: req }); }
    catch (e) { this.setStatus(e.message, null, "err"); return; }
    job.reqA = a; job.reqB = b;
    this.app.enhanceJobs.add(job);
    toast(`Enhancing ${clip.name || "the clip"} in WanGP's queue: it becomes a take when it's done`);
    this.m.close();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.syncTimer);
    if (this.job && (this.job.status === "queued" || this.job.status === "running")) api(`api/enhance/jobs/${this.job.id}/cancel`, { method: "POST" }).catch(() => {});
    for (const v of [this.origMedia, this.origPiece, this.enhVideo]) if (v.tagName === "VIDEO") { v.pause(); v.removeAttribute("src"); v.load(); }
  }
}
