// Compress page: the Video Compressor plugin's engine (target file size, VBR / CBR / constant quality, CPU and GPU
// encoders) with a queue. Sources: the timeline (or its in/out part), clips on their own, media bin files, any file path.
// Timeline parts are rendered first, then compressed; finished files can be downloaded, copied or added to the bin.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, toast, prompt_, fmtBytes, debounce } from "./util.js";

const STORE = "ve.compress.settings";
const PRESETS = [["10 MB", 10, "Discord"], ["25 MB", 25, "Email"], ["50 MB", 50, "Discord Nitro Basic"], ["100 MB", 100, ""], ["500 MB", 500, "Discord Nitro"]];
const RESOLUTIONS = [[0, "Original"], [2160, "2160p"], [1440, "1440p"], [1080, "1080p"], [720, "720p"], [540, "540p"], [480, "480p"], [360, "360p"]];
const FPS = [[0, "Original"], [60, "60"], [50, "50"], [30, "30"], [25, "25"], [24, "24"], [15, "15"]];
const AUDIO = [["aac_320", "AAC 320 kbps"], ["aac_256", "AAC 256 kbps"], ["aac_192", "AAC 192 kbps"], ["aac_128", "AAC 128 kbps"], ["aac_96", "AAC 96 kbps"], ["copy", "Copy as it is"], ["none", "No sound"]];
const DEFAULTS = { codec: "h264", container: "mp4", mode: "target", target_size: 10, target_unit: "MB", bitrate_kbps: 4000, quality: null, preset: null,
  resolution: 0, fps: 0, audio: "aac_128", keep_metadata: true };

function load() { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE) || "{}") }; } catch { return { ...DEFAULTS }; } }
function save(s) { try { localStorage.setItem(STORE, JSON.stringify(s)); } catch { /* storage blocked */ } }

export class CompressPage {
  constructor(app) {
    this.app = app;
    this.settings = load();
    this.items = [];
    this.selected = null;
    this.status = null;
    this.list = el("div.cp-list");
    this.empty = el("div.cp-empty", {},
      el("div", { style: { fontSize: "15px", marginBottom: "6px" } }, "Nothing to compress yet"),
      el("div.dim", {}, "Add the timeline, clips from it, files from the media bin or any video file. Each is compressed with the settings on the right: aim for a file size and it lands just under it."));
    const add = (label, title, fn) => el("button.small", { title, onclick: fn }, label);
    this.form = el("div.cp-form");
    this.estimateBox = el("div.cp-estimate");
    this.node = el("section#compressPage", {},
      el("div.cp-queue", {},
        el("div.cp-head", {}, el("h2", {}, "Compress"),
          el("div.cp-add", {},
            add("+ Timeline", "The whole timeline, or its in to out part when they are set: rendered, then compressed", () => this.addTimeline()),
            add("+ Selected clips", "Each selected clip on its own (with its linked sound, effects and grade): rendered, then compressed", () => this.addClips()),
            add("+ Media bin file", "The file selected in the media bin, compressed as it is", () => this.addMedia()),
            add("+ File…", "Any video file on this computer, by its path", () => this.addFile()))),
        el("div.cp-scroll", {}, this.empty, this.list),
        el("div.cp-foot", {},
          this.folderNote = el("span.dim", {}),
          el("div.spacer"),
          el("button.small", { title: "Remove finished, failed and cancelled items from the list (their files stay)", onclick: () => this.clearDone() }, "Clear finished"),
          this.goBtn = el("button.primary", { onclick: () => this.startAll() }, "Compress all"))),
      el("div.cp-side", {}, el("h3", {}, "Settings"), this.form, this.estimateBox,
        el("div.dim.cp-tip", {}, "Settings apply when you press Compress: change them and press it again on a finished item to make another version.")));
    this.estimate = debounce(() => this.updateEstimate(), 250);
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
  hide() { this.visible = false; clearTimeout(this.timer); }

  // ---- settings form
  codec() { return (this.status?.codecs || []).find(c => c.key === this.settings.codec) || (this.status?.codecs || [])[0]; }
  set(key, value) { this.settings[key] = value; save(this.settings); this.renderForm(); this.estimate(); }

  renderForm() {
    const s = this.settings, codecs = this.status?.codecs || [];
    const codec = this.codec();
    if (codec && codec.key !== s.codec) s.codec = codec.key;
    const f = this.form;
    f.innerHTML = "";
    if (!codecs.length) { f.append(el("div.dim", {}, this.status?.error || "Finding the encoders that work on this computer…")); return; }
    if (!codec.modes.includes(s.mode)) s.mode = codec.modes[0];
    if (!codec.containers.includes(s.container)) s.container = codec.containers[0];
    const [qlo, qhi, qdef] = codec.quality;
    const q = s.quality == null || s.quality < qlo || s.quality > qhi ? qdef : s.quality;
    const preset = codec.presets.includes(String(s.preset)) ? String(s.preset) : codec.preset;
    const sel = (key, options, value, onchange) => el("select", { onchange: (e) => onchange ? onchange(e.target.value) : this.set(key, e.target.value) },
      options.map(([v, l]) => el("option", { value: v, selected: String(v) === String(value) }, l)));
    const row = (label, ...control) => [el("label", {}, label), el("div.row", {}, ...control)];
    const modes = this.status.modes || {};
    const parts = [
      ...row("Encoder", sel("codec", codecs.map(c => [c.key, c.label + (c.hardware ? "" : "")]), codec.key, (v) => { this.settings.preset = null; this.settings.quality = null; this.set("codec", v); })),
      ...row("Rate control", sel("mode", codec.modes.map(m => [m, modes[m] || m]), s.mode)),
    ];
    if (s.mode === "target") {
      const size = el("input", { type: "number", min: 0.1, step: 0.1, value: s.target_size, style: { width: "90px" },
        onchange: (e) => this.set("target_size", Math.max(0.1, parseFloat(e.target.value) || 10)) });
      parts.push(...row("Target size", size, sel("target_unit", [["MB", "MB"], ["MiB", "MiB"]], s.target_unit)));
      parts.push(el("label", {}, ""), el("div.cp-presets", {}, PRESETS.map(([label, mb, hint]) =>
        el("button.small.chip" + (s.target_size === mb && s.target_unit === "MB" ? ".active" : ""), { title: hint ? `${hint}'s upload limit` : "", onclick: () => { this.settings.target_unit = "MB"; this.set("target_size", mb); } }, label))));
    } else if (s.mode === "vbr" || s.mode === "cbr") {
      parts.push(...row("Video bitrate", el("input", { type: "number", min: 40, step: 100, value: s.bitrate_kbps, style: { width: "90px" },
        onchange: (e) => this.set("bitrate_kbps", Math.max(40, parseFloat(e.target.value) || 4000)) }), el("span.dim", {}, "kbps")));
    } else {
      const val = el("span.dim", {}, `${q}  (${codec.qualityHigherBetter ? "higher" : "lower"} = better & bigger)`);
      parts.push(...row("Quality", el("input", { type: "range", min: qlo, max: qhi, step: 1, value: q,
        oninput: (e) => { val.textContent = `${e.target.value}  (${codec.qualityHigherBetter ? "higher" : "lower"} = better & bigger)`; },
        onchange: (e) => this.set("quality", parseInt(e.target.value, 10)) }), val));
    }
    parts.push(...row("Speed preset", sel("preset", codec.presets.map(p => [p, p]), preset)));
    parts.push(...row("Resolution", sel("resolution", RESOLUTIONS, s.resolution), el("span.dim", {}, "short side, never upscaled")));
    parts.push(...row("Frame rate", sel("fps", FPS, s.fps)));
    parts.push(...row("Sound", sel("audio", AUDIO, s.audio)));
    parts.push(...row("Container", sel("container", codec.containers.map(c => [c, c.toUpperCase()]), s.container)));
    parts.push(el("label", {}, ""), el("label.check", {}, el("input", { type: "checkbox", checked: s.keep_metadata !== false, onchange: (e) => this.set("keep_metadata", e.target.checked) }),
      el("span", {}, "Keep the file's metadata (WanGP's generation settings)")));
    f.append(el("div.form-grid", {}, ...parts));
    this.folderNote.textContent = this.status.folder ? `Saved to ${this.status.folder}` : "";
  }

  current() {
    const codec = this.codec();
    const s = { ...this.settings };
    if (codec) {
      if (s.quality == null) s.quality = codec.quality[2];
      if (!codec.presets.includes(String(s.preset))) s.preset = codec.preset;
    }
    return s;
  }

  async updateEstimate() {
    const box = this.estimateBox;
    const item = this.items.find(i => i.id === this.selected) || this.items.find(i => ["ready", "queued"].includes(i.status));
    box.innerHTML = "";
    if (!item || !this.codec()) return;
    let r;
    try { r = await api("api/compress/estimate", { method: "POST", body: { id: item.id, settings: this.current() } }); } catch (e) { box.append(el("div.warn", {}, e.message)); return; }
    box.append(el("div.cp-est-title", {}, `For “${item.name}”`));
    if (r.error) { box.append(el("div.warn", {}, r.error)); return; }
    const lines = [`${r.width} × ${r.height} at ${+r.fps.toFixed(3)} fps`];
    if (r.videoKbps) lines.push(`video ${Math.round(r.videoKbps)} kbps${r.audioKbps ? `, sound ${Math.round(r.audioKbps)} kbps` : ", no sound"}`);
    if (r.estimate) lines.push(`about ${fmtBytes(r.estimate)}${this.settings.mode === "target" ? " (never over the target)" : ""}`);
    else if (this.settings.mode === "quality") lines.push("constant quality: the size depends on the picture");
    for (const l of lines) box.append(el("div", {}, l));
    if (r.hint) box.append(el(/low/.test(r.hint) ? "div.cp-hint.low" : "div.cp-hint", {}, r.hint));
    for (const n of r.notes || []) box.append(el("div.dim", {}, n));
  }

  // ---- adding
  async add(source, name) {
    try {
      const item = await api("api/compress/add", { method: "POST", body: { source, settings: this.current() } });
      this.selected = item.id;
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
    // one item per clip; a linked pair counts once (its video carries the sound)
    const seen = new Set(), chosen = [];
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
    if (!item || !["video"].includes(item.kind)) { toast("Select a video in the media bin first", "warn"); return; }
    this.add({ kind: "media", mediaId: item.id }, item.name);
  }
  async addFile() {
    const path = await prompt_("Compress a file", "Full path of the video file", "");
    if (path) this.add({ kind: "file", path });
  }

  // ---- queue
  async refresh() {
    clearTimeout(this.timer);
    try { this.items = await api("api/compress/items"); } catch (_) { /* server busy: next poll */ }
    this.renderList();
    if (!this.selected || !this.items.some(i => i.id === this.selected)) this.selected = this.items[0]?.id || null;
    this.estimate();
    const busy = this.items.some(i => ["queued", "running"].includes(i.status));
    if (this.visible || busy) this.timer = setTimeout(() => this.refresh(), busy ? 700 : 4000);
  }

  renderList() {
    this.empty.hidden = this.items.length > 0;
    this.goBtn.disabled = !this.items.some(i => i.status === "ready");
    this.list.innerHTML = "";
    for (const it of this.items) this.list.append(this.card(it));
  }

  card(it) {
    const info = it.info || {};
    const kind = { timeline: "Timeline", clip: "Clip", file: "File" }[it.kind] || it.kind;
    const pct = Math.round((it.progress || 0) * 100);
    const act = (label, title, fn, cls = "") => el(`button.small${cls}`, { title, onclick: (e) => { e.stopPropagation(); fn(); } }, label);
    const actions = [];
    if (it.status === "ready") actions.push(act("Compress", "Compress it with the current settings", () => this.start(it.id), ".primary"));
    if (["queued", "running"].includes(it.status)) actions.push(act("Cancel", "", () => api(`api/compress/${it.id}/cancel`, { method: "POST" }).then(() => this.refresh())));
    if (it.status === "done") {
      actions.push(el("a", { href: `api/compress/${it.id}/file`, download: "", onclick: (e) => e.stopPropagation() }, el("button.small.primary", {}, "Download")));
      actions.push(act("Add to media bin", "", async () => { try { const m = await api(`api/compress/${it.id}/import`, { method: "POST" }); M.edit("Import media", () => M.registerMedia(m)); bus.emit("media"); toast("Added to the media bin"); } catch (e) { toast(e.message, "error"); } }));
      actions.push(act("Copy to folder…", "Copy the file to another folder", async () => {
        const folder = await prompt_("Copy to folder", "Full path of the folder", this.lastFolder || "");
        if (!folder) return;
        try { const r = await api(`api/compress/${it.id}/copy`, { method: "POST", body: { folder } }); this.lastFolder = folder; toast(`Copied to ${r.path}`); } catch (e) { toast(e.message, "error"); }
      }));
    }
    if (["done", "error", "cancelled"].includes(it.status)) actions.push(act("Again", "Compress it again with the current settings (a new file)", () => this.start(it.id)));
    if (!["running"].includes(it.status)) actions.push(act("✕", "Remove from the list (a compressed file stays in the folder)", () => api(`api/compress/${it.id}/remove`, { method: "POST" }).then(() => this.refresh()), ".icon"));
    const s = it.settings || {};
    const aim = s.mode === "target" ? `${s.target_size} ${s.target_unit}` : s.mode === "quality" ? `quality ${s.quality ?? ""}` : `${s.bitrate_kbps} kbps`;
    return el(`div.cp-card.${it.status}${it.id === this.selected ? ".selected" : ""}`, { onclick: () => { this.selected = it.id; this.renderList(); this.estimate(); } },
      el("div.cp-card-top", {}, el("span.cp-kind", {}, kind), el("span.cp-name", { title: it.name }, it.name), el("span.cp-state", {}, it.status === "running" ? `${it.label} ${pct}%` : it.label)),
      el("div.dim.cp-meta", {}, info.summary || ""),
      ["running", "queued"].includes(it.status) ? el("div.progress", {}, el("div", { style: { width: `${pct}%` } })) : null,
      it.status === "done" ? el("div.cp-result", {}, el("b", {}, fmtBytes(it.size || 0)),
        info.size ? el("span.dim", {}, ` from ${fmtBytes(info.size)} (${Math.round(100 * (it.size || 0) / info.size)}%)`) : null,
        el("span.dim", {}, ` · ${it.message || ""}`)) : null,
      it.status === "done" && it.output ? el("div.dim.cp-path", { title: it.output }, it.output) : null,
      it.status === "error" ? el("div.warn", {}, it.error) : null,
      ["queued", "running", "done"].includes(it.status) && s.codec ? el("div.dim.cp-meta", {}, `${s.codec} · ${aim}`) : null,
      el("div.btnrow", {}, ...actions));
  }

  async start(id) {
    try { await api(`api/compress/${id}/settings`, { method: "POST", body: { settings: this.current() } }); } catch (e) { toast(e.message, "error"); }
    this.refresh();
  }
  async startAll() {
    for (const it of this.items.filter(i => i.status === "ready")) await this.start(it.id);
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
