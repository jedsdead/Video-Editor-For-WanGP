// Effects panel: generators (title, solid colour, gradient, adjustment layer) and video effects.
// Drag a generator onto a video track; drag an effect onto a clip, or click it to add it to the selected clips.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { el, toast } from "./util.js";
import { EFFECTS, EFFECT_ORDER, GENERATORS, LOOKS, lookRGB, defaultEffectParams } from "./effects.js";
import { AUDIO_EFFECTS, AUDIO_EFFECT_GROUPS, defaultAudioParams } from "./audiofx.js";

// A small picture for an audio effect: a waveform, shaped by what the effect does.
function paintAudioEffect(canvas, type) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  ctx.fillStyle = "#1d2a26"; ctx.fillRect(0, 0, w, h);
  const wave = (amp, freq, color, x0 = 0, x1 = w, decay = 0) => {
    ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let x = x0; x <= x1; x++) {
      const e = decay ? Math.exp(-decay * (x - x0) / w) : 1;
      const y = h / 2 + Math.sin(x / w * freq * Math.PI * 2) * amp * e;
      x === x0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  };
  if (type === "reverb") { wave(16, 3, "#7fd6a8", 0, w * 0.35); wave(14, 9, "rgba(127,214,168,.6)", w * 0.3, w, 2.5); }
  else if (type === "echo") { for (let k = 0; k < 4; k++) wave(16 * Math.pow(0.6, k), 3, `rgba(127,214,168,${1 - k * 0.22})`, k * w / 4, k * w / 4 + w / 5); }
  else if (type === "pitch") { wave(14, 2, "rgba(127,214,168,.45)"); wave(14, 5, "#7fd6a8"); }
  else if (type === "eq" || type === "lowcut" || type === "highcut") {
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 2; ctx.beginPath();
    for (let x = 0; x <= w; x++) {
      const u = x / w;
      const g = type === "lowcut" ? 1 / (1 + Math.pow(0.25 / Math.max(u, 0.01), 4)) : type === "highcut" ? 1 / (1 + Math.pow(u / 0.7, 6)) : 0.5 + 0.3 * Math.cos(u * Math.PI * 2);
      const y = h - 8 - g * (h - 16);
      x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.stroke();
  } else if (type === "distortion") {
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let x = 0; x <= w; x++) { const y = h / 2 + Math.tanh(Math.sin(x / w * 6 * Math.PI) * 4) * 16; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
  } else if (["bandpass", "notch", "peak", "autofilter"].includes(type)) {
    // a frequency response (log axis, centre at the middle)
    const curve = (u) => {
      const d = (u - 0.5) * 6;
      if (type === "bandpass") return 1 / (1 + d * d);
      if (type === "notch") return 1 - 1 / (1 + 40 * d * d);
      if (type === "peak") return 0.45 + 0.4 / (1 + d * d);
      return 1 / (1 + Math.pow(Math.max(u, 0.01) / 0.55, 6)) * (1 + 0.6 * Math.exp(-Math.pow((u - 0.55) * 14, 2)));
    };
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 2; ctx.beginPath();
    for (let x = 0; x <= w; x++) { const y = h - 8 - Math.min(1.1, curve(x / w)) * (h - 18); x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
    if (type === "autofilter") { ctx.fillStyle = "#7fd6a8"; ctx.font = "14px sans-serif"; ctx.fillText("⇄", w * 0.47, 16); }
  } else if (type === "geq") {
    const gains = [0.5, 0.65, 0.75, 0.6, 0.45, 0.4, 0.55, 0.7, 0.6, 0.45];
    gains.forEach((g, i) => {
      const x = 6 + i * (w - 12) / 10;
      ctx.fillStyle = "rgba(127,214,168,.25)"; ctx.fillRect(x, 6, 5, h - 12);
      ctx.fillStyle = "#7fd6a8"; ctx.fillRect(x - 1, 6 + (1 - g) * (h - 16), 7, 4);
    });
  } else if (type === "compressor" || type === "limiter") {
    // the gain curve: straight, then bending flat over the threshold
    ctx.strokeStyle = "rgba(127,214,168,.35)"; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(8, h - 6); ctx.lineTo(w - 8, 6); ctx.stroke();
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 2; ctx.beginPath();
    const knee = type === "limiter" ? 0.55 : 0.5, slope = type === "limiter" ? 0 : 0.3;
    for (let x = 8; x <= w - 8; x++) {
      const u = (x - 8) / (w - 16), v = u < knee ? u : knee + (u - knee) * slope;
      const y = h - 6 - v * (h - 12);
      x === 8 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  } else if (type === "tremolo") {
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let x = 0; x <= w; x++) { const env = 0.55 + 0.45 * Math.sin(x / w * 4 * Math.PI); const y = h / 2 + Math.sin(x / w * 30 * Math.PI) * 18 * env; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
  } else if (type === "autopan") {
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 2; ctx.beginPath();
    for (let y = 4; y <= h - 4; y++) { const x = w / 2 + Math.sin((y - 4) / (h - 8) * 2 * Math.PI) * w * 0.35; y === 4 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
    ctx.stroke();
    ctx.fillStyle = "#7fd6a8"; ctx.font = "11px sans-serif"; ctx.fillText("L", 4, h / 2 + 4); ctx.fillText("R", w - 11, h / 2 + 4);
  } else if (type === "ringmod") {
    ctx.strokeStyle = "#7fd6a8"; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let x = 0; x <= w; x++) { const y = h / 2 + Math.sin(x / w * 4 * Math.PI) * Math.sin(x / w * 26 * Math.PI) * 18; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
  } else if (["chorus", "flanger", "phaser", "vibrato"].includes(type)) {
    const layers = type === "vibrato" ? 1 : 3;
    for (let k = 0; k < layers; k++) {
      ctx.strokeStyle = k ? `rgba(127,214,168,${0.55 - k * 0.15})` : "#7fd6a8"; ctx.lineWidth = 1.5; ctx.beginPath();
      for (let x = 0; x <= w; x++) {
        const wob = type === "vibrato" ? Math.sin(x / w * 2 * Math.PI) * 2.5 : k * 0.35 + (type === "flanger" ? x / w : 0) * k;
        const y = h / 2 + Math.sin(x / w * 5 * Math.PI + wob) * 16;
        x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  }
}

const BLURB = {
  blur: "Gaussian blur", sharpen: "Crisper detail", denoise: "Smooth noise, keep edges", vignette: "Darken the edges", grain: "Animated film grain",
  bw: "Black and white", chroma: "Key out green or blue", flip: "Mirror the picture", pixelate: "Mosaic blocks",
  aberration: "Colour fringing", letterbox: "Cinema bars", look: "Colour looks: teal & orange, day for night, matrix, sepia…",
  glow: "Soft light bleeding from the bright parts", posterize: "Flat bands of colour", invert: "Negative image", scanlines: "CRT / video lines",
  __title__: "Text with font, outline and shadow", __solid__: "A full-frame colour", __gradient__: "Two-colour linear gradient",
  __adjust__: "Grade and effects for everything below",
};

// A small scene for the effect previews: sky, sun and hills.
function scene(ctx, w, h, green = false) {
  if (green) { ctx.fillStyle = "#16c235"; ctx.fillRect(0, 0, w, h); }
  else {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#3d6fb6"); sky.addColorStop(1, "#f0a35e");
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#ffe08a"; ctx.beginPath(); ctx.arc(w * 0.7, h * 0.42, h * 0.16, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = "#2f5a3a"; ctx.beginPath(); ctx.moveTo(0, h);
  for (let x = 0; x <= w; x += 4) ctx.lineTo(x, h * 0.72 - Math.sin(x / w * 7) * h * 0.08);
  ctx.lineTo(w, h); ctx.fill();
  ctx.fillStyle = "#e9e4d8"; ctx.fillRect(w * 0.18, h * 0.38, w * 0.12, h * 0.34);
  ctx.fillStyle = "#8a3b2b"; ctx.beginPath(); ctx.moveTo(w * 0.15, h * 0.4); ctx.lineTo(w * 0.24, h * 0.24); ctx.lineTo(w * 0.33, h * 0.4); ctx.fill();
}

function paintEffect(canvas, type) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (type === "blur") { ctx.filter = "blur(2.5px)"; scene(ctx, w, h); }
  else if (type === "bw") { ctx.filter = "grayscale(1)"; scene(ctx, w, h); }
  else if (type === "denoise") { ctx.filter = "blur(0.6px)"; scene(ctx, w, h); }
  else if (type === "sharpen") { ctx.filter = "contrast(1.35) saturate(1.15)"; scene(ctx, w, h); }
  else if (type === "flip") { ctx.translate(w, 0); ctx.scale(-1, 1); scene(ctx, w, h); }
  else if (type === "pixelate") {
    const small = document.createElement("canvas"); small.width = Math.ceil(w / 8); small.height = Math.ceil(h / 8);
    scene(small.getContext("2d"), small.width, small.height);
    ctx.imageSmoothingEnabled = false; ctx.drawImage(small, 0, 0, w, h);
  } else if (type === "chroma") {
    for (let y = 0; y < h; y += 6) for (let x = 0; x < w; x += 6) { ctx.fillStyle = (x + y) / 6 % 2 ? "#3a3d45" : "#2a2c32"; ctx.fillRect(x, y, 6, 6); }
    const fg = document.createElement("canvas"); fg.width = w; fg.height = h;
    const f = fg.getContext("2d"); scene(f, w, h, true);
    const img = f.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 1] > 150 && img.data[i] < 80) img.data[i + 3] = 0;
    f.putImageData(img, 0, 0); ctx.drawImage(fg, 0, 0);
  } else if (type === "aberration") {
    scene(ctx, w, h);
    const img = ctx.getImageData(0, 0, w, h), out = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, dx = Math.round((x - w / 2) * 0.05);
      const r = (y * w + Math.min(w - 1, Math.max(0, x + dx))) * 4, b = (y * w + Math.min(w - 1, Math.max(0, x - dx))) * 4;
      out.data[i] = img.data[r]; out.data[i + 1] = img.data[i + 1]; out.data[i + 2] = img.data[b + 2]; out.data[i + 3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  } else {
    scene(ctx, w, h);
    if (type === "vignette") {
      const g = ctx.createRadialGradient(w / 2, h / 2, h * 0.25, w / 2, h / 2, w * 0.6);
      g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,.85)");
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    } else if (type === "grain") {
      const img = ctx.getImageData(0, 0, w, h);
      for (let i = 0; i < img.data.length; i += 4) { const n = (Math.random() - 0.5) * 70; for (let c = 0; c < 3; c++) img.data[i + c] += n; }
      ctx.putImageData(img, 0, 0);
    } else if (type === "letterbox") {
      ctx.fillStyle = "#000"; const bar = h * 0.17; ctx.fillRect(0, 0, w, bar); ctx.fillRect(0, h - bar, w, bar);
    } else if (type === "glow") {
      const g = ctx.createRadialGradient(w * 0.7, h * 0.42, h * 0.1, w * 0.7, h * 0.42, h * 0.6);
      g.addColorStop(0, "rgba(255,240,190,.75)"); g.addColorStop(1, "rgba(255,240,190,0)");
      ctx.globalCompositeOperation = "screen"; ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    } else if (type === "posterize" || type === "invert") {
      const img = ctx.getImageData(0, 0, w, h);
      for (let i = 0; i < img.data.length; i += 4) for (let c = 0; c < 3; c++) {
        const v = img.data[i + c];
        img.data[i + c] = type === "invert" ? 255 - v : Math.round(Math.round(v / 255 * 3) / 3 * 255);
      }
      ctx.putImageData(img, 0, 0);
    } else if (type === "scanlines") {
      ctx.fillStyle = "rgba(0,0,0,.35)"; for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
    }
  }
  ctx.restore();
}

// A colour look's preview: the scene with the look worked out pixel by pixel (the same maths as the viewer).
export function paintLook(canvas, style) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  scene(ctx, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const r = lookRGB(style, [img.data[i] / 255, img.data[i + 1] / 255, img.data[i + 2] / 255]);
    img.data[i] = r[0] * 255; img.data[i + 1] = r[1] * 255; img.data[i + 2] = r[2] * 255;
  }
  ctx.putImageData(img, 0, 0);
}

// A tile for a colour look: click adds it to the selected video clips (or changes the look they have), drag onto a clip.
export function lookTile(app, look, { small = false } = {}) {
  const canvas = el("canvas", { width: small ? 72 : 96, height: small ? 40 : 54 });
  paintLook(canvas, look.id);
  return el("div.ttile.fxtile", {
    draggable: true, title: `${look.label}: a colour look on top of the clip's grade. Click to give it to the selected clips (it replaces a look they already have), or drag onto a clip. Set how much in the Inspector.`,
    ondragstart: (e) => { e.dataTransfer.setData("text/x-ve-effect", `look:${look.id}`); e.dataTransfer.effectAllowed = "copy"; },
    onclick: () => {
      const ids = M.editTargets().filter(c => M.trackKind(c.trackId) === "video").map(c => c.id);
      if (!ids.length) { toast("Select a video clip first, or drag the look onto one", "warn"); return; }
      applyLook(app, look.id, ids);
    },
  }, canvas, el("span", {}, look.label));
}

// Give clips a look: changes the look effect a clip already has (keeping its amount and keyframes), else adds one.
export function applyLook(app, style, ids) {
  const look = LOOKS.find(l => l.id === style);
  let n = 0;
  M.edit(`Look: ${look?.label || style}`, () => {
    for (const id of ids) {
      const c = M.getClip(id);
      if (!c || M.trackKind(c.trackId) !== "video") continue;
      const fx = (c.effects || []).find(f => f.type === "look");
      if (fx) fx.params = { ...fx.params, style };
      else M.addEffect([id], "look", { ...defaultEffectParams("look"), style });
      n++;
    }
  });
  if (n) toast(`${look?.label || "Look"} on ${n} clip${n > 1 ? "s" : ""}`);
  bus.emit("selection");
}

function paintGenerator(canvas, kind) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  if (kind === "title") {
    scene(ctx, w, h); ctx.fillStyle = "rgba(0,0,0,.25)"; ctx.fillRect(0, 0, w, h);
    ctx.font = "bold 22px Segoe UI, system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(0,0,0,.6)"; ctx.fillText("Title", w / 2 + 1.5, h / 2 + 1.5);
    ctx.fillStyle = "#fff"; ctx.fillText("Title", w / 2, h / 2);
  } else if (kind === "solid") { ctx.fillStyle = "#1b2a49"; ctx.fillRect(0, 0, w, h); }
  else if (kind === "gradient") { const g = ctx.createLinearGradient(0, h, 0, 0); g.addColorStop(0, "#1b2a49"); g.addColorStop(1, "#c86b3c"); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); }
  else if (kind === "adjust") {
    scene(ctx, w, h);
    ctx.save(); ctx.beginPath(); ctx.rect(w / 2, 0, w / 2, h); ctx.clip();
    ctx.filter = "grayscale(.6) contrast(1.3) sepia(.4)"; scene(ctx, w, h); ctx.restore();
    ctx.strokeStyle = "rgba(255,255,255,.8)"; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.stroke();
  }
}

export class EffectsPanel {
  constructor(app) {
    this.app = app;
    this.filter = "";
    this.grid = el("div.panel-scroll");
    this.node = el("div", {},
      el("div.panel-toolbar", {},
        el("input", { type: "search", placeholder: "Filter", style: { flex: "1", minWidth: "60px" }, oninput: (e) => { this.filter = e.target.value.toLowerCase(); this.render(); } })),
      this.grid);
    bus.on("drop-effect", ({ type, hit }) => this.dropOnClip(type, hit));
    bus.on("page", () => this.render());
    this.render();
  }

  match(label, key) { return !this.filter || label.toLowerCase().includes(this.filter) || (BLURB[key] || "").toLowerCase().includes(this.filter); }

  render() {
    this.grid.innerHTML = "";
    // the Audio page lists only audio effects
    const audioPage = document.body.dataset.page === "audio";
    const gens = audioPage ? [] : GENERATORS.filter(g => this.match(g.label, g.id));
    const fx = audioPage ? [] : EFFECT_ORDER.filter(id => id !== "look" && this.match(EFFECTS[id].label, id));
    const looks = audioPage ? [] : LOOKS.filter(l => this.match(l.label, "look"));
    const afxMatch = (id) => !this.filter || AUDIO_EFFECTS[id].label.toLowerCase().includes(this.filter) || AUDIO_EFFECTS[id].blurb.toLowerCase().includes(this.filter);
    const afxGroups = AUDIO_EFFECT_GROUPS.map(([group, ids]) => [group, ids.filter(afxMatch)]).filter(([, ids]) => ids.length);
    const afx = afxGroups.flatMap(([, ids]) => ids);
    const head = (title, n) => el("div.tsection", { "data-collapse-key": `group:effects:${title.toLowerCase()}`, title: "Click to fold or unfold. Alt+click folds or unfolds them all." }, title, el("span.tcount", {}, String(n)));
    this.grid.classList.toggle("filtering", !!this.filter);
    if (gens.length) this.grid.append(head("Generators", gens.length), el("div.tgrid", {}, gens.map(g => this.generatorTile(g))));
    if (fx.length) this.grid.append(head("Video effects", fx.length), el("div.tgrid", {}, fx.map(id => this.effectTile(id))));
    if (looks.length) this.grid.append(head("Colour looks", looks.length), el("div.tgrid", {}, looks.map(l => lookTile(this.app, l))));
    for (const [group, ids] of afxGroups) this.grid.append(head(`Audio · ${group}`, ids.length), el("div.tgrid", {}, ids.map(id => this.audioTile(id))));
    if (!gens.length && !fx.length && !looks.length && !afx.length) this.grid.append(el("div.empty-note", {}, "Nothing matches."));
    this.grid.append(el("div.dim", { style: { fontSize: "11px", marginTop: "8px", lineHeight: "1.45" } },
      "Generators: drag onto a video track, or double-click to add at the playhead on the top track. Effects: drag onto a clip, or click to add to the selected clips (audio effects go on audio clips). Edit, reorder and keyframe effects in the Inspector."));
  }

  generatorTile(g) {
    const canvas = el("canvas", { width: 96, height: 54 });
    paintGenerator(canvas, g.kind);
    return el("div.ttile.fxtile", {
      draggable: true, title: `${g.label}: ${BLURB[g.id]}`,
      ondragstart: (e) => { e.dataTransfer.setData("text/x-ve-media", g.id); e.dataTransfer.effectAllowed = "copy"; window.__veDragMedia = g.id; },
      ondragend: () => { window.__veDragMedia = null; },
      ondblclick: () => this.addGenerator(g.id),
    }, canvas, el("span", {}, g.label));
  }

  effectTile(id) {
    const canvas = el("canvas", { width: 96, height: 54 });
    paintEffect(canvas, id);
    return el("div.ttile.fxtile", {
      draggable: true, title: `${EFFECTS[id].label}: ${BLURB[id]}. Drag onto a clip, or click to add it to the selected clips.`,
      ondragstart: (e) => { e.dataTransfer.setData("text/x-ve-effect", id); e.dataTransfer.effectAllowed = "copy"; },
      onclick: () => this.applyToSelection(id),
    }, canvas, el("span", {}, EFFECTS[id].label));
  }

  audioTile(id) {
    const canvas = el("canvas", { width: 96, height: 54 });
    paintAudioEffect(canvas, id);
    return el("div.ttile.fxtile", {
      draggable: true, title: `${AUDIO_EFFECTS[id].label}: ${AUDIO_EFFECTS[id].blurb}. Drag onto an audio clip, or click to add it to the selected audio clips.`,
      ondragstart: (e) => { e.dataTransfer.setData("text/x-ve-effect", `audio:${id}`); e.dataTransfer.effectAllowed = "copy"; },
      onclick: () => this.applyAudio(id, M.selectedClips().filter(c => M.trackKind(c.trackId) === "audio").map(c => c.id)),
    }, canvas, el("span", {}, AUDIO_EFFECTS[id].label));
  }

  applyAudio(type, ids) {
    if (!ids.length) { toast("Select an audio clip first, or drag the effect onto one", "warn"); return; }
    const added = M.edit(`Add ${AUDIO_EFFECTS[type].label}`, () => M.addAudioEffect(ids, type, defaultAudioParams(type)));
    if (added && added.length) { this.app.docks.show("inspector"); toast(`${AUDIO_EFFECTS[type].label} added to ${added.length} audio clip${added.length > 1 ? "s" : ""}`); }
  }

  // Generators go on the top video track at the playhead (the title also has Shift+T). If something is already there,
  // a new video track is added above so nothing gets overwritten.
  addGenerator(mediaId, at = null) {
    const item = P().media[mediaId];
    if (!item) return;
    const t = M.snapFrame(at ?? state.playhead);
    const clips = M.edit(`Add ${item.name.toLowerCase()}`, () => {
      const tracks = M.videoTracks();
      let track = tracks[tracks.length - 1];
      const busy = M.clipsOn(track.id).some(c => c.start < t + M.DEFAULT_STILL - 1e-6 && M.clipEnd(c) > t + 1e-6);
      if (busy) track = M.addTrack("video");
      return M.placeMedia(item, track.id, t);
    });
    if (clips) { M.select(clips.map(c => c.id)); this.app.docks.show("inspector"); }
  }

  apply(type, ids) {
    const added = M.edit(`Add ${EFFECTS[type].label}`, () => M.addEffect(ids, type, defaultEffectParams(type)));
    if (added && added.length) {
      this.app.docks.show("inspector");
      toast(`${EFFECTS[type].label} added to ${added.length} clip${added.length > 1 ? "s" : ""}`);
    }
    return added;
  }

  applyToSelection(type) {
    const ids = M.editTargets().filter(c => M.trackKind(c.trackId) === "video").map(c => c.id);
    if (!ids.length) { toast("Select a video clip first, or drag the effect onto one", "warn"); return; }
    this.apply(type, ids);
  }

  dropOnClip(type, hit) {
    if (type.startsWith("audio:")) {
      const kind = type.slice(6);
      if (!hit || !hit.clip || hit.row?.kind !== "audio") { toast("Drop an audio effect onto a clip on an audio track", "warn"); return; }
      const ids = state.selection.has(hit.clip.id) ? M.selectedClips().filter(c => M.trackKind(c.trackId) === "audio").map(c => c.id) : [hit.clip.id];
      if (!state.selection.has(hit.clip.id)) M.select([hit.clip.id]);
      this.applyAudio(kind, ids);
      return;
    }
    if (!hit || !hit.clip || hit.row?.kind !== "video") { toast("Drop the effect onto a clip on a video track", "warn"); return; }
    if (!state.selection.has(hit.clip.id)) M.select([hit.clip.id]);
    // onto a closed compound clip: the compound's own effects (on top of its clips')
    const ids = M.editTargets().filter(c => M.trackKind(c.trackId) === "video").map(c => c.id);
    if (type.startsWith("look:")) { applyLook(this.app, +type.slice(5), ids); return; }
    this.apply(type, ids);
  }
}
