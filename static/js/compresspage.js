// Compress page: the Video Compressor plugin's engine (target file size, VBR / CBR / constant quality, CPU and GPU
// encoders) with a queue, plus sound (MP3, AAC, Opus, FLAC) and pictures (JPEG, WebP, AVIF, PNG) to a size or quality.
// Sources: the timeline (or its in/out part), clips on their own, media bin files, files from WanGP's outputs or
// anywhere on the computer, or files uploaded from this browser. A preview shows the original and the result.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, toast, fmtBytes, debounce } from "./util.js";

const STORE = "ve.compress.settings.v2";
const SIZES = {
  video: [["10 MB", 10, "Discord's upload limit"], ["25 MB", 25, "Email attachments"], ["50 MB", 50, "Discord Nitro Basic"], ["100 MB", 100, ""], ["500 MB", 500, "Discord Nitro"]],
  audio: [["2 MB", 2, ""], ["5 MB", 5, ""], ["10 MB", 10, "Discord's upload limit"], ["25 MB", 25, "Email attachments"]],
  image: [["0.5 MB", 0.5, ""], ["1 MB", 1, ""], ["2 MB", 2, ""], ["5 MB", 5, ""], ["10 MB", 10, "Discord's upload limit"]],
};
const RESOLUTIONS = [[0, "Original"], [2160, "2160p"], [1440, "1440p"], [1080, "1080p"], [720, "720p"], [540, "540p"], [480, "480p"], [360, "360p"]];
const FPS = [[0, "Original"], [60, "60"], [50, "50"], [30, "30"], [25, "25"], [24, "24"], [15, "15"]];
const VIDEO_AUDIO = [["aac_320", "AAC 320 kbps"], ["aac_256", "AAC 256 kbps"], ["aac_192", "AAC 192 kbps"], ["aac_128", "AAC 128 kbps"], ["aac_96", "AAC 96 kbps"], ["copy", "Copy as it is"], ["none", "No sound"]];
const SIDES = [[0, "Original"], [3840, "3840 px"], [2560, "2560 px"], [1920, "1920 px"], [1280, "1280 px"], [1024, "1024 px"], [720, "720 px"], [512, "512 px"]];
const DEFAULTS = {
  video: { codec: "h264", container: "mp4", mode: "target", target_size: 10, target_unit: "MB", bitrate_kbps: 4000, quality: null, preset: null, resolution: 0, fps: 0, audio: "aac_128", keep_metadata: true },
  audio: { format: "mp3", mode: "target", target_size: 5, target_unit: "MB", bitrate_kbps: 192, channels: 0, sample_rate: 0, keep_metadata: true },
  image: { format: "jpeg", mode: "target", target_size: 1, target_unit: "MB", quality: 85, max_side: 0, colours: 0, keep_metadata: true },
};
const KIND_LABEL = { video: "Video", audio: "Sound", image: "Picture" };

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || "{}");
    return { video: { ...DEFAULTS.video, ...s.video }, audio: { ...DEFAULTS.audio, ...s.audio }, image: { ...DEFAULTS.image, ...s.image } };
  } catch { return structuredClone(DEFAULTS); }
}

export class CompressPage {
  constructor(app) {
    this.app = app;
    this.settings = load();
    this.tab = "video";
    this.items = [];
    this.selected = null;
    this.status = null;
    this.view = "source";
    this.list = el("div.cp-list");
    this.empty = el("div.cp-empty", {},
      el("div", { style: { fontSize: "15px", marginBottom: "6px" } }, "Nothing to compress yet"),
      el("div.dim", {}, "Add the timeline, clips from it, files from the media bin, files from WanGP's outputs or anywhere on this computer, or drop files here. Videos, sound and pictures each get their own settings."));
    const add = (label, title, fn) => el("button.small", { title, onclick: fn }, label);
    this.upload = el("input", { type: "file", multiple: true, accept: "video/*,audio/*,image/*", hidden: true, onchange: (e) => { this.uploadFiles([...e.target.files]); e.target.value = ""; } });
    this.form = el("div.cp-form");
    this.tabs = el("div.cp-tabs");
    this.estimateBox = el("div.cp-estimate");
    this.preview = el("div.cp-preview-body");
    this.previewBar = el("div.cp-preview-bar");
    this.previewNote = el("div.dim.cp-preview-note");
    const queue = el("div.cp-queue", {},
      el("div.cp-head", {}, el("h2", {}, "Compress"),
        el("div.cp-add", {},
          add("+ Timeline", "The whole timeline, or its in to out part when they are set: rendered, then compressed", () => this.addTimeline()),
          add("+ Selected clips", "Each selected clip on its own (with its linked sound, effects and grade): rendered, then compressed", () => this.addClips()),
          add("+ Media bin", "The file selected in the media bin", () => this.addMedia()),
          add("+ Browse files…", "Files from WanGP's outputs or anywhere on this computer (used where they are)", () => this.browse()),
          add("+ Upload…", "Files from this browser's computer (copied to the compressed folder)", () => this.upload.click()),
          this.upload)),
      el("div.cp-scroll", {}, this.empty, this.list),
      el("div.cp-foot", {},
        this.folderNote = el("span.dim", {}),
        el("div.spacer"),
        el("button.small", { title: "Remove finished, failed and cancelled items from the list (their files stay)", onclick: () => this.clearDone() }, "Clear finished"),
        this.goBtn = el("button.primary", { onclick: () => this.startAll() }, "Compress all")));
    this.node = el("section#compressPage", {},
      queue,
      el("div.cp-preview", {}, this.previewBar, this.preview, this.previewNote),
      el("div.cp-side", {}, el("h3", {}, "Settings"), this.tabs, this.form, this.estimateBox,
        el("div.dim.cp-tip", {}, "Each kind of file keeps its own settings. They apply when you press Compress: change them and press Again on a finished item to make another version.")));
    // drop files anywhere on the page
    this.node.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); this.node.classList.add("drop"); } });
    this.node.addEventListener("dragleave", (e) => { if (e.target === this.node) this.node.classList.remove("drop"); });
    this.node.addEventListener("drop", (e) => { this.node.classList.remove("drop"); if (e.dataTransfer?.files?.length) { e.preventDefault(); this.uploadFiles([...e.dataTransfer.files]); } });
    this.estimate = debounce(() => this.updateEstimate(), 300);
    bus.on("page", (p) => { if (p === "compress") this.show(); else this.hide(); });
  }

  async show() {
    this.visible = true;
    if (!this.status || !this.status.ready) {
      try { this.status = await api("api/compress/status"); } catch (e) { this.status = { codecs: [], ready: false, error: e.message }; }
      if (!this.status.ready) setTimeout(() => this.visible && this.show(), 1500);
    }
    this.renderForm();
    this.refresh();
  }
  hide() { this.visible = false; clearTimeout(this.timer); for (const m of this.preview.querySelectorAll("video,audio")) m.pause(); }

  // ---- settings
  item() { return this.items.find(i => i.id === this.selected); }
  codec() { const s = this.settings.video; return (this.status?.codecs || []).find(c => c.key === s.codec) || (this.status?.codecs || [])[0]; }
  set(key, value) {
    this.settings[this.tab][key] = value;
    try { localStorage.setItem(STORE, JSON.stringify(this.settings)); } catch { /* storage blocked */ }
    this.renderForm();
    this.estimate();
  }

  renderForm() {
    this.tabs.innerHTML = "";
    for (const k of ["video", "audio", "image"]) this.tabs.append(el(`button.small${this.tab === k ? ".active" : ""}`, { onclick: () => { this.tab = k; this.renderForm(); this.estimate(); } }, KIND_LABEL[k]));
    const f = this.form;
    f.innerHTML = "";
    if (!this.status) return;
    this.folderNote.textContent = this.status.folder ? `Saved to ${this.status.folder}` : "";
    const sel = (key, options, value, onchange) => el("select", { onchange: (e) => onchange ? onchange(e.target.value) : this.set(key, isNaN(+e.target.value) || e.target.value === "" ? e.target.value : +e.target.value) },
      options.map(([v, l]) => el("option", { value: v, selected: String(v) === String(value) }, l)));
    const row = (label, ...control) => [el("label", {}, label), el("div.row", {}, ...control)];
    const sizeRows = (s, kind) => [
      ...row("Target size", el("input", { type: "number", min: 0.01, step: 0.1, value: s.target_size, style: { width: "90px" },
        onchange: (e) => this.set("target_size", Math.max(0.01, parseFloat(e.target.value) || 1)) }), sel("target_unit", [["MB", "MB"], ["MiB", "MiB"]], s.target_unit)),
      el("label", {}, ""), el("div.cp-presets", {}, SIZES[kind].map(([label, mb, hint]) =>
        el("button.small.chip" + (s.target_size === mb && s.target_unit === "MB" ? ".active" : ""), { title: hint, onclick: () => { this.settings[kind].target_unit = "MB"; this.set("target_size", mb); } }, label)))];
    const meta = (s, text) => [el("label", {}, ""), el("label.check", {}, el("input", { type: "checkbox", checked: s.keep_metadata !== false, onchange: (e) => this.set("keep_metadata", e.target.checked) }), el("span", {}, text))];
    const parts = [];
    if (this.tab === "video") {
      const s = this.settings.video, codecs = this.status.codecs || [];
      if (!codecs.length) { f.append(el("div.dim", {}, this.status.error || "Finding the encoders that work on this computer…")); return; }
      const codec = this.codec();
      s.codec = codec.key;
      if (!codec.modes.includes(s.mode)) s.mode = codec.modes[0];
      if (!codec.containers.includes(s.container)) s.container = codec.containers[0];
      const [qlo, qhi, qdef] = codec.quality;
      const q = s.quality == null || s.quality < qlo || s.quality > qhi ? qdef : s.quality;
      const preset = codec.presets.includes(String(s.preset)) ? String(s.preset) : codec.preset;
      const modes = this.status.modes || {};
      parts.push(...row("Encoder", sel("codec", codecs.map(c => [c.key, c.label]), codec.key, (v) => { s.preset = null; s.quality = null; this.set("codec", v); })));
      parts.push(...row("Rate control", sel("mode", codec.modes.map(m => [m, modes[m] || m]), s.mode)));
      if (s.mode === "target") parts.push(...sizeRows(s, "video"));
      else if (s.mode === "vbr" || s.mode === "cbr") parts.push(...row("Video bitrate", el("input", { type: "number", min: 40, step: 100, value: s.bitrate_kbps, style: { width: "90px" }, onchange: (e) => this.set("bitrate_kbps", Math.max(40, parseFloat(e.target.value) || 4000)) }), el("span.dim", {}, "kbps")));
      else {
        const better = codec.qualityHigherBetter ? "higher" : "lower";
        const val = el("span.dim", {}, `${q}  (${better} = better & bigger)`);
        parts.push(...row("Quality", el("input", { type: "range", min: qlo, max: qhi, step: 1, value: q, oninput: (e) => { val.textContent = `${e.target.value}  (${better} = better & bigger)`; }, onchange: (e) => this.set("quality", parseInt(e.target.value, 10)) }), val));
      }
      parts.push(...row("Speed preset", sel("preset", codec.presets.map(p => [p, p]), preset, (v) => this.set("preset", v))));
      parts.push(...row("Resolution", sel("resolution", RESOLUTIONS, s.resolution), el("span.dim", {}, "short side, never upscaled")));
      parts.push(...row("Frame rate", sel("fps", FPS, s.fps)));
      parts.push(...row("Sound", sel("audio", VIDEO_AUDIO, s.audio, (v) => this.set("audio", v))));
      parts.push(...row("Container", sel("container", codec.containers.map(c => [c, c.toUpperCase()]), s.container, (v) => this.set("container", v))));
      parts.push(...meta(s, "Keep the file's metadata (WanGP's generation settings)"));
    } else if (this.tab === "audio") {
      const s = this.settings.audio, formats = this.status.audioFormats || [];
      const fmt = formats.find(x => x.key === s.format) || formats[0];
      if (!fmt) return;
      parts.push(...row("Format", sel("format", formats.map(x => [x.key, x.label]), fmt.key, (v) => this.set("format", v))));
      if (!fmt.lossless) {
        parts.push(...row("Rate control", sel("mode", [["target", "Target file size"], ["bitrate", "Bitrate"]], s.mode, (v) => this.set("mode", v))));
        if (s.mode === "target") parts.push(...sizeRows(s, "audio"));
        else parts.push(...row("Bitrate", sel("bitrate_kbps", [320, 256, 192, 160, 128, 96, 64, 48, 32].filter(k => k >= fmt.range[0] && k <= fmt.range[1]).map(k => [k, `${k} kbps`]), s.bitrate_kbps)));
      }
      parts.push(...row("Channels", sel("channels", [[0, "As they are"], [2, "Stereo"], [1, "Mono (half the size)"]], s.channels)));
      parts.push(...row("Sample rate", sel("sample_rate", [[0, "As it is"], [48000, "48 kHz"], [44100, "44.1 kHz"], [32000, "32 kHz"], [22050, "22.05 kHz"]], s.sample_rate)));
      parts.push(...meta(s, "Keep the file's tags"));
    } else {
      const s = this.settings.image, formats = this.status.imageFormats || [];
      const fmt = formats.find(x => x.key === s.format) || formats[0];
      if (!fmt) return;
      parts.push(...row("Format", sel("format", formats.map(x => [x.key, x.label]), fmt.key, (v) => { s.quality = null; this.set("format", v); })));
      if (fmt.quality) {
        parts.push(...row("Rate control", sel("mode", [["target", "Target file size"], ["quality", "Quality"]], s.mode, (v) => this.set("mode", v))));
        if (s.mode === "target") parts.push(...sizeRows(s, "image"));
        else {
          const [lo, hi, def] = fmt.quality;
          const q = s.quality == null || s.quality < lo || s.quality > hi ? def : s.quality;
          const val = el("span.dim", {}, `${q}  (higher = better & bigger)`);
          parts.push(...row("Quality", el("input", { type: "range", min: lo, max: hi, step: 1, value: q, oninput: (e) => { val.textContent = `${e.target.value}  (higher = better & bigger)`; }, onchange: (e) => this.set("quality", parseInt(e.target.value, 10)) }), val));
        }
      } else parts.push(...row("Colours", sel("colours", [[0, "All (lossless)"], [256, "256 (much smaller)"], [128, "128"], [64, "64"], [32, "32"]], s.colours)));
      parts.push(...row("Size", sel("max_side", SIDES, s.max_side), el("span.dim", {}, "long side, never enlarged")));
      parts.push(...meta(s, "Keep the picture's metadata (WanGP's generation settings)"));
    }
    f.append(el("div.form-grid", {}, ...parts));
  }

  current(kind) {
    const s = { ...this.settings[kind] };
    if (kind === "video") {
      const codec = this.codec();
      if (codec) {
        if (s.quality == null) s.quality = codec.quality[2];
        if (!codec.presets.includes(String(s.preset))) s.preset = codec.preset;
      }
    }
    if (kind === "image" && s.quality == null) {
      const fmt = (this.status?.imageFormats || []).find(x => x.key === s.format);
      if (fmt?.quality) s.quality = fmt.quality[2];
    }
    return s;
  }

  async updateEstimate() {
    const box = this.estimateBox;
    const item = this.item();
    box.innerHTML = "";
    if (!item || (item.media || "video") !== this.tab) return;
    let r;
    try { r = await api("api/compress/estimate", { method: "POST", body: { id: item.id, settings: this.current(this.tab) } }); } catch (e) { box.append(el("div.warn", {}, e.message)); return; }
    if (this.item()?.id !== item.id) return;
    box.append(el("div.cp-est-title", {}, `For “${item.name}”`));
    if (r.error) { box.append(el("div.warn", {}, r.error)); return; }
    if (r.kind === "audio") {
      if (r.kbps) box.append(el("div", {}, `${Math.round(r.kbps)} kbps`));
      const lossless = (this.status?.audioFormats || []).find(x => x.key === this.settings.audio.format)?.lossless;
      if (r.estimate) box.append(el("div", {}, `about ${fmtBytes(r.estimate)}${this.settings.audio.mode === "target" && !lossless ? " (never over the target)" : ""}`));
    } else if (r.kind === "image") {
      box.append(el("div", {}, `${r.width} × ${r.height}`), el("div", {}, `${fmtBytes(r.estimate)}${r.quality ? ` at quality ${r.quality}` : ""}${item.info?.size ? ` (${Math.round(100 * r.estimate / item.info.size)}% of the original)` : ""}`));
    } else {
      box.append(el("div", {}, `${r.width} × ${r.height} at ${+r.fps.toFixed(3)} fps`));
      if (r.videoKbps) box.append(el("div", {}, `video ${Math.round(r.videoKbps)} kbps${r.audioKbps ? `, sound ${Math.round(r.audioKbps)} kbps` : ", no sound"}`));
      if (r.estimate) box.append(el("div", {}, `about ${fmtBytes(r.estimate)}${this.settings.video.mode === "target" ? " (never over the target)" : ""}`));
      else if (this.settings.video.mode === "quality") box.append(el("div", {}, "constant quality: the size depends on the picture"));
      if (r.hint) box.append(el(/low/.test(r.hint) ? "div.cp-hint.low" : "div.cp-hint", {}, r.hint));
    }
    for (const n of r.notes || []) box.append(el("div.dim", {}, n));
  }

  // ---- adding
  async add(source, name) {
    try {
      const item = await api("api/compress/add", { method: "POST", body: { source, settings: {} } });
      this.select(item.id);
      toast(`${name || item.name} added`);
      this.refresh();
    } catch (e) { toast(e.message, "error"); }
  }
  addTimeline() {
    const p = P();
    if (!p?.clips.length) { toast("The timeline is empty", "warn"); return; }
    const inout = p.inPoint != null || p.outPoint != null;
    const start = inout ? p.inPoint ?? 0 : 0, end = inout ? p.outPoint ?? M.timelineEnd() : M.timelineEnd();
    const name = `${p.name || "timeline"}${inout ? " (in-out)" : ""}`;
    this.add({ kind: "timeline", name, project: p, start, end }, name);
  }
  addClips(ids) {
    const clips = (ids || [...state.selection]).map(id => M.getClip(id)).filter(Boolean);
    const seen = new Set(), chosen = [];          // a linked pair counts once (its video carries the sound)
    for (const c of clips) {
      const key = c.linkId || c.id;
      if (seen.has(key)) continue;
      seen.add(key);
      const partner = c.linkId ? clips.find(x => x.linkId === c.linkId && M.trackKind(x.trackId) === "video") : null;
      chosen.push(partner || c);
    }
    if (!chosen.length) { toast("Select clips on the timeline first", "warn"); return; }
    for (const c of chosen) {
      const name = c.name || M.mediaOf(c)?.name || "clip";
      this.add({ kind: "clip", name, project: P(), start: c.start, end: M.clipEnd(c), clips: [c.id] }, name);
    }
  }
  addMedia(id) {
    const item = P()?.media[id || state.selectedMedia];
    if (!item || !["video", "audio", "image"].includes(item.kind) || !item.path) { toast("Select a video, sound or picture in the media bin first", "warn"); return; }
    this.add({ kind: "media", mediaId: item.id }, item.name);
  }
  browse() {
    this.app.bin.browse(null, { title: "Compress files from this computer", importLabel: "Add to the queue",
      onImport: async (paths) => { for (const path of paths) await this.add({ kind: "file", path }); } });
  }
  async uploadFiles(files) {
    if (!files.length) return;
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    toast(`Uploading ${files.length} file${files.length > 1 ? "s" : ""} (${fmtBytes(files.reduce((s, f) => s + f.size, 0))})…`);
    try {
      const r = await api("api/compress/upload", { method: "POST", body: form });
      for (const e of r.errors || []) toast(`${e.path}: ${e.error}`, "error", 6000);
      if (r.items?.length) { this.select(r.items[r.items.length - 1].id); toast(`${r.items.length} file${r.items.length > 1 ? "s" : ""} added`); }
      this.refresh();
    } catch (e) { toast(`Upload failed: ${e.message}`, "error"); }
  }

  // ---- queue
  select(id) {
    if (this.selected === id) return;
    this.selected = id;
    const it = this.item();
    if (it) this.tab = it.media || "video";
    this.view = it?.status === "done" ? "result" : "source";
    this.renderForm();
    this.renderList();
    this.renderPreview(true);
    this.estimate();
  }

  async refresh() {
    clearTimeout(this.timer);
    const before = JSON.stringify(this.item() || null);
    try { this.items = await api("api/compress/items"); } catch (_) { /* server busy: next poll */ }
    if (!this.selected || !this.items.some(i => i.id === this.selected)) { this.selected = null; if (this.items[0]) this.select(this.items[0].id); }
    this.renderList();
    const after = this.item();
    if (JSON.stringify(after || null) !== before) {
      if (after?.status === "done" && JSON.parse(before || "null")?.status !== "done") this.view = "result";
      this.renderPreview();
    }
    const busy = this.items.some(i => ["queued", "running"].includes(i.status));
    if (this.visible || busy) this.timer = setTimeout(() => this.refresh(), busy ? 700 : 4000);
  }

  renderList() {
    this.empty.hidden = this.items.length > 0;
    this.goBtn.disabled = !this.items.some(i => i.status === "ready");
    this.list.innerHTML = "";
    for (const it of this.items) this.list.append(this.card(it));
  }

  aim(it) {
    const s = it.settings || {};
    const fmt = s.codec || s.format || "";
    if (s.mode === "target") return `${fmt} · ${s.target_size} ${s.target_unit}`;
    if (s.mode === "quality") return `${fmt} · quality ${s.quality ?? ""}`;
    return `${fmt} · ${s.bitrate_kbps} kbps`;
  }

  card(it) {
    const info = it.info || {};
    const kind = { timeline: "Timeline", clip: "Clip" }[it.kind] || KIND_LABEL[it.media] || "File";
    const pct = Math.round((it.progress || 0) * 100);
    const act = (label, title, fn, cls = "") => el(`button.small${cls}`, { title, onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    const actions = [];
    if (it.status === "ready") actions.push(act("Compress", "Compress it with the current settings", () => this.start(it), ".primary"));
    if (["queued", "running"].includes(it.status)) actions.push(act("Cancel", "", () => api(`api/compress/${it.id}/cancel`, { method: "POST" }).then(() => this.refresh())));
    if (it.status === "done") {
      actions.push(el("a", { href: `api/compress/${it.id}/file`, download: "", onclick: (e) => e.stopPropagation() }, el("button.small.primary", {}, "Download")));
      actions.push(act("Add to media bin", "", async () => { try { const m = await api(`api/compress/${it.id}/import`, { method: "POST" }); M.edit("Import media", () => M.registerMedia(m)); bus.emit("media"); toast("Added to the media bin"); } catch (e) { toast(e.message, "error"); } }));
      actions.push(act("Copy to folder…", "Copy the file to another folder on this computer", () => this.copyTo(it)));
    }
    if (["done", "error", "cancelled"].includes(it.status)) actions.push(act("Again", "Compress it again with the current settings (a new file)", () => this.start(it)));
    if (it.status !== "running") actions.push(act("✕", "Remove from the list (a compressed file stays in the folder)", () => api(`api/compress/${it.id}/remove`, { method: "POST" }).then(() => this.refresh()), ".icon"));
    return el(`div.cp-card.${it.status}${it.id === this.selected ? ".selected" : ""}`, { onclick: () => this.select(it.id) },
      el("div.cp-card-top", {}, el(`span.cp-kind.${it.media || "video"}`, {}, kind), el("span.cp-name", { title: it.name }, it.name), el("span.cp-state", {}, it.status === "running" ? `${it.label} ${pct}%` : it.label)),
      el("div.dim.cp-meta", {}, info.summary || ""),
      ["running", "queued"].includes(it.status) ? el("div.progress", {}, el("div", { style: { width: `${pct}%` } })) : null,
      it.status === "done" ? el("div.cp-result", {}, el("b", {}, fmtBytes(it.size || 0)),
        info.size ? el("span.dim", {}, ` from ${fmtBytes(info.size)} (${Math.round(100 * (it.size || 0) / info.size)}%)`) : null,
        el("span.dim", {}, ` · ${it.message || ""}`)) : null,
      it.status === "error" ? el("div.warn", {}, it.error) : null,
      ["queued", "running", "done"].includes(it.status) ? el("div.dim.cp-meta", {}, this.aim(it)) : null,
      el("div.btnrow", {}, ...actions));
  }

  copyTo(it) {
    this.app.bin.browse(this.lastFolder || null, { title: "Copy the compressed file to a folder", importLabel: "Copy into this folder",
      pickFolder: async (folder) => {
        try { const r = await api(`api/compress/${it.id}/copy`, { method: "POST", body: { folder } }); this.lastFolder = folder; toast(`Copied to ${r.path}`); return true; }
        catch (e) { toast(e.message, "error"); return false; }
      } });
  }

  // ---- preview: the original and the result, side by side in one player (switching keeps the time)
  async renderPreview(force = false) {
    const it = this.item();
    const bar = this.previewBar, body = this.preview;
    const old = body.querySelector("video,audio");
    const time = old ? old.currentTime : 0, playing = old && !old.paused;
    const key = `${it?.id}|${this.view}|${it?.status === "done" ? it.output : ""}`;
    if (!force && key === this.previewKey) return;
    this.previewKey = key;
    bar.innerHTML = "";
    body.innerHTML = "";
    this.previewNote.textContent = "";
    if (!it) { body.append(el("div.cp-preview-empty.dim", {}, "Select an item to preview it")); return; }
    const done = it.status === "done";
    const tab = (v, label, enabled) => el(`button.small${this.view === v ? ".active" : ""}`, { disabled: !enabled, onclick: () => { this.view = v; this.renderPreview(); } }, label);
    bar.append(el("span.cp-preview-name", { title: it.name }, it.name), el("div.spacer"),
      tab("source", it.kind === "file" ? `Original${it.info?.size ? ` · ${fmtBytes(it.info.size)}` : ""}` : "Original", !!(it.kind === "file")),
      tab("result", `Compressed${done ? ` · ${fmtBytes(it.size || 0)}` : ""}`, done));
    if (this.view === "source" && it.kind !== "file") {
      body.append(el("div.cp-preview-empty.dim", {}, it.kind === "clip" ? "The clip is rendered when it's compressed: play it on the Edit page, or compress it to see the result here." : "The timeline is rendered when it's compressed: play it on the Edit page, or compress it to see the result here."));
      return;
    }
    if (this.view === "result" && !done) { body.append(el("div.cp-preview-empty.dim", {}, it.status === "running" ? "Compressing…" : "Compress it to see the result")); return; }
    body.append(el("div.cp-preview-empty.dim", {}, "Loading…"));
    let r;
    try { r = await api(`api/compress/${it.id}/preview/${this.view}?info=1`); } catch (e) { body.innerHTML = ""; body.append(el("div.cp-preview-empty.dim", {}, e.message)); return; }
    if (this.previewKey !== key) return;
    body.innerHTML = "";
    this.previewNote.textContent = r.note || "";
    if (it.media === "image") body.append(el("img", { src: r.url, alt: it.name }));
    else {
      const media = el(it.media === "audio" ? "audio" : "video", { src: r.url, controls: true, preload: "auto" });
      media.addEventListener("loadedmetadata", () => { if (time) media.currentTime = Math.min(time, media.duration || time); if (playing) media.play().catch(() => {}); }, { once: true });
      body.append(media);
    }
  }

  async start(it) {
    const kind = it.media || "video";
    try { await api(`api/compress/${it.id}/settings`, { method: "POST", body: { settings: this.current(kind) } }); } catch (e) { toast(e.message, "error"); }
    this.refresh();
  }
  async startAll() {
    for (const it of this.items.filter(i => i.status === "ready")) await this.start(it);
  }
  async clearDone() {
    for (const it of this.items.filter(i => ["done", "error", "cancelled"].includes(i.status))) await api(`api/compress/${it.id}/remove`, { method: "POST" }).catch(() => {});
    this.refresh();
  }
}

// From the timeline: send the timeline or clips to the Compress page
export function sendToCompress(app, what) {
  app.setPage("compress");
  if (what === "timeline") app.compress.addTimeline();
  else app.compress.addClips(what);
}
