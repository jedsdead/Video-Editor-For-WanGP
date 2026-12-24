// Inspector panel: properties of the selected clips / transition, or project settings and media info.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, toast, timecode, shortTime, clamp, showMenu, dpr as DPR } from "./util.js";
import { CURVES, FADE_CURVES } from "./keys.js";
import { AUDIO_EFFECTS, AUDIO_EFFECT_GROUPS, defaultAudioParams } from "./audiofx.js";
import { eqMonitor, MONITORED } from "./eqmonitor.js";
import { FONT_FALLBACK } from "./titles.js";
import { EFFECTS, EFFECT_ORDER, defaultEffectParams } from "./effects.js";
import { openRegenDialog, canRegenerate } from "./regen.js";
import { openGenerate, rerollFor, sides, MODE_LABEL } from "./gendialog.js";
import { genSection, isStale, finalIndex } from "./finalrender.js";
import { canEnhance, openEnhance } from "./enhance.js";
import { foldByDefault } from "./collapse.js";
import { FAMILIES, AUDIO_TRANSITIONS, DISSOLVE_STYLES, IRIS_SHAPES, ANGLE_PRESETS, DEFAULT_PARAMS, MAX_BORDER, isAudioTransition, hasEdge } from "./transitions.js";

// Standard delivery sizes (not tied to WanGP's pixel budgets), grouped
const RES_PRESETS = [
  ["16:9", [[1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]]],
  ["DCI 4K", [[4096, 2160]]],
  ["2.40:1 scope", [[1280, 534], [1920, 800], [2560, 1066], [3840, 1600], [4096, 1716]]],
  ["21:9", [[2560, 1080], [3440, 1440]]],
  ["9:16 vertical", [[720, 1280], [1080, 1920], [2160, 3840]]],
  ["Square / other", [[1024, 1024], [1080, 1080], [832, 480], [480, 832]]]];
const FPS_PRESETS = [16, 23.976, 24, 25, 30, 50, 60];

export class Inspector {
  constructor(app) {
    this.app = app;
    this.body = el("div.panel-scroll");
    this.node = el("div", {}, this.body);
    this.refreshers = [];
    this.metaCache = new Map();
    for (const name of ["selection", "project", "media-selected", "settings"]) bus.on(name, () => this.render());
    bus.on("change", () => this.refresh());
    let lastTime = 0;
    bus.on("time", () => { const now = performance.now(); if (now - lastTime > 120) { lastTime = now; for (const fn of this.refreshers) fn(); } });
  }

  refresh() {
    const sig = this.signature();
    if (sig !== this.lastSig) { this.render(); return; }
    for (const fn of this.refreshers) fn();
  }

  signature() {
    if (!P()) return "";
    const cpSig = M.selectedCompound()?.id || "";
    const clips = M.selectedClips().map(c => `${c.id}:${c.trackId}:${(c.effects || []).map(f => f.id).join(".")}:${(c.afx || []).map(f => f.id).join(".")}:${c.takeIndex || 0}/${c.takes?.length || 0}:${c.seam?.at || 0}:${c.level ? `${c.level.on !== false}${c.level.mediaId}${!!c.level.open}${!!c.level.close}` : ""}`).join(",");
    return `${cpSig}:${(M.selectedCompound()?.effects || []).map(f => f.id).join(".")}|${clips}|${state.selTransition}|${state.selectedMedia}|${P().tracks.length}`;
  }

  render() {
    if (!P()) return;
    this.lastSig = this.signature();
    this.refreshers = [];
    for (const fn of this.cleanups || []) fn();
    this.cleanups = [];
    this.body.innerHTML = "";
    const clips = M.selectedClips();
    if (state.selTransition) { this.renderTransition(); return; }
    const compound = M.selectedCompound();
    if (compound) { this.renderCompound(compound); return; }
    if (clips.length) { this.renderClips(clips); return; }
    this.renderProject();
    if (state.selectedMedia && P().media[state.selectedMedia]) this.renderMedia(P().media[state.selectedMedia]);
  }

  // ---------------------------------------------------------------- field helpers
  section(title, ...children) { const s = el("div.insp-section", {}, el("h4", {}, title), ...children); this.body.append(s); return s; }

  slider(label, { get, set, min, max, step, format, editLabel, parse }) {
    const range = el("input", { type: "range", min, max, step });
    const num = el("input", { type: "number", min, max, step, style: { width: "64px" } });
    const update = () => {
      const v = get();
      if (document.activeElement !== range) range.value = v;
      if (document.activeElement !== num) num.value = format ? format(v) : v;
    };
    const apply = (v, key) => { if (!isFinite(v)) return; M.edit(editLabel || label, () => set(clamp(v, min, max)), { coalesceKey: key }); };
    range.addEventListener("input", () => apply(parseFloat(range.value), `${editLabel || label}-slider`));
    range.addEventListener("dblclick", () => { if (this.defaults && label in this.defaults) apply(this.defaults[label]); });
    num.addEventListener("change", () => apply(parse ? parse(num.value) : parseFloat(num.value), null));
    update();
    this.refreshers.push(update);
    return el("div.field", {}, el("label", {}, label), range, num);
  }

  numberField(label, { get, set, min = -1e9, max = 1e9, step = 1, editLabel }) {
    const num = el("input", { type: "number", min, max, step });
    const update = () => { if (document.activeElement !== num) num.value = +get().toFixed(3); };
    num.addEventListener("change", () => { const v = parseFloat(num.value); if (isFinite(v)) M.edit(editLabel || label, () => set(clamp(v, min, max))); });
    update();
    this.refreshers.push(update);
    return el("div.field.wide", {}, el("label", {}, label), num);
  }

  readout(label, get) {
    const span = el("span.val", { style: { textAlign: "left" } });
    const update = () => { span.textContent = get(); };
    update();
    this.refreshers.push(update);
    return el("div.field.wide", {}, el("label", {}, label), span);
  }

  // ---------------------------------------------------------------- clips
  // A closed compound clip: its own name and outer properties (grade and effects come from the Colour and Effects
  // panels), which stack on its clips' own.
  renderCompound(cp) {
    const fps = M.fps();
    const live = () => M.getClip(cp.id) || cp;
    const members = M.compoundMembers(cp.id);
    const nameInput = el("input", { type: "text", value: cp.name || "", onchange: (e) => M.edit("Rename compound clip", () => { live().name = e.target.value; }) });
    this.section("Compound clip",
      el("div.field.wide", {}, el("label", {}, "Name"), nameInput),
      this.readout("Start", () => timecode(live().start, fps)),
      this.readout("Duration", () => `${timecode(M.clipDur(live()), fps)}  (${shortTime(M.clipDur(live()))})`),
      this.readout("Contains", () => `${members.filter(c => M.trackKind(c.trackId) === "video").length} video, ${members.filter(c => M.trackKind(c.trackId) === "audio").length} audio clip(s)`),
      el("div.dim.help", { style: { fontSize: "11px", margin: "4px 0" } }, "Opacity, transform, fades, grade and effects here apply on top of the clips inside. Open it (double-click) to edit, trim or regenerate the clips inside; nothing is re-encoded."),
      el("div.btnrow", {},
        el("button.small", { onclick: () => { M.edit("Open compound clip", () => M.setCompoundOpen(cp.id, true)); M.select([members[0].id]); } }, "Open"),
        el("button.small", { onclick: () => { M.edit("Break apart compound clip", () => M.breakCompound(cp.id)); M.select(members.map(c => c.id)); } }, "Break apart")));
    this.renderClips([live()], { compound: true });
    if (members.some(c => M.trackKind(c.trackId) === "audio")) {
      const x = live();
      this.defaults = { ...(this.defaults || {}), Volume: 0 };
      const fade = (label, field, curveField) => [
        this.slider(label, { get: () => live()[field] || 0, set: (v) => { const l = live(); l[field] = Math.min(v, M.clipDur(l)); }, min: 0, max: 10, step: 0.01, format: (v) => v.toFixed(2), editLabel: `Compound audio ${label.toLowerCase()}` }),
        this.curveSelect(`${label} shape `, [x], curveField)];
      this.section("Audio",
        this.keySlider("Volume", [x], "volume", { toUi: (v) => Math.round(v * 10) / 10, fromUi: (v) => v, min: -60, max: 12, step: 0.1, format: (v) => v.toFixed(1) }),
        ...fade("Fade in", "aFadeIn", "aFadeInCurve"), ...fade("Fade out", "aFadeOut", "aFadeOutCurve"),
        el("div.dim.help", { style: { fontSize: "11px" } }, "Applies on top of the volume and fades of the audio clips inside."));
    }
  }

  renderClips(clips, { compound = false } = {}) {
    const first = clips[0];
    const videoAll = clips.filter(c => M.trackKind(c.trackId) === "video");
    const adjust = videoAll.filter(c => M.kindOf(c) === "adjust");
    const video = videoAll.filter(c => M.kindOf(c) !== "adjust");
    const audio = clips.filter(c => M.trackKind(c.trackId) === "audio");
    const each = (list, fn) => () => list.forEach(c => { const live = M.getClip(c.id); if (live) fn(live); });
    const live = (c) => M.getClip(c.id) || c;
    const fps = M.fps();
    if (compound) { /* the compound section above */ }
    else if (clips.length === 1 || (clips.length === 2 && clips[0].linkId && clips[0].linkId === clips[1].linkId)) {
      // one clip, or a video and its own linked sound: the video's header
      const one = clips.find(c => M.trackKind(c.trackId) === "video") || first;
      this.renderClipHeader(one);
      foldByDefault("Details");
      this.section("Details",
        this.readout("Track", () => M.trackLabel(M.getTrack(live(one).trackId) || {})),
        this.readout("Start", () => timecode(live(one).start, fps)),
        this.readout("Duration", () => `${timecode(M.clipDur(live(one)), fps)}  (${shortTime(M.clipDur(live(one)))})`),
        !M.isStill(one) ? this.readout("Source in / out", () => `${live(one).in.toFixed(2)}s → ${live(one).out.toFixed(2)}s`) : null,
        this.readout("Media", () => (M.mediaOf(one) || {}).name || "?"));
    } else {
      this.section(`${clips.length} clips selected`, el("div.dim.help", {}, "Changes apply to every selected clip of the matching kind."));
    }

    // a shot and its linked audio share the same shot details: show them once
    const shotClip = clips.find(c => c.shotInfo && M.trackKind(c.trackId) === "video") || clips.find(c => c.shotInfo);
    if (shotClip && clips.every(c => c.mediaId === shotClip.mediaId && c.shotInfo?.index === shotClip.shotInfo.index)) this.renderShot(shotClip);
    const regenClip = compound ? null : clips.length === 1 || (clips.length === 2 && clips[0].linkId && clips[0].linkId === clips[1].linkId)
      ? clips.find(c => M.trackKind(c.trackId) === "video" && !M.isStill(c)) : null;
    if (regenClip) this.renderRegen(regenClip);

    if (video.length) {
      const pw = P().settings.width, ph = P().settings.height;
      this.defaults = { Opacity: 100, Scale: 100, "Scale X": 100, "Scale Y": 100, "Position X": 0, "Position Y": 0 };
      this.section("Video",
        this.keySlider("Opacity", video, "opacity", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 100, step: 0.5 }),
        this.keySlider("Scale", video, "scale", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 400, step: 0.5 }),
        this.keySlider("Scale X", video, "scaleX", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 400, step: 0.5 }),
        this.keySlider("Scale Y", video, "scaleY", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 400, step: 0.5 }),
        this.fitRow(video),
        this.keySlider("Position X", video, "x", { toUi: (v) => Math.round(v), fromUi: (v) => v, min: -pw, max: pw, step: 1 }),
        this.keySlider("Position Y", video, "y", { toUi: (v) => Math.round(v), fromUi: (v) => v, min: -ph, max: ph, step: 1 }),
        this.flipRow(video),
        this.keySlider("Rotation", video, "rotation", { toUi: (v) => Math.round(v * 10) / 10, fromUi: (v) => v, min: -360, max: 360, step: 0.5, format: (v) => v.toFixed(1) }),
        this.keySlider("Crop left", video, "cropL", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 99, step: 0.5 }),
        this.keySlider("Crop right", video, "cropR", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 99, step: 0.5 }),
        this.keySlider("Crop top", video, "cropT", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 99, step: 0.5 }),
        this.keySlider("Crop bottom", video, "cropB", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 99, step: 0.5 }),
        this.slider("Fade in", { get: () => (M.getClip(video[0].id) || video[0]).fadeIn || 0, set: (v) => each(video, c => { c.fadeIn = Math.min(v, M.clipDur(c)); })(), min: 0, max: 10, step: 1 / fps, format: (v) => v.toFixed(2), editLabel: "Video fade in" }),
        this.curveSelect("Fade in shape", video, "fadeInCurve"),
        this.slider("Fade out", { get: () => (M.getClip(video[0].id) || video[0]).fadeOut || 0, set: (v) => each(video, c => { c.fadeOut = Math.min(v, M.clipDur(c)); })(), min: 0, max: 10, step: 1 / fps, format: (v) => v.toFixed(2), editLabel: "Video fade out" }),
        this.curveSelect("Fade out shape", video, "fadeOutCurve"),
        el("div.btnrow", {}, el("button.small", { onclick: () => M.edit("Reset transform", each(video, c => {
            Object.assign(c, { opacity: 1, scale: 1, scaleX: 1, scaleY: 1, x: 0, y: 0, rotation: 0, cropL: 0, cropR: 0, cropT: 0, cropB: 0 });
            delete c.flipH; delete c.flipV;
            for (const n of ["opacity", "scale", "scaleX", "scaleY", "x", "y", "rotation", "cropL", "cropR", "cropT", "cropB"]) if (c.keys) delete c.keys[n];
          })) }, "Reset transform"),
          el("button.small", { title: "Show crop handles on the viewer (C)", onclick: () => this.app.overlay.setCropMode(!this.app.overlay.cropMode) }, "Crop on viewer"),
          el("button.small", { onclick: () => this.app.docks.show("colour") }, "Colour…")),
        this.keyHelp());
      this.section("Blend & mask", ...this.blendMaskRows(video));
    }

    if (adjust.length) this.renderAdjust(adjust);
    const gens = clips.filter(c => M.kindOf(c) === "solid" || M.kindOf(c) === "gradient");
    if (gens.length === 1) this.renderGenerator(gens[0]);
    const titles = clips.filter(c => M.kindOf(c) === "title");
    if (titles.length) this.renderTitle(titles);
    if (videoAll.length) this.renderEffects(videoAll);

    const timed = compound ? [] : clips.filter(c => !M.isStill(c));
    if (timed.length) this.renderSpeed(timed);

    if (audio.length) {
      this.defaults = { ...(this.defaults || {}), Volume: 0 };
      this.section("Audio",
        this.keySlider("Volume", audio, "volume", { toUi: (v) => Math.round(v * 10) / 10, fromUi: (v) => v, min: -60, max: 12, step: 0.1, format: (v) => v.toFixed(1) }),
        this.slider("Fade in ", { get: () => (M.getClip(audio[0].id) || audio[0]).fadeIn || 0, set: (v) => each(audio, c => { c.fadeIn = Math.min(v, M.clipDur(c)); })(), min: 0, max: 10, step: 0.01, format: (v) => v.toFixed(2), editLabel: "Audio fade in" }),
        this.curveSelect("Fade in shape ", audio, "fadeInCurve"),
        this.slider("Fade out ", { get: () => (M.getClip(audio[0].id) || audio[0]).fadeOut || 0, set: (v) => each(audio, c => { c.fadeOut = Math.min(v, M.clipDur(c)); })(), min: 0, max: 10, step: 0.01, format: (v) => v.toFixed(2), editLabel: "Audio fade out" }),
        this.curveSelect("Fade out shape ", audio, "fadeOutCurve"),
        el("div.dim.help", { style: { fontSize: "11px" } }, "Volume is in dB. Track level and pan are in the Mixer."),
        video.length ? null : this.keyHelp());
      if (!compound) this.renderAudioEffects(audio);
    }

    if (!compound && (clips.length === 1 || new Set(clips.map(c => c.mediaId)).size === 1)) {
      const item = M.mediaOf(first);
      if (item && item.has_metadata) this.renderGeneration(item);
    }
  }

  // Fit and fill: set the scales so the picture fits or fills the frame, as a whole or one axis at a time, and
  // desqueeze anamorphic footage. At the playhead when the scales are keyframed.
  // Blend mode and a rectangle / ellipse mask (with feather and invert), for the selected video clips.
  blendMaskRows(clips) {
    const first = () => M.getClip(clips[0].id) || clips[0];
    const each = (label, fn) => M.edit(label, () => { for (const c of clips) { const x = M.getClip(c.id); if (x) fn(x); } });
    const BLENDS = [["normal", "Normal"], ["multiply", "Multiply"], ["screen", "Screen"], ["overlay", "Overlay"], ["add", "Add"], ["darken", "Darken"],
      ["lighten", "Lighten"], ["difference", "Difference"], ["softlight", "Soft light"]];
    const blend = el("select", { onchange: () => each("Blend mode", c => { if (blend.value === "normal") delete c.blend; else c.blend = blend.value; }) },
      ...BLENDS.map(([v, l]) => el("option", { value: v }, l)));
    const shape = el("select", { onchange: () => each("Mask", c => {
      if (shape.value === "none") { delete c.mask; return; }
      c.mask = { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6, feather: 0.05, invert: false, ...(c.mask || {}), shape: shape.value, on: true };
    }) }, el("option", { value: "none" }, "None"), el("option", { value: "ellipse" }, "Ellipse"), el("option", { value: "rect" }, "Rectangle"));
    const invert = el("input", { type: "checkbox", onchange: () => each("Invert mask", c => { if (c.mask) c.mask.invert = invert.checked; }) });
    const rows = el("div");
    const pct = (label, key, min, max, fallback) => this.slider(label, {
      get: () => Math.round(((first().mask || {})[key] ?? fallback) * 1000) / 10,
      set: (v) => { for (const c of clips) { const x = M.getClip(c.id); if (x?.mask) x.mask[key] = v / 100; } },
      min, max, step: 0.5, format: (v) => v.toFixed(1), editLabel: `Mask ${label.toLowerCase()}` });
    rows.append(pct("Centre X", "cx", -50, 150, 0.5), pct("Centre Y", "cy", -50, 150, 0.5), pct("Width", "w", 1, 300, 0.6), pct("Height", "h", 1, 300, 0.6),
      pct("Feather", "feather", 0, 50, 0.05),
      el("div.field.wide", {}, el("label", {}, "Invert"), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, invert, "Show outside the shape instead")));
    const update = () => {
      const c = first();
      blend.value = c.blend || "normal";
      shape.value = c.mask ? (c.mask.shape || "ellipse") : "none";
      invert.checked = !!c.mask?.invert;
      rows.hidden = !c.mask;
    };
    update();
    this.refreshers.push(update);
    return [el("div.field.wide", {}, el("label", {}, "Blend mode"), blend), el("div.field.wide", {}, el("label", {}, "Mask"), shape), rows,
      el("div.dim.help", { style: { fontSize: "11px", marginTop: "4px" } }, "Mask sizes and positions are fractions of the clip's own picture (it moves and scales with the clip). Blend modes mix the clip with the tracks below it.")];
  }

  // Flip horizontal / vertical: mirror the picture (not keyframed). Several clips: flips them all one way.
  flipRow(clips) {
    const row = el("div.btnrow.fliprow");
    const btn = (key, label, title, icon) => {
      const on = () => clips.every(c => (M.getClip(c.id) || c)[key]);
      const b = el("button.small", { title, onclick: () => {
        const v = !on();
        M.edit(label, () => { for (const c of clips) { const x = M.getClip(c.id); if (x) { if (v) x[key] = true; else delete x[key]; } } });
      } }, icon, ` ${label}`);
      const update = () => b.classList.toggle("active", on());
      this.refreshers.push(update);
      update();
      return b;
    };
    row.append(el("span.dim", { style: { fontSize: "11px", minWidth: "64px" } }, "Flip"),
      btn("flipH", "Flip horizontal", "Mirror the picture left to right", "⇋"),
      btn("flipV", "Flip vertical", "Mirror the picture top to bottom", "⇵"));
    return row;
  }

  fitRow(list) {
    const apply = (label, fn) => M.edit(label, () => {
      const p = P();
      const pw = p.settings.width, ph = p.settings.height;
      for (const c0 of list) {
        const c = M.getClip(c0.id);
        if (!c) continue;
        const item = M.mediaOf(c);
        const own = item && !M.GENERATOR_KINDS.has(item.kind) && item.kind !== "title" && item.width && item.height;
        const sw = own ? item.width : pw, sh = own ? item.height : ph;
        const fit = Math.min(pw / sw, ph / sh);
        const w0 = sw * fit, h0 = sh * fit;   // its size at 100%
        const tau = clamp(state.playhead - c.start, 0, M.clipDur(c));
        const v = (n) => M.prop(c, n, tau);
        const set = (n, value) => M.setPropAt(c.id, n, tau, Math.round(value * 10000) / 10000);
        fn({ w0, h0, sw, sh, pw, ph, v, set });
      }
    });
    const btn = (label, title, fn) => el("button.small", { title, onclick: () => apply(label, fn) }, label);
    const centre = (set) => { set("x", 0); set("y", 0); };
    const anamorphic = el("select", { title: "Desqueeze anamorphic footage: stretches the width by the lens's squeeze factor", onchange: (e) => {
      const f = parseFloat(e.target.value);
      e.target.value = "";
      if (f) apply("Desqueeze", ({ set }) => { set("scaleX", f); set("scaleY", 1); });
    } }, el("option", { value: "" }, "Anamorphic…"), [["1", "None (1×)"], ["1.25", "1.25×"], ["1.33", "1.33×"], ["1.5", "1.5×"], ["1.65", "1.65×"], ["1.8", "1.8×"], ["2", "2×"]]
      .map(([v, l]) => el("option", { value: v }, l)));
    // picture in picture: a corner (or the centre) at a chosen size, with a margin
    const pipSize = el("select", { title: "Size of the picture in picture" }, ...[["0.25", "25%"], ["0.33", "33%"], ["0.5", "50%"]].map(([v, l]) => el("option", { value: v, selected: v === "0.33" }, l)));
    const pip = (label, sx, sy) => btn(label, `Picture in picture: ${{ "↖": "top left", "↗": "top right", "↙": "bottom left", "↘": "bottom right", "⊙": "centre" }[label]}`, ({ w0, h0, pw, ph, v, set }) => {
      const k = parseFloat(pipSize.value);
      set("scale", k);
      const w = w0 * k * v("scaleX"), h = h0 * k * v("scaleY"), margin = 0.035 * Math.min(pw, ph);
      set("x", sx * (pw / 2 - w / 2 - margin)); set("y", sy * (ph / 2 - h / 2 - margin));
    });
    const pipRow = el("div.field.wide", {}, el("label", {}, "Picture in picture"), el("div", { style: { display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" } },
      pipSize, pip("↖", -1, -1), pip("↗", 1, -1), pip("↙", -1, 1), pip("↘", 1, 1), pip("⊙", 0, 0)));
    return el("div", {}, el("div.field.wide", {}, el("label", {}, "Fit"), el("div", { style: { display: "flex", flexWrap: "wrap", gap: "4px" } },
      btn("Fit", "Fit the whole picture inside the frame (keeps its shape, including any stretch)", ({ w0, h0, pw, ph, v, set }) => { set("scale", Math.min(pw / (w0 * v("scaleX")), ph / (h0 * v("scaleY")))); centre(set); }),
      btn("Fill", "Fill the frame, cropping what spills over (keeps its shape)", ({ w0, h0, pw, ph, v, set }) => { set("scale", Math.max(pw / (w0 * v("scaleX")), ph / (h0 * v("scaleY")))); centre(set); }),
      btn("Stretch", "Stretch each axis to the frame exactly", ({ w0, h0, pw, ph, v, set }) => { set("scaleX", pw / (w0 * v("scale"))); set("scaleY", ph / (h0 * v("scale"))); centre(set); }),
      btn("Fill width", "Scale the picture evenly (keeps its shape) until it fills the frame's width", ({ w0, pw, v, set }) => { set("scale", pw / (w0 * v("scaleX"))); centre(set); }),
      btn("Fill height", "Scale the picture evenly (keeps its shape) until it fills the frame's height", ({ h0, ph, v, set }) => { set("scale", ph / (h0 * v("scaleY"))); centre(set); }),
      btn("Full size", "The clip at its own pixel size: one source pixel per project pixel, centred (e.g. 2048 × 2048 shown at 2048 × 2048 in a 1920 × 800 frame)",
        ({ w0, sw, set }) => { set("scale", sw / Math.max(1e-6, w0)); set("scaleX", 1); set("scaleY", 1); centre(set); }),
      btn("1:1", "Reset Scale X and Y to 100% (keeps Scale)", ({ set }) => { set("scaleX", 1); set("scaleY", 1); }),
      anamorphic)), pipRow);
  }

  // ---------------------------------------------------------------- keyframed fields
  keyHelp() {
    return el("div.dim.help", { style: { fontSize: "11px", marginTop: "6px", lineHeight: "1.45" } },
      "◆ adds or removes a keyframe at the playhead. Once a property has keyframes, changing it adds one automatically. On the timeline, Ctrl+click a clip's line to add one, drag points to move them and right-click a point for its ease. Right-click a clip to choose which property its line shows.");
  }

  curveSelect(label, list, field) {
    const sel = el("select", { onchange: (e) => M.edit("Fade shape", () => { for (const c of list) { const l = M.getClip(c.id); if (l) l[field] = e.target.value; } }) },
      FADE_CURVES.map(([id, text]) => el("option", { value: id }, text)));
    const update = () => { if (document.activeElement !== sel) sel.value = (M.getClip(list[0].id) || list[0])[field] || "linear"; };
    update();
    this.refreshers.push(update);
    return el("div.field.wide", {}, el("label", {}, label.trim()), sel);
  }

  // A slider for a keyable property, with ◀ ◆ ▶ keyframe controls and the ease of the key under the playhead.
  keySlider(label, list, name, { toUi, fromUi, min, max, step, format }) {
    const live = (c) => M.getClip(c.id) || c;
    const tauOf = (c) => state.playhead - live(c).start;
    const inside = (c) => { const t = tauOf(c); return t >= -1e-6 && t <= M.clipDur(live(c)) + 1e-6; };
    const primary = () => live(list[0]);
    const valueAt = (c) => M.prop(live(c), name, Math.max(0, Math.min(M.clipDur(live(c)), tauOf(c))));
    const field = this.slider(label, {
      get: () => toUi(valueAt(list[0])),
      set: (ui) => {
        const v = fromUi(ui);
        for (const c of list) {
          const l = live(c);
          if (M.hasKeys(l, name)) { if (inside(c)) M.setKeyAt(l.id, name, M.snapFrame(tauOf(c)), v); }
          else if (name === "speed") M.setSpeed([l.id], Math.max(0.01, v));
          else if (name.startsWith("fx:")) M.setEffectStatic(l, name, v);
          else l[name] = v;
        }
      }, min, max, step, format, editLabel: label,
    });
    const diamond = el("button.small.kbtn", { title: "Add / remove a keyframe at the playhead" }, "◆");
    const prev = el("button.small.kbtn", { title: "Previous keyframe" }, "◀");
    const next = el("button.small.kbtn", { title: "Next keyframe" }, "▶");
    const ease = el("select", { title: "Ease from this keyframe to the next" }, CURVES.map(([id, text]) => el("option", { value: id }, text)));
    const easeRow = el("div.field.wide.keyease", {}, el("label", {}, "↳ ease"), ease);
    const keyTimes = () => M.keysOf(primary(), name).map(k => primary().start + k.t).sort((a, b) => a - b);
    const update = () => {
      const c = primary();
      const keyed = M.hasKeys(c, name);
      const idx = inside(list[0]) ? M.keyIndexAt(c, name, tauOf(list[0])) : -1;
      diamond.classList.toggle("on", idx >= 0);
      diamond.classList.toggle("keyed", keyed);
      diamond.disabled = !inside(list[0]);
      diamond.title = inside(list[0]) ? (idx >= 0 ? "Remove the keyframe at the playhead" : "Add a keyframe at the playhead") : "Move the playhead over the clip to add keyframes";
      const times = keyTimes();
      prev.disabled = !times.some(t => t < state.playhead - 1e-4);
      next.disabled = !times.some(t => t > state.playhead + 1e-4);
      prev.hidden = next.hidden = !keyed;
      easeRow.hidden = idx < 0;
      if (idx >= 0 && document.activeElement !== ease) ease.value = M.keysOf(c, name)[idx].ease || "linear";
    };
    diamond.addEventListener("click", () => {
      const c = primary();
      const idx = M.keyIndexAt(c, name, tauOf(list[0]));
      M.edit(idx >= 0 ? "Remove keyframe" : "Add keyframe", () => {
        for (const item of list) {
          const l = live(item);
          if (!inside(item)) continue;
          const tau = M.snapFrame(tauOf(item));
          const i = M.keyIndexAt(l, name, tau);
          if (idx >= 0) { if (i >= 0) M.removeKey(l.id, name, i); }
          else M.setKeyAt(l.id, name, tau, M.prop(l, name, tau));
        }
      });
    });
    prev.addEventListener("click", () => { const t = keyTimes().filter(t => t < state.playhead - 1e-4).pop(); if (t !== undefined) { this.app.playback.pause(); this.app.playback.seek(t); } });
    next.addEventListener("click", () => { const t = keyTimes().find(t => t > state.playhead + 1e-4); if (t !== undefined) { this.app.playback.pause(); this.app.playback.seek(t); } });
    ease.addEventListener("change", () => M.edit("Keyframe ease", () => {
      for (const item of list) { const l = live(item); const i = M.keyIndexAt(l, name, tauOf(item)); if (i >= 0) M.setKeyEase(l.id, name, i, ease.value); }
    }));
    update();
    this.refreshers.push(update);
    field.classList.add("keyed");
    field.append(el("span.kctl", {}, prev, diamond, next));
    return el("div", {}, field, easeRow);
  }

  reverseRow(timed) {
    const box = el("input", { type: "checkbox" });
    const update = () => { box.checked = !!(M.getClip(timed[0].id) || timed[0]).reverse; };
    box.addEventListener("change", () => {
      M.edit("Reverse", () => M.setReverse(timed.map(c => c.id), box.checked));
      if (box.checked) for (const c of timed) this.app.prepareReverse(M.mediaOf(c));
    });
    update();
    this.refreshers.push(update);
    return el("div.field.wide", {}, el("label", {}, "Direction"), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, box, "Reverse (play backwards)"));
  }

  // ---------------------------------------------------------------- shots (from Detect shots)
  renderShot(clip) {
    const info = clip.shotInfo;
    const [a, b] = info.source || [0, 0];
    const parts = [el("div.kv", {}, el("span", {}, "Shot"), el("span", {}, `${info.index} of ${info.count}`),
      el("span", {}, "Source"), el("span", {}, `${a.toFixed(2)}s – ${b.toFixed(2)}s`))];
    if (!info.shots?.length) parts.push(el("div.dim.help", { style: { fontSize: "11px", marginTop: "6px" } }, "Found from the picture. This clip's prompt has no shot list."));
    for (const s of info.shots || []) {
      parts.push(el("div.dim", { style: { fontSize: "11px", margin: "8px 0 3px" } }, `Prompt: window ${s.window}, shot ${s.shot}`),
        el("div.prompt-box", {}, s.text),
        el("div.btnrow", {}, el("button.small", { onclick: () => navigator.clipboard?.writeText(s.text).then(() => toast("Shot text copied")) }, "Copy shot text")));
    }
    this.section("Shot", ...parts);
  }

  // ---------------------------------------------------------------- adjustment layers & generators
  renderAdjust(list) {
    const fps = M.fps();
    const each = (fn) => () => list.forEach(c => { const l = M.getClip(c.id); if (l) fn(l); });
    this.defaults = { ...(this.defaults || {}), Opacity: 100 };
    this.section("Adjustment layer",
      el("div.dim.help", { style: { fontSize: "11px", marginBottom: "6px", lineHeight: "1.45" } },
        "Its colour grade and effects apply to everything on the tracks below it, for as long as it lasts. Opacity mixes the result with the original."),
      this.keySlider("Opacity", list, "opacity", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 100, step: 0.5 }),
      this.slider("Fade in", { get: () => (M.getClip(list[0].id) || list[0]).fadeIn || 0, set: (v) => each(c => { c.fadeIn = Math.min(v, M.clipDur(c)); })(), min: 0, max: 10, step: 1 / fps, format: (v) => v.toFixed(2), editLabel: "Fade in" }),
      this.curveSelect("Fade in shape", list, "fadeInCurve"),
      this.slider("Fade out", { get: () => (M.getClip(list[0].id) || list[0]).fadeOut || 0, set: (v) => each(c => { c.fadeOut = Math.min(v, M.clipDur(c)); })(), min: 0, max: 10, step: 1 / fps, format: (v) => v.toFixed(2), editLabel: "Fade out" }),
      this.curveSelect("Fade out shape", list, "fadeOutCurve"),
      el("div.btnrow", {}, el("button.small", { onclick: () => this.app.docks.show("colour") }, "Colour…"), el("button.small", { onclick: () => this.app.docks.show("effects") }, "Effects…")));
  }

  renderGenerator(clip) {
    const live = () => M.getClip(clip.id) || clip;
    const kind = M.kindOf(clip);
    const set = (key, value, label) => M.edit(label, () => { const l = live(); l.gen = { ...(l.gen || {}), [key]: value }; }, { coalesceKey: `gen-${key}-${clip.id}` });
    const colour = (key, label) => {
      const input = el("input", { type: "color", value: live().gen?.[key] || "#000000", oninput: (e) => set(key, e.target.value, label) });
      this.refreshers.push(() => { if (document.activeElement !== input) input.value = live().gen?.[key] || "#000000"; });
      return el("div.field.wide", {}, el("label", {}, label), input);
    };
    const parts = kind === "solid" ? [colour("color", "Colour")] : [colour("color", "Start colour"), colour("color2", "End colour"),
      this.slider("Angle", { get: () => Number(live().gen?.angle) || 0, set: (v) => { const l = live(); l.gen = { ...(l.gen || {}), angle: v }; }, min: 0, max: 359, step: 1, format: (v) => Math.round(v), editLabel: "Gradient angle" }),
      el("div.dim.help", { style: { fontSize: "11px" } }, "The direction the gradient runs from the start colour to the end colour: 0° is left to right, 90° is bottom to top.")];
    this.section(kind === "solid" ? "Solid colour" : "Gradient", ...parts);
  }

  // ---------------------------------------------------------------- effects
  // Audio effects: reverb, echo, pitch, EQ, low and high cut, distortion (static/js/audiofx.js), in chain order.
  renderAudioEffects(list) {
    const holder = this.section("Audio effects");
    const add = el("select", { onchange: (e) => {
      const type = e.target.value;
      e.target.value = "";
      if (!type) return;
      M.edit(`Add ${AUDIO_EFFECTS[type].label}`, () => M.addAudioEffect(list.map(c => c.id), type, defaultAudioParams(type)));
      this.render();
    } }, el("option", { value: "" }, "Add audio effect…"), AUDIO_EFFECT_GROUPS.map(([group, ids]) =>
      el("optgroup", { label: group }, ids.map(id => el("option", { value: id }, AUDIO_EFFECTS[id].label)))));
    holder.append(el("div.field.wide", {}, el("label", {}, ""), add));
    if (list.length > 1) {
      const count = list.reduce((n, c) => n + (c.afx || []).length, 0);
      holder.append(el("div.dim", { style: { fontSize: "11px" } }, `${count} audio effect${count === 1 ? "" : "s"} across ${list.length} clips. Select one audio clip to edit them; Add adds to every selected audio clip.`));
      return;
    }
    const clip = list[0];
    const live = () => M.getClip(clip.id) || clip;
    const effects = live().afx || [];
    if (!effects.length) holder.append(el("div.dim", { style: { fontSize: "11px" } }, "No audio effects. Pick one above, or click one in the Effects panel."));
    effects.forEach((fx, index) => {
      const def = AUDIO_EFFECTS[fx.type];
      if (!def) return;
      const fxLive = () => (live().afx || []).find(f => f.id === fx.id) || fx;
      const change = (label, fn, key = null) => M.edit(label, () => M.updateAudioEffect(clip.id, fx.id, fn), { coalesceKey: key });
      const on = el("input", { type: "checkbox", checked: fx.on !== false, onchange: (e) => change(`${def.label} on/off`, f => { f.on = e.target.checked; }) });
      this.refreshers.push(() => { on.checked = fxLive().on !== false; });
      const head = el("div.fxhead", {}, on, el("span.fxname", {}, def.label), el("div.spacer"),
        el("button.small.kbtn", { title: "Move up (earlier in the chain)", disabled: index === 0, onclick: () => { M.edit("Reorder audio effects", () => M.moveAudioEffect(clip.id, fx.id, -1)); this.render(); } }, "▲"),
        el("button.small.kbtn", { title: "Move down (later in the chain)", disabled: index === effects.length - 1, onclick: () => { M.edit("Reorder audio effects", () => M.moveAudioEffect(clip.id, fx.id, 1)); this.render(); } }, "▼"),
        el("button.small.kbtn", { title: "Reset to defaults", onclick: () => { change(`Reset ${def.label}`, f => { f.params = defaultAudioParams(fx.type); }); this.render(); } }, "↺"),
        el("button.small.kbtn", { title: "Remove the effect", onclick: () => { M.edit(`Remove ${def.label}`, () => M.removeAudioEffect(clip.id, fx.id)); this.render(); } }, "✕"));
      const rows = def.params.map(p => {
        const label = (p.unit ? `${p.label} (${p.unit})` : p.label) + "\u200b".repeat(index + 1);
        this.defaults = { ...(this.defaults || {}), [label]: p.def };
        return this.slider(label, { get: () => fxLive().params?.[p.key] ?? p.def,
          set: (v) => M.updateAudioEffect(clip.id, fx.id, f => { f.params = { ...(f.params || {}), [p.key]: v }; }),
          min: p.min, max: p.max, step: p.step, format: (v) => (+v).toFixed(p.step < 1 ? 1 : 0), editLabel: `${def.label} ${p.label}` });
      });
      const monitor = MONITORED.includes(fx.type) ? eqMonitor(this.app, clip.id, fx.id, "curve") : null;
      const card = el(`div.fxcard${fx.on === false ? ".off" : ""}`, { "data-collapse-key": `afx:${fx.id}` }, head, monitor, ...rows);
      this.refreshers.push(() => card.classList.toggle("off", fxLive().on === false));
      holder.append(card);
    });
  }

  renderEffects(list) {
    const holder = this.section("Effects");
    const add = el("select", { onchange: (e) => {
      const type = e.target.value;
      e.target.value = "";
      if (!type) return;
      M.edit(`Add ${EFFECTS[type].label}`, () => M.addEffect(list.map(c => c.id), type, defaultEffectParams(type)));
      this.render();
    } }, el("option", { value: "" }, "Add effect…"), EFFECT_ORDER.map(id => el("option", { value: id }, EFFECTS[id].label)));
    holder.append(el("div.field.wide", {}, el("label", {}, ""), add));
    if (list.length > 1) {
      const count = list.reduce((n, c) => n + (c.effects || []).length, 0);
      holder.append(el("div.dim", { style: { fontSize: "11px" } }, `${count} effect${count === 1 ? "" : "s"} across ${list.length} clips. Select one clip to edit its effects; Add effect adds to every selected clip.`),
        count ? el("div.btnrow", {}, el("button.small.danger", { onclick: () => { M.edit("Remove effects", () => { for (const c of list) { const l = M.getClip(c.id); if (l) for (const f of [...(l.effects || [])]) M.removeEffect(l.id, f.id); } }); this.render(); } }, "Remove all effects")) : null);
      return;
    }
    const clip = list[0];
    const live = () => M.getClip(clip.id) || clip;
    const effects = live().effects || [];
    if (!effects.length) holder.append(el("div.dim", { style: { fontSize: "11px" } }, "No effects. Pick one above, or drag one from the Effects panel onto the clip."));
    effects.forEach((fx, index) => {
      const def = EFFECTS[fx.type];
      if (!def) return;
      const fxLive = () => (live().effects || []).find(f => f.id === fx.id) || fx;
      const change = (label, fn) => M.edit(label, () => M.updateEffect(clip.id, fx.id, fn));
      const on = el("input", { type: "checkbox", checked: fx.on !== false, title: "Turn the effect on or off", onchange: (e) => change(`${def.label} on/off`, f => { f.on = e.target.checked; }) });
      this.refreshers.push(() => { on.checked = fxLive().on !== false; });
      const head = el("div.fxhead", {}, on, el("span.fxname", { title: "Click to fold or unfold this effect" }, def.label), el("div.spacer"),
        el("button.small.kbtn", { title: "Move up (earlier in the chain)", disabled: index === 0, onclick: () => { M.edit("Reorder effects", () => M.moveEffect(clip.id, fx.id, -1)); this.render(); } }, "▲"),
        el("button.small.kbtn", { title: "Move down (later in the chain)", disabled: index === effects.length - 1, onclick: () => { M.edit("Reorder effects", () => M.moveEffect(clip.id, fx.id, 1)); this.render(); } }, "▼"),
        el("button.small.kbtn", { title: "Reset to defaults", onclick: () => { M.edit(`Reset ${def.label}`, () => {
          const l = live();
          for (const name of Object.keys(l.keys || {})) if (name.startsWith(`fx:${fx.id}:`)) delete l.keys[name];
          M.updateEffect(clip.id, fx.id, f => { f.params = defaultEffectParams(fx.type); });
        }); this.render(); } }, "↺"),
        el("button.small.kbtn", { title: "Remove the effect", onclick: () => { M.edit(`Remove ${def.label}`, () => M.removeEffect(clip.id, fx.id)); this.render(); } }, "✕"));
      const rows = [];
      for (const p of def.params) {
        const value = () => fxLive().params?.[p.key] ?? p.def;
        if (p.type === "check") {
          const box = el("input", { type: "checkbox", checked: !!value(), onchange: (e) => change(`${def.label} ${p.label}`, f => { f.params[p.key] = e.target.checked; }) });
          this.refreshers.push(() => { box.checked = !!value(); });
          rows.push(el("div.field.wide", {}, el("label", {}, ""), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, box, p.label)));
        } else if (p.type === "color") {
          const input = el("input", { type: "color", value: value(), oninput: (e) => M.edit(`${def.label} ${p.label}`, () => M.updateEffect(clip.id, fx.id, f => { f.params[p.key] = e.target.value; }), { coalesceKey: `fxc-${fx.id}-${p.key}` }) });
          this.refreshers.push(() => { if (document.activeElement !== input) input.value = value(); });
          rows.push(el("div.field.wide", {}, el("label", {}, p.label), input));
        } else if (p.type === "select") {
          const sel = el("select", { onchange: (e) => change(`${def.label} ${p.label}`, f => { f.params[p.key] = parseFloat(e.target.value); }) },
            p.options.map(([v, label]) => el("option", { value: v, selected: Math.abs(v - value()) < 1e-6 }, label)));
          rows.push(el("div.field.wide", {}, el("label", {}, p.label), sel));
        } else {
          const lane = M.effectLane(fx.id, p.key);
          const label = p.label + "\u200b".repeat(index);   // keeps slider labels unique between effects
          this.defaults = { ...(this.defaults || {}), [label]: p.def };
          rows.push(this.keySlider(label, [clip], lane, { toUi: (v) => Math.round(v * 10) / 10, fromUi: (v) => v, min: p.min, max: p.max, step: p.step, format: (v) => (+v).toFixed(p.step < 1 ? 1 : 0) }));
        }
      }
      const card = el(`div.fxcard${fx.on === false ? ".off" : ""}`, { "data-collapse-key": `fx:${fx.id}` }, head, ...rows);
      this.refreshers.push(() => card.classList.toggle("off", fxLive().on === false));
      holder.append(card);
    });
    if (effects.length) holder.append(el("div.dim.help", { style: { fontSize: "11px", marginTop: "4px" } }, "Effects run top to bottom, after the colour grade. Sliders keyframe with ◆ like any other property."));
  }

  // ---------------------------------------------------------------- regeneration & takes
  renderRegen(clip) {
    const live = () => M.getClip(clip.id) || clip;
    const jobsBox = el("div.rgjobs");
    const drawJobs = () => {
      jobsBox.innerHTML = "";
      for (const job of this.app.regen.forClip(clip.id)) {
        const pct = Math.round((job.progress || 0) * 100);
        const text = job.status === "error" ? `Failed: ${job.error || job.message}` : job.status === "queued" ? "Waiting in WanGP's queue…" : `${pct}% · ${job.message || "Generating…"}`;
        const what = job.kind === "compose" ? MODE_LABEL[job.mode] || job.mode : job.mode === "extend" ? "Extending" : "Regenerating";
        const preview = job.preview && job.status === "running"
          ? (job.preview === "mp4" ? el("video.rgpreview", { src: `api/regen/jobs/${job.id}/preview?v=${job.previewAt}`, autoplay: true, loop: true, muted: true, playsInline: true })
            : el("img.rgpreview", { src: `api/regen/jobs/${job.id}/preview?v=${job.previewAt}` })) : null;
        jobsBox.append(el(`div.rgjob.${job.status}`, {},
          el("div.rgbar", {}, el("div", { style: { width: `${job.status === "error" ? 100 : pct}%` } })),
          el("div.rgjobline", {}, el("span", {}, `${what} · seed ${job.seed}`), el("span.dim", {}, text),
            job.status === "error" ? el("button.small", { onclick: () => this.app.regen.dismiss(job.id) }, "Clear")
              : el("button.small", { onclick: () => this.app.regen.cancel(job.id) }, "Cancel")),
          job.pins?.length ? el("div.dim.small", {}, job.pins.map(p => `${p.place === "before" ? "previous" : "next"} clip ${p.grade} grade`).join(" · ")) : null,
          preview));
      }
    };
    drawJobs();
    this.cleanups.push(bus.on("regen-jobs", drawJobs));
    const parts = [jobsBox];
    const g = live().gen;
    if (g) {
      const fps = M.fps();
      const seam = live().seam || {};
      const verdict = (side, v) => v ? el(`span.seam.${(v.verdict || "unknown").replace(" ", "-")}`, { title: v.ratio != null ? `Join change ${v.ratio}x the motion around it` : "" }, `${side}: ${v.verdict}`) : null;
      const previewJoin = (t) => { this.app.playback.pause(); this.app.playback.seek(Math.max(0, t - 2)); this.app.playback.play(); setTimeout(() => this.app.playback.pause(), 4000); };
      parts.push(el("div.kv", { style: { marginTop: "8px" } },
        el("span", {}, "Generated"), el("span", {}, `${MODE_LABEL[g.mode] || g.mode} · seed ${g.seed}`),
        el("span", {}, "Pins"), el("span", {}, (g.pins || []).map(p => `${p.place === "before" ? "previous" : "next"}: ${p.grade}`).join(", ") || "none")),
        el("div.seams", {}, verdict("Into it", seam.left), verdict("Out of it", seam.right),
          !seam.left && !seam.right ? el("span.dim.small", {}, "Measuring the joins…") : null),
        el("div.btnrow", {},
          el("button.small", { title: "Play 2s either side of the join into this clip", onclick: () => previewJoin(live().start) }, "▶ Join in"),
          el("button.small", { title: "Play 2s either side of the join out of this clip", onclick: () => previewJoin(M.clipEnd(live())) }, "▶ Join out"),
          el("button.small", { title: "Measure the joins (and the join match) again", onclick: () => { this.app.regen.rateSeams(clip.id); if (live().level?.on !== false) this.app.regen.matchJoins(clip.id); } }, "Re-measure")));
      const lv = live().level;
      const lockBox = el("input", { type: "checkbox", checked: !!lv && lv.on !== false, onchange: (e) => {
        if (e.target.checked && (!lv || lv.mediaId !== live().mediaId)) { M.edit("Join match", () => { const l = live(); l.level = { ...(l.level || {}), on: true }; }); this.app.regen.matchJoins(clip.id); }
        else M.edit("Join match", () => { const l = live(); l.level = { ...(l.level || {}), on: e.target.checked }; });
      } });
      const describe = (part, m, what) => !m ? null : part ? `${what} ${m.offset >= 0 ? "+" : ""}${(m.offset ?? 0).toFixed(1)}%` : `${what} fine`;
      const lvText = !lv ? "off" : lv.mediaId !== live().mediaId ? "measuring…" : [describe(lv.open, lv.measured?.open, "opening"), describe(lv.close, lv.measured?.close, "closing")].filter(Boolean).join(", ") || "nothing to correct";
      parts.push(el("label.rrow", { title: "Corrects the clip's exposure and colour where it meets the footage it joins, fading out over about half a second" }, lockBox, el("span", {}, `Join match · ${lvText}`)));
      if (!live().seam) this.app.regen.rateSeams(clip.id);
    }
    const takes = live().takes || [];
    const rows = takes.map((t, i) => {
      const active = (live().takeIndex || 0) === i;
      return el(`div.take${active ? ".active" : ""}`, { onclick: () => { if (!active) M.edit("Switch take", () => M.setTake(clip.id, i)); this.app.regen.rateSeams(clip.id); if (live().gen && live().level?.on !== false) this.app.regen.matchJoins(clip.id); } },
        el("span.takeno", {}, t.final ? "F" : String(i + 1)),
        el("span.takelabel", {}, t.label, t.final && isStale(live()) ? el("span.warn", {}, " · out of date") : null, t.seed != null ? el("span.dim", {}, ` · seed ${t.seed}`) : null,
          i > 0 ? el("span.dim", {}, ` · ${t.audio === "keep" ? "original audio" : "new audio"}`) : null),
        el("span.dim", {}, `${Math.abs(t.out - t.in).toFixed(1)}s`),
        i > 0 ? el("button.small.kbtn", { title: "Remove this take from the clip (the file stays in the Media panel)",
          onclick: (e) => { e.stopPropagation(); M.edit("Remove take", () => M.removeTake(clip.id, i)); } }, "✕") : null);
    });
    if (takes.length) parts.push(el("div.takes", {}, el("div.dim", { style: { fontSize: "11px", margin: "6px 0 4px" } }, "Takes (click to use one):"), ...rows));
    parts.push(el("div.dim.help", { style: { fontSize: "11px", marginTop: "6px", lineHeight: "1.45" } },
      "Generations run in WanGP's queue. The clip before is handed to H3 as motion context (or pinned inside the run), and the clip after is pinned at the run's end and trimmed off, so the new footage continues out of and into them; latent grade when saved latents exist. Generating the same slot again adds a take."));
    const sec = this.section("Generation", ...parts);
    // nothing to show until the clip has been generated, has takes or has a job running
    const settle = () => { sec.hidden = !g && takes.length < 2 && !jobsBox.children.length; };
    settle();
    this.cleanups.push(bus.on("regen-jobs", settle));
  }

  // ---------------------------------------------------------------- the selected clip's header
  // Its picture, name (click to rename), where it sits, and its actions as chips: generate around it, enhance it,
  // switch takes. The details (track, times, source range) are in the Details section under it.
  renderClipHeader(clip) {
    const live = () => M.getClip(clip.id) || clip;
    const item = M.mediaOf(clip);
    const fps = M.fps();
    const thumb = el("div.ih-thumb");
    if (item?.kind === "video" && item.thumbs === "ready") Object.assign(thumb.style, { backgroundImage: `url(api/media/${item.id}/thumbs)`, backgroundSize: `${(item.thumb_count || 1) * 100}% 100%`, backgroundPosition: "0 0" });
    else if (item?.kind === "image") thumb.style.backgroundImage = `url(api/media/${item.id}/original)`;
    else thumb.classList.add(M.trackKind(clip.trackId) === "audio" ? "audio" : "other");
    const name = el("input.ih-name", { type: "text", value: clip.name || item?.name || "", title: "The clip's name: click to rename it", "aria-label": "Clip name",
      onchange: (e) => M.edit("Rename clip", () => { live().name = e.target.value; }) });
    const sub = el("div.ih-sub");
    const update = () => {
      const c = live(), takes = c.takes || [];
      sub.textContent = [M.trackLabel(M.getTrack(c.trackId) || {}), `${timecode(c.start, fps)} → ${timecode(M.clipEnd(c), fps)}`, shortTime(M.clipDur(c)),
        takes.length > 1 ? `take ${(c.takeIndex || 0) + 1} of ${takes.length}` : null].filter(Boolean).join(" · ");
    };
    update();
    this.refreshers.push(update);
    const chips = el("div.ih-chips");
    const chip = (label, title, action, disabled = false) => chips.append(el("button.chip", { title, disabled, onclick: action }, label));
    const video = M.trackKind(clip.trackId) === "video" && !M.isStill(clip) && !M.isGenerator(clip);
    if (video) {
      const gen = (label, mode, title) => { const why = sides(mode, { clipId: clip.id }).reason; chip(label, why || title, () => openGenerate(this.app, mode, { clipId: clip.id }), !!why); };
      gen("Extend", "extend", "Continue this clip from its last frames");
      gen("Prepend", "prepend", "Generate what happens before this clip, running into its first frames");
      gen("Replace", "replace", "Regenerate this clip so it joins its neighbours (comes back as a take)");
      gen("Bridge", "bridge", "Generate a new piece between this clip and the next one");
      if (canRegenerate(clip)) chip("Fresh take", "A new take of this shot from its prompt, without pinned neighbours", () => openRegenDialog(this.app, clip.id, "new"));
      if (live().gen) chip("Reroll", "Generate this again with a new seed; the result is added as another take", () => rerollFor(this.app, live()));
    }
    if (canEnhance(clip)) chip("Enhance", "Upscale it or apply DLSS 5 Neural Rendering (or another of WanGP's upscalers), previewed first, kept as a take", () => openEnhance(this.app, clip.id));
    const takes = live().takes || [];
    if (takes.length > 1) chip(`Takes · ${takes.length} ▾`, "Switch to another take", (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      showMenu(r.left, r.bottom + 2, takes.map((t, i) => ({ label: `${i + 1}. ${t.label || "Take"}`, check: (live().takeIndex || 0) === i,
        action: () => M.edit("Switch take", () => M.setTake(clip.id, i)) })));
    });
    const box = el("div.insp-clip", {}, el("div.ih-top", {}, thumb, el("div.ih-text", {}, name, sub)), chips.children.length ? chips : null);
    this.body.append(box);
  }

  // ---------------------------------------------------------------- titles
  renderTitle(list) {
    const live = () => M.getClip(list[0].id) || list[0];
    const t0 = () => M.mergeTitle(live().title);
    const update = (fn, label = "Title", key = null) => M.edit(label, () => {
      for (const c of list) { const l = M.getClip(c.id); if (l) { const t = M.mergeTitle(l.title); fn(t); l.title = t; } }
    }, key ? { coalesceKey: `title-${key}-${list[0].id}` } : {});
    const text = el("textarea", { rows: 3, value: t0().text, oninput: (e) => update(t => { t.text = e.target.value; }, "Title text", "text") });
    const fonts = [...new Set([...(this.app.status?.fonts || []), ...FONT_FALLBACK])];
    const font = el("select", { onchange: (e) => update(t => { t.font = e.target.value; }, "Font") }, fonts.map(f => el("option", { value: f, selected: f === t0().font, style: { fontFamily: f } }, f)));
    const num = (value, min, max, step, fn, key) => el("input", { type: "number", value, min, max, step, style: { width: "64px" }, onchange: (e) => { const v = parseFloat(e.target.value); if (isFinite(v)) update(t => fn(t, clamp(v, min, max)), "Title", key); } });
    const color = (value, fn, key) => el("input", { type: "color", value, oninput: (e) => update(t => fn(t, e.target.value), "Title colour", key) });
    const check = (value, label, fn) => el("label", { style: { display: "flex", gap: "4px", alignItems: "center", color: "inherit" } }, el("input", { type: "checkbox", checked: value, onchange: (e) => update(t => fn(t, e.target.checked)) }), label);
    const t = t0();
    const align = el("select", { onchange: (e) => update(t => { t.align = e.target.value; }, "Alignment") }, [["left", "Left"], ["center", "Centre"], ["right", "Right"]].map(([v, l]) => el("option", { value: v, selected: v === t.align }, l)));
    const row = (label, ...items) => el("div.field.wide", {}, el("label", {}, label), el("div", { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } }, ...items));
    this.section("Title",
      text,
      row("Font", font),
      row("Size", num(t.size, 4, 800, 1, (t, v) => { t.size = v; }, "size"), check(t.bold, "Bold", (t, v) => { t.bold = v; }), check(t.italic, "Italic", (t, v) => { t.italic = v; })),
      row("Colour", color(t.color, (t, v) => { t.color = v; }, "color"), align),
      row("Line height", num(t.lineHeight, 0.5, 3, 0.05, (t, v) => { t.lineHeight = v; }, "lh")),
      row("Outline", check(t.outline.on, "On", (t, v) => { t.outline.on = v; }), color(t.outline.color, (t, v) => { t.outline.color = v; }, "oc"), num(t.outline.width, 0, 60, 1, (t, v) => { t.outline.width = v; }, "ow")),
      row("Shadow", check(t.shadow.on, "On", (t, v) => { t.shadow.on = v; }), color(t.shadow.color, (t, v) => { t.shadow.color = v; }, "sc"),
        el("span.dim", {}, "blur"), num(t.shadow.blur, 0, 100, 1, (t, v) => { t.shadow.blur = v; }, "sb"),
        el("span.dim", {}, "x"), num(t.shadow.x, -100, 100, 1, (t, v) => { t.shadow.x = v; }, "sx"),
        el("span.dim", {}, "y"), num(t.shadow.y, -100, 100, 1, (t, v) => { t.shadow.y = v; }, "sy"),
        el("span.dim", {}, "opacity"), num(t.shadow.opacity, 0, 1, 0.05, (t, v) => { t.shadow.opacity = v; }, "so")),
      row("Background", check(t.box.on, "Box", (t, v) => { t.box.on = v; }), color(t.box.color, (t, v) => { t.box.color = v; }, "bc"),
        el("span.dim", {}, "opacity"), num(t.box.opacity, 0, 1, 0.05, (t, v) => { t.box.opacity = v; }, "bo"),
        el("span.dim", {}, "padding"), num(t.box.padding, 0, 400, 1, (t, v) => { t.box.padding = v; }, "bp")),
      el("div.dim.help", { style: { fontSize: "11px", marginTop: "4px" } }, "Position, scale, rotation, opacity and fades are in the Video section and can be keyframed to animate the title."));
  }

  // ---------------------------------------------------------------- speed
  renderSpeed(timed) {
    const live = (c) => M.getClip(c.id) || c;
    const first = () => live(timed[0]);
    const interp = el("select", {}, [["default", "Export default"], ["nearest", "Nearest frame"], ["blend", "Frame blend"], ["rife", "Optical flow (RIFE)"]].map(([v, l]) => el("option", { value: v }, l)));
    interp.addEventListener("change", () => M.edit("Interpolation", () => { for (const c of timed) { const l = live(c); if (l) l.interp = interp.value; } }));
    const graph = el("canvas.speedgraph", { title: "Speed over the clip. Click to move the playhead." });
    graph.addEventListener("click", (e) => {
      const c = first(), r = graph.getBoundingClientRect();
      this.app.playback.pause();
      this.app.playback.seek(c.start + (e.clientX - r.left) / r.width * M.clipDur(c));
    });
    const drawGraph = () => {
      const c = first();
      const w = Math.max(60, Math.round(graph.clientWidth * DPR())), h = Math.round(56 * DPR());
      if (graph.width !== w || graph.height !== h) { graph.width = w; graph.height = h; }
      const ctx = graph.getContext("2d");
      ctx.fillStyle = "#0e0f12"; ctx.fillRect(0, 0, w, h);
      const d = M.clipDur(c) || 1;
      const ks = M.keysOf(c, "speed");
      const maxV = Math.max(1.2, ...ks.map(k => k.v), M.speeds(c)[0]) * 1.1;
      const yOf = (v) => h - 4 - (h - 8) * v / maxV;
      ctx.strokeStyle = "rgba(255,255,255,.12)"; ctx.beginPath(); ctx.moveTo(0, yOf(1)); ctx.lineTo(w, yOf(1)); ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,.35)"; ctx.font = `${9 * DPR()}px Segoe UI, sans-serif`; ctx.fillText("100%", 3, yOf(1) - 2);
      ctx.strokeStyle = "#ffe14d"; ctx.lineWidth = 1.5 * DPR(); ctx.beginPath();
      for (let i = 0; i <= w; i += 2) { const v = M.speedAt(c, i / w * d); i ? ctx.lineTo(i, yOf(v)) : ctx.moveTo(i, yOf(v)); }
      ctx.stroke();
      ctx.fillStyle = "#ffe14d";
      for (const k of ks) { const x = k.t / d * w, y = yOf(k.v); ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y); ctx.lineTo(x, y + 4); ctx.lineTo(x - 4, y); ctx.fill(); }
      const px = (state.playhead - c.start) / d * w;
      if (px >= 0 && px <= w) { ctx.fillStyle = "#ff4d4d"; ctx.fillRect(px, 0, DPR(), h); }
    };
    const ramp = (from, to, curveName) => {
      M.edit("Speed ramp", () => {
        for (const item of timed) {
          const c = live(item);
          const d = M.clipDur(c);
          const tau = state.playhead - c.start;
          const startAt = tau > M.frameDur() && tau < d - M.frameDur() ? M.snapFrame(tau) : 0;
          const keys = startAt > 0
            ? [{ t: 0, v: from, ease: "linear" }, { t: startAt, v: from, ease: curveName }, { t: d, v: to, ease: "linear" }]
            : [{ t: 0, v: from, ease: curveName }, { t: d, v: to, ease: "linear" }];
          M.setSpeedKeys(c.id, keys);
        }
      });
    };
    const update = () => { if (document.activeElement !== interp) interp.value = first().interp || "default"; requestAnimationFrame(drawGraph); };
    update();
    this.refreshers.push(update);
    const keyed = M.hasSpeedKeys(first());
    this.section("Speed",
      this.keySlider("Speed %", timed, "speed", { toUi: (v) => Math.round(v * 1000) / 10, fromUi: (v) => v / 100, min: 0, max: 1000, step: 1 }),
      graph,
      el("div.btnrow", {}, [25, 50, 100, 200, 400].map(p => el("button.small", { title: `Constant ${p}% (removes speed keyframes)`, onclick: () => M.edit("Change speed", () => M.setSpeed(timed.map(c => c.id), p / 100)) }, `${p}%`))),
      el("div.btnrow", {},
        el("button.small", { title: "Smoothly slow to a complete stop and hold the frame. Starts at the playhead if it is over the clip, otherwise at the clip start.", onclick: () => ramp(M.speedAt(first(), Math.max(0, state.playhead - first().start)) || 1, 0, "s_curve") }, "Ramp to stop"),
        el("button.small", { title: "Ease into 25% slow motion", onclick: () => ramp(M.speedAt(first(), Math.max(0, state.playhead - first().start)) || 1, 0.25, "s_curve") }, "Ease to slow-mo"),
        el("button.small", { title: "Ease from 25% up to normal speed", onclick: () => ramp(0.25, 1, "s_curve") }, "Speed up"),
        keyed ? el("button.small", { title: "Remove the speed keyframes and keep the speed at the start", onclick: () => M.edit("Clear speed keyframes", () => { for (const c of timed) M.setSpeedKeys(live(c).id, []); }) }, "Clear ramp") : null),
      el("div.field.wide", {}, el("label", {}, "In-betweens"), interp),
      this.reverseRow(timed),
      el("div.btnrow", {}, el("button.small", { title: "Insert a held frame of the clip under the playhead (Shift+F)", onclick: () => this.app.freezeFrame() }, "Freeze frame at playhead")),
      el("div.dim.help", { style: { fontSize: "11px", marginTop: "4px" } },
        "Speed can go down to 0% (the frame holds). Ramps keep the clip's length and change how much of the source it uses. Ramp presets start at the playhead when it is over the clip. Right-click a clip > Show keyframes > Speed to edit the curve on the timeline. Optical flow is applied on export."));
  }

  // ---------------------------------------------------------------- generation metadata (WanGP outputs)
  async renderGeneration(item) {
    const holder = this.section("Generation", el("div.dim", {}, "Loading…"));
    let meta = this.metaCache.get(item.id);
    if (!meta) {
      try { meta = await api(`api/media/${item.id}/metadata`); this.metaCache.set(item.id, meta); }
      catch (_) { meta = {}; }
    }
    holder.innerHTML = "";
    holder.append(el("h4", {}, "Generation"));
    const prompt = meta.prompt || meta.text_prompt || "";
    if (prompt) holder.append(el("div.prompt-box", {}, prompt));
    // WanGP's setting is the generation size; with the H3 VAE ×2 (or other upsampling) the file is bigger, as the gallery's "real" size
    const real = item.width && item.height ? `${item.width}x${item.height}` : "";
    const resolution = meta.resolution && real && String(meta.resolution).replace(/\s/g, "") !== real ? `${meta.resolution} (real: ${real})` : meta.resolution;
    const rows = [["Model", meta.model_type || meta.model_filename || meta.type], ["Seed", meta.seed], ["Resolution", resolution], ["Frames", meta.video_length],
                  ["Steps", meta.num_inference_steps], ["Guidance", meta.guidance_scale], ["Negative", meta.negative_prompt]].filter(([, v]) => v !== undefined && v !== null && v !== "");
    if (rows.length) holder.append(el("div.kv", { style: { marginTop: "6px" } }, rows.flatMap(([k, v]) => [el("span", {}, k), el("span", {}, String(v))])));
    holder.append(el("div.btnrow", {}, prompt ? el("button.small", { onclick: () => navigator.clipboard?.writeText(prompt).then(() => toast("Prompt copied")) }, "Copy prompt") : null,
      el("button.small", { onclick: () => navigator.clipboard?.writeText(JSON.stringify(meta, null, 2)).then(() => toast("Settings copied as JSON")) }, "Copy all settings")));
  }

  // ---------------------------------------------------------------- transition
  renderTransition() {
    const tr = P().transitions.find(t => t.id === state.selTransition);
    if (!tr) return;
    const live = () => P().transitions.find(x => x.id === tr.id) || tr;
    const params = () => (live().params ||= {});
    const audio = isAudioTransition(tr.type);
    const setParam = (key, value, label, coalesce = false) =>
      M.edit(label, () => { live().params = { ...params(), [key]: value }; }, coalesce ? { coalesceKey: `trp-${key}-${tr.id}` } : {});
    const options = audio ? AUDIO_TRANSITIONS.map(a => [a.id, a.label]) : FAMILIES.map(f => [f.id, f.label]);
    const select = el("select", { onchange: (e) => {
      const type = e.target.value;
      M.edit("Transition type", () => { const t = live(); t.type = type; t.params = audio ? {} : { ...DEFAULT_PARAMS[type] }; });
      this.render();
    } }, options.map(([id, label]) => el("option", { value: id, selected: id === tr.type }, label)));
    const warn = el("div.warn");
    const updateWarn = () => {
      const h = M.transitionHandles(live());
      if (!h) { warn.textContent = ""; return; }
      const parts = [];
      if (h.spareA + 1e-3 < h.neededA) parts.push(`the outgoing clip has ${h.spareA.toFixed(2)}s of extra footage (it needs ${h.neededA.toFixed(2)}s)`);
      if (h.spareB + 1e-3 < h.neededB) parts.push(`the incoming clip has ${h.spareB.toFixed(2)}s before its in-point (it needs ${h.neededB.toFixed(2)}s)`);
      warn.textContent = parts.length ? `${parts.join(" and ")[0].toUpperCase()}${parts.join(" and ").slice(1)}; the first/last frame is held for the rest.` : "";
    };
    updateWarn();
    this.refreshers.push(updateWarn);

    const controls = [];
    const p0 = params();
    const check = (key, text, label) => {
      const box = el("input", { type: "checkbox", checked: !!p0[key], onchange: (e) => setParam(key, e.target.checked, label) });
      this.refreshers.push(() => { box.checked = !!params()[key]; });
      return el("div.field.wide", {}, el("label", {}, ""), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, box, text));
    };
    const choose = (key, list, text, after) => {
      const sel = el("select", { onchange: (e) => { setParam(key, e.target.value, text); if (after) this.render(); } },
        list.map(([id, label]) => el("option", { value: id, selected: id === p0[key] }, label)));
      return el("div.field.wide", {}, el("label", {}, text), sel);
    };
    const angle = () => {
      const presets = el("div.btnrow", {}, ANGLE_PRESETS.map(([deg, arrow]) => el("button.small", { title: `${deg}°`, style: { minWidth: "30px" }, onclick: () => setParam("angle", deg, "Transition angle") }, arrow)));
      return [this.slider("Angle", { get: () => Number(params().angle) || 0, set: (v) => { live().params = { ...params(), angle: v }; }, min: 0, max: 359, step: 1, format: (v) => Math.round(v), editLabel: "Transition angle" }),
        presets, el("div.dim.help", { style: { fontSize: "11px" } }, "The direction the edge travels: 0° moves right, 90° moves up.")];
    };
    if (tr.type === "dissolve") {
      controls.push(choose("style", DISSOLVE_STYLES, "Style", true));
      if (p0.style === "dip") {
        const colour = el("input", { type: "color", value: p0.color || "#000000", oninput: (e) => setParam("color", e.target.value, "Dip colour", true) });
        controls.push(el("div.field.wide", {}, el("label", {}, "Colour"), colour));
      }
    } else if (tr.type === "wipe") controls.push(...angle());
    else if (tr.type === "slide") controls.push(...angle(), check("push", "Push (the outgoing clip moves out too)", "Push"));
    else if (tr.type === "iris") controls.push(choose("shape", IRIS_SHAPES, "Shape"), check("reverse", "Reverse (close in instead of opening out)", "Reverse"));
    else if (tr.type === "clock") controls.push(check("reverse", "Reverse (anticlockwise)", "Reverse"));
    else if (tr.type === "blinds") {
      controls.push(...angle());
      controls.push(this.slider("Blinds", { get: () => Number(params().count) || 8, set: (v) => { live().params = { ...params(), count: Math.round(v) }; }, min: 2, max: 40, step: 1, format: (v) => Math.round(v), editLabel: "Blind count" }));
    } else if (tr.type === "barn") controls.push(...angle(), check("reverse", "Reverse (doors close)", "Reverse"));

    this.section(audio ? "Audio transition" : "Video transition",
      el("div.field.wide", {}, el("label", {}, "Type"), select),
      ...controls,
      el("div.field.wide", {}, el("label", {}, "Position"), el("select", { onchange: (e) => M.edit("Transition position", () => { const t = live(); if (e.target.value === "center") delete t.align; else t.align = e.target.value; }) },
        M.TRANSITION_ALIGN.map(([v, l]) => el("option", { value: v, selected: v === (tr.align || "center") }, l)))),
      this.numberField("Duration (s)", { get: () => live().duration, set: (v) => { live().duration = v; }, min: M.frameDur(), max: 30, step: 1 / M.fps() }),
      warn,
      el("div.btnrow", {}, el("button.small.danger", { onclick: () => M.edit("Delete transition", () => { P().transitions = P().transitions.filter(t => t.id !== tr.id); }) }, "Delete transition")));
    if (hasEdge(tr.type)) this.renderEdge(live);
  }

  // Edge of wipes, slides, irises etc: hard with an optional coloured border, or feathered (border = softness).
  renderEdge(live) {
    const feather = el("input", { type: "checkbox" });
    const colour = el("input", { type: "color", style: { width: "48px", height: "24px", padding: "0" } });
    const note = el("div.dim", { style: { fontSize: "11px", marginTop: "4px" } });
    const update = () => {
      const t = live();
      feather.checked = !!t.feather;
      if (document.activeElement !== colour) colour.value = t.borderColor || "#ffffff";
      colour.disabled = !!t.feather;
      note.textContent = t.feather ? "Feather on: Border sets how soft the edge is." : "Feather off: Border draws a solid line in the colour on the right. 0% is a clean hard edge.";
    };
    feather.addEventListener("change", () => M.edit("Transition feather", () => {
      const t = live();
      t.feather = feather.checked;
      if (t.feather && !(t.border > 0)) t.border = 0.1;
    }));
    colour.addEventListener("input", () => M.edit("Border colour", () => { live().borderColor = colour.value; }, { coalesceKey: `bcol-${live().id}` }));
    update();
    this.refreshers.push(update);
    this.section("Edge",
      el("div.field.wide", {}, el("label", {}, "Feather"), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, feather, "Soft edge")),
      el("div", { style: { display: "flex", alignItems: "center", gap: "6px" } },
        el("div", { style: { flex: "1" } }, this.slider("Border", { get: () => Math.round((live().border || 0) * 1000) / 10, set: (v) => { live().border = v / 100; },
          min: 0, max: MAX_BORDER * 100, step: 0.5, format: (v) => v.toFixed(1), editLabel: "Transition border" })),
        colour),
      note);
  }

  // ---------------------------------------------------------------- project & media
  renderProject() {
    const s = P().settings;
    const res = el("select", { onchange: (e) => {
      if (!e.target.value) return;
      const [w, h] = e.target.value.split("x").map(Number);
      M.edit("Resolution", () => { s.width = w; s.height = h; s.auto = false; });
      bus.emit("settings");
    } }, el("option", { value: "" }, "Presets…"), RES_PRESETS.map(([group, list]) => el("optgroup", { label: group }, list.map(([w, h]) => el("option", { value: `${w}x${h}` }, `${w} × ${h}${h >= 2160 || w >= 3840 ? " (4K)" : ""}`)))));
    const fpsSel = el("select", { onchange: (e) => { const v = parseFloat(e.target.value); if (v) { M.edit("Frame rate", () => { s.fps = v; s.auto = false; }); bus.emit("settings"); } } },
      el("option", { value: "" }, "Presets…"), FPS_PRESETS.map(f => el("option", { value: f }, `${f} fps`)));
    this.section("Project",
      el("div.dim", { style: { marginBottom: "6px", fontSize: "12px" } }, s.auto ? "The first video you add sets the resolution and frame rate." : ""),
      this.numberField("Width", { get: () => s.width, set: (v) => {
        const w = Math.round(v / 2) * 2;
        if (s.lockAspect && s.width) s.height = Math.max(64, Math.round(s.height * w / s.width / 2) * 2);   // keep the shape
        s.width = w; s.auto = false; bus.emit("settings");
      }, min: 64, max: 8192, step: 2, editLabel: "Resolution" }),
      this.numberField("Height", { get: () => s.height, set: (v) => {
        const h = Math.round(v / 2) * 2;
        if (s.lockAspect && s.height) s.width = Math.max(64, Math.round(s.width * h / s.height / 2) * 2);
        s.height = h; s.auto = false; bus.emit("settings");
      }, min: 64, max: 8192, step: 2, editLabel: "Resolution" }),
      el("label.rrow", {}, el("input", { type: "checkbox", checked: !!s.lockAspect, onchange: (e) => M.edit("Lock aspect ratio", () => { s.lockAspect = e.target.checked; }) }),
        el("span", {}, "Lock the aspect ratio (changing one side changes the other)")),
      this.readout("Aspect", () => `${(s.width / s.height).toFixed(3)}:1`),
      el("div.field.wide", {}, el("label", {}, ""), res),
      this.numberField("Frame rate", { get: () => s.fps, set: (v) => { s.fps = v; s.auto = false; bus.emit("settings"); }, min: 1, max: 240, step: 0.001, editLabel: "Frame rate" }),
      el("div.field.wide", {}, el("label", {}, ""), fpsSel),
      this.readout("Length", () => timecode(M.timelineEnd(), M.fps())),
      this.readout("Clips", () => `${P().clips.length} on ${P().tracks.length} tracks`));
    genSection(this);
    this.section("Tips", el("div.dim", { style: { fontSize: "12px", lineHeight: "1.5" } },
      "Drag media onto the timeline. V/B/R switch between Select, Blade and Range. M toggles the magnetic timeline, S toggles snapping. Right-click clips and panel tabs for more options. Help → Shortcuts lists every key."));
  }

  renderMedia(item) {
    const rows = [["Name", item.name], ["Kind", item.kind], ["Path", item.path], item.width ? ["Size", `${item.width} × ${item.height}`] : null,
      item.fps ? ["Frame rate", `${item.fps} fps`] : null, item.duration ? ["Duration", shortTime(item.duration)] : null,
      item.vcodec ? ["Video codec", item.vcodec] : null, item.acodec ? ["Audio codec", item.acodec] : null,
      ["Preview", item.proxy === "ready" ? "Proxy ready" : item.proxy === "error" ? `Proxy failed (${item.error || "?"})` : item.proxy === "none" ? "Original file" : "Building proxy…"]].filter(Boolean);
    this.section("Media", el("div.kv", {}, rows.flatMap(([k, v]) => [el("span", {}, k), el("span", {}, String(v))])));
    if (item.has_metadata) this.renderGeneration(item);
  }
}
