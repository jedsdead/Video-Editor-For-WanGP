// Project model, timeline maths and every editing operation. All edits go through edit(), which records undo history.
// The speed/ramp maths mirrors timeline_math.py so the preview and the export agree.
import { Emitter, uid, clamp } from "./util.js";
import { presetTransition, normalizeTransition } from "./transitions.js";
import * as K from "./keys.js";
import { keyValue, keyIntegral, cropKeys, curve } from "./keys.js";

export const bus = new Emitter();
const EPS = 1e-6;

export const DEFAULT_STILL = 5;

export function defaultGrade() {
  return { enabled: true, lift: { x: 0, y: 0, master: 0 }, gamma: { x: 0, y: 0, master: 0 }, gain: { x: 0, y: 0, master: 0 },
           exposure: 0, contrast: 0, saturation: 1, temperature: 0, tint: 0, dehaze: 0, clarity: 0, lut: null, lutMix: 1,
           // Final Cut style tonal wheels (used when style is "zones")
           style: "lgg", master: zone(), shadows: zone(), mids: zone(), highs: zone(), zoneLow: 0.33, zoneHigh: 0.67 };
}
function zone() { return { x: 0, y: 0, bright: 0, sat: 1 }; }
// Numeric grade fields that can be keyframed; each is stored as its own key lane "grade:<field>".
export const GRADE_FIELDS = ["lift.x", "lift.y", "lift.master", "gamma.x", "gamma.y", "gamma.master", "gain.x", "gain.y", "gain.master",
                             "exposure", "contrast", "saturation", "temperature", "tint", "lutMix", "dehaze", "clarity",
                             ...["master", "shadows", "mids", "highs"].flatMap(z => [`${z}.x`, `${z}.y`, `${z}.bright`, `${z}.sat`]), "zoneLow", "zoneHigh"];

export function defaultFx() {
  return { eq: { on: false, low: { f: 120, g: 0 }, mid: { f: 1000, g: 0, q: 1 }, high: { f: 8000, g: 0 } },
           comp: { on: false, threshold: -18, ratio: 3, attack: 10, release: 150, makeup: 0 } };
}

export function defaultTitle() {
  return { text: "Title", font: "Segoe UI", size: 96, bold: true, italic: false, color: "#ffffff", align: "center", lineHeight: 1.15,
           outline: { on: false, color: "#000000", width: 4 }, shadow: { on: true, color: "#000000", blur: 8, x: 3, y: 3, opacity: 0.6 },
           box: { on: false, color: "#000000", opacity: 0.5, padding: 24 } };
}
export const TITLE_MEDIA = { id: "__title__", kind: "title", name: "Title", duration: 0, generator: true };
// Generators live in the Effects panel: built-in "media" that make clips without a file.
export const GENERATOR_MEDIA = [TITLE_MEDIA,
  { id: "__solid__", kind: "solid", name: "Solid colour", duration: 0, generator: true },
  { id: "__gradient__", kind: "gradient", name: "Gradient", duration: 0, generator: true },
  { id: "__adjust__", kind: "adjust", name: "Adjustment layer", duration: 0, generator: true }];
export const GENERATOR_KINDS = new Set(GENERATOR_MEDIA.map(g => g.kind));
const generatorMedia = () => Object.fromEntries(GENERATOR_MEDIA.map(g => [g.id, { ...g }]));
export function defaultGen(kind) {
  if (kind === "solid") return { color: "#1b2a49" };
  if (kind === "gradient") return { color: "#1b2a49", color2: "#c86b3c", angle: 90 };
  return {};
}

export const state = {
  project: null,
  selection: new Set(),
  selTransition: null,
  selectedMedia: null,
  playhead: 0,
  tool: "select",
  range: null,          // {start, end, trackIds}
  linked: true,
  clipboard: null,
  gradeClipboard: null,
  readOnly: false,
  h3Snap: false,        // snap cuts on WanGP clips to H3's 17-frame grid
};

export const P = () => state.project;

export function newProject(name = "Untitled") {
  return {
    version: 1, name,
    settings: { width: 1280, height: 720, fps: 24, auto: true },
    tracks: [
      { id: uid("v"), kind: "video", name: "", hidden: false, locked: false },
      { id: uid("v"), kind: "video", name: "", hidden: false, locked: false },
      { id: uid("a"), kind: "audio", name: "", mute: false, solo: false, locked: false, volume: 0, pan: 0, fx: defaultFx(), keys: {} },
      { id: uid("a"), kind: "audio", name: "", mute: false, solo: false, locked: false, volume: 0, pan: 0, fx: defaultFx(), keys: {} },
    ],
    clips: [], transitions: [], media: generatorMedia(), master: { volume: 0, fx: defaultFx() }, markers: [],
    magnetic: true, snapping: true, inPoint: null, outPoint: null, exportDefaults: null,
  };
}

// ------------------------------------------------------------------ lookups

export const fps = () => P().settings.fps || 24;
export const frameDur = () => 1 / fps();
export const snapFrame = (t) => Math.round(t * fps()) / fps();
export const mediaOf = (clip) => P().media[clip.mediaId];
export const kindOf = (clip) => (mediaOf(clip) || {}).kind;
export const isStillKind = (kind) => kind === "image" || GENERATOR_KINDS.has(kind);
export const isGenerator = (clip) => GENERATOR_KINDS.has(kindOf(clip));
export const isStill = (clip) => isStillKind(kindOf(clip));
// A compound clip's own record answers to getClip too, so the colour, effects and inspector code that edits "a clip"
// by id edits the compound's outer grade, effects and transform.
export const getClip = (id) => P().clips.find(c => c.id === id) || (P().compounds || []).find(c => c.id === id);
export const getTrack = (id) => P().tracks.find(t => t.id === id);
export const videoTracks = () => P().tracks.filter(t => t.kind === "video");
export const audioTracks = () => P().tracks.filter(t => t.kind === "audio");
export const primaryId = () => (videoTracks()[0] || {}).id;
export const trackKind = (id) => (getTrack(id) || {}).kind;
export const clipsOn = (trackId) => P().clips.filter(c => c.trackId === trackId).sort((a, b) => a.start - b.start);
export function trackLabel(track) {
  const list = track.kind === "video" ? videoTracks() : audioTracks();
  return `${track.kind === "video" ? "V" : "A"}${list.indexOf(track) + 1}`;
}

// ------------------------------------------------------------------ keyframes, speed & time maths

// Keyable clip properties: static value key, default, and which track kind they apply to.
export const KEYABLE = {
  volume: { label: "Volume", fallback: 0, kind: "audio" },
  opacity: { label: "Opacity", fallback: 1, kind: "video" },
  scale: { label: "Scale", fallback: 1, kind: "video" },
  scaleX: { label: "Scale X", fallback: 1, kind: "video" },
  scaleY: { label: "Scale Y", fallback: 1, kind: "video" },
  x: { label: "Position X", fallback: 0, kind: "video" },
  y: { label: "Position Y", fallback: 0, kind: "video" },
  rotation: { label: "Rotation", fallback: 0, kind: "video" },
  cropL: { label: "Crop left", fallback: 0, kind: "video" },
  cropR: { label: "Crop right", fallback: 0, kind: "video" },
  cropT: { label: "Crop top", fallback: 0, kind: "video" },
  cropB: { label: "Crop bottom", fallback: 0, kind: "video" },
  speed: { label: "Speed", fallback: 1, kind: "any" },
};
export const keysOf = (clip, prop) => (clip.keys && clip.keys[prop]) || [];
export const hasKeys = (clip, prop) => keysOf(clip, prop).length > 0;
export const hasSpeedKeys = (clip) => hasKeys(clip, "speed") && !isStill(clip);
export function prop(clip, name, tau) {
  if (name.startsWith("fx:")) return effectParam(clip, name, tau);
  const fallback = clip[name] ?? KEYABLE[name].fallback;
  return keyValue(keysOf(clip, name), tau, fallback);
}

// ---- grade keyframes
const getPath = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const parts = path.split(".");
  let o = obj;
  for (const p of parts.slice(0, -1)) { o[p] = o[p] && typeof o[p] === "object" ? { ...o[p] } : {}; o = o[p]; }
  o[parts[parts.length - 1]] = value;
}
export const hasGradeKeys = (clip) => GRADE_FIELDS.some(f => hasKeys(clip, "grade:" + f));
// The grade in effect at clip time tau (keyframed fields interpolated, the rest static).
export function gradeAt(clip, tau) {
  const base = mergeGrade(clip.grade);
  if (!hasGradeKeys(clip)) return base;
  const g = JSON.parse(JSON.stringify(base));
  for (const f of GRADE_FIELDS) {
    const ks = keysOf(clip, "grade:" + f);
    if (ks.length) setPath(g, f, keyValue(ks, tau));
  }
  return g;
}
// A grade with every field present (older projects lack the zone wheels).
export function mergeGrade(g) {
  const d = defaultGrade();
  g = g || {};
  const out = { ...d, ...g };
  for (const k of ["lift", "gamma", "gain", "master", "shadows", "mids", "highs"]) out[k] = { ...d[k], ...(g[k] || {}) };
  return out;
}
// ---- effects: clip.effects = [{id, type, on, params}], keyframed as lanes "fx:<id>:<param>"
export const effectLane = (fxId, key) => `fx:${fxId}:${key}`;
function parseLane(name) { const [, id, key] = name.split(":"); return { id, key }; }
export function effectParam(clip, name, tau) {
  const { id, key } = parseLane(name);
  const fx = (clip.effects || []).find(f => f.id === id);
  const base = fx ? Number(fx.params?.[key]) || 0 : 0;
  return keyValue(keysOf(clip, name), tau, base);
}
// Resolved parameters of an effect at clip time tau.
export function effectParamsAt(clip, fx, tau) {
  const out = { ...(fx.params || {}) };
  for (const key of Object.keys(out)) { const ks = keysOf(clip, effectLane(fx.id, key)); if (ks.length) out[key] = keyValue(ks, tau); }
  return out;
}
export function addEffect(clipIds, type, params) {
  const added = [];
  for (const id of clipIds) {
    const c = getClip(id);
    if (!c || trackKind(c.trackId) !== "video") continue;
    c.effects = [...(c.effects || []), { id: uid("fx"), type, on: true, params: { ...params } }];
    added.push(c);
  }
  return added;
}
// Audio effects (static/js/audiofx.js) on audio clips: clip.afx, applied in order before the clip's volume and fades.
export function addAudioEffect(clipIds, type, params) {
  const added = [];
  for (const id of clipIds) {
    const c = getClip(id);
    if (!c || trackKind(c.trackId) !== "audio") continue;
    c.afx = [...(c.afx || []), { id: uid("afx"), type, on: true, params: { ...params } }];
    added.push(c);
  }
  return added;
}
export function updateAudioEffect(clipId, fxId, fn) {
  const c = getClip(clipId);
  const fx = c && (c.afx || []).find(f => f.id === fxId);
  if (fx) fn(fx);
}
export function removeAudioEffect(clipId, fxId) {
  const c = getClip(clipId);
  if (c) c.afx = (c.afx || []).filter(f => f.id !== fxId);
}
export function moveAudioEffect(clipId, fxId, delta) {
  const c = getClip(clipId);
  if (!c) return;
  const list = [...(c.afx || [])];
  const i = list.findIndex(f => f.id === fxId), j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  c.afx = list;
}

export function removeEffect(clipId, fxId) {
  const c = getClip(clipId);
  if (!c) return;
  c.effects = (c.effects || []).filter(f => f.id !== fxId);
  for (const name of Object.keys(c.keys || {})) if (name.startsWith(`fx:${fxId}:`)) delete c.keys[name];
}
export function moveEffect(clipId, fxId, delta) {
  const c = getClip(clipId);
  if (!c) return;
  const list = [...(c.effects || [])];
  const i = list.findIndex(f => f.id === fxId), j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  c.effects = list;
}
export function updateEffect(clipId, fxId, fn) {
  const c = getClip(clipId);
  const fx = c && (c.effects || []).find(f => f.id === fxId);
  if (!fx) return;
  const copy = { ...fx, params: { ...fx.params } };
  fn(copy);
  c.effects = c.effects.map(f => f.id === fxId ? copy : f);
}
export function setEffectStatic(clip, name, value) { const { id, key } = parseLane(name); updateEffect(clip.id, id, f => { f.params[key] = value; }); }
export const hasEffects = (clip) => (clip.effects || []).some(f => f.on !== false);

export function gradeFieldValue(grade, field) { const v = getPath(grade, field); return typeof v === "number" ? v : getPath(defaultGrade(), field); }
export { setPath as setGradePath };

export function speeds(clip) {
  if (hasSpeedKeys(clip)) { const k = K.sorted(keysOf(clip, "speed")); return [k[0].v, k[k.length - 1].v]; }
  const s = Math.max(0.01, Number(clip.speed) || 1);
  return [s, s];
}
export const isRamped = (clip) => hasSpeedKeys(clip);

export function clipDur(clip) {
  const length = Math.max(0, clip.out - clip.in);
  if (isStill(clip)) return length;
  if (hasSpeedKeys(clip)) return Math.max(0, clip.dur || 0);
  return length / speeds(clip)[0];
}
export const clipEnd = (clip) => clip.start + clipDur(clip);

// Source seconds consumed from the clip start to clip time tau (the integral of speed).
export function consumed(clip, tau) {
  return hasSpeedKeys(clip) ? keyIntegral(keysOf(clip, "speed"), tau) : speeds(clip)[0] * tau;
}
// Source time shown at clip time tau. Reversed clips play their source range from out back to in.
export function srcTime(clip, tau) {
  if (isStill(clip)) return 0;
  return clip.reverse ? clip.out - consumed(clip, tau) : clip.in + consumed(clip, tau);
}
// Join-match gains [r, g, b] for the frame a clip shows at clip time tau, or null (see compose.join_match).
export function levelAt(clip, tau) {
  const L = clip.level;
  if (!L || L.on === false || L.mediaId !== clip.mediaId || isStill(clip)) return null;
  const src = srcTime(clip, tau);
  for (const part of [L.open, L.close]) {
    if (!part || !part.gains) continue;
    const i = Math.round((src - part.src0) * (part.fps || 24));
    if (i >= 0 && i < part.gains.length) return part.gains[i];
  }
  return null;
}
// Clip time needed to consume `length` seconds of source.
export function tauForLength(clip, length) {
  if (hasSpeedKeys(clip)) return K.solveIntegral(keysOf(clip, "speed"), length);
  return length / speeds(clip)[0];
}
// Unused source before the first shown frame and after the last one (in playback direction).
export function sourceRoom(clip) {
  const total = (mediaOf(clip) || {}).duration || clip.out;
  const atIn = clip.in, atOut = Math.max(0, total - clip.out);
  return clip.reverse ? { before: atOut, after: atIn } : { before: atIn, after: atOut };
}
export function speedAt(clip, tau) {
  return hasSpeedKeys(clip) ? keyValue(keysOf(clip, "speed"), tau) : speeds(clip)[0];
}
// Keep a speed-keyed clip's source range consistent with its curve and length, and inside the media.
export function syncSpeedOut(clip) {
  if (!hasSpeedKeys(clip)) return;
  for (const k of keysOf(clip, "speed")) k.v = Math.max(0, k.v);
  const total = (mediaOf(clip) || {}).duration || Math.max(clip.out, clip.in);
  clip.dur = Math.max(frameDur(), clip.dur || 0);
  if (clip.reverse) {
    // the playback start (out) is fixed; the curve decides how far back towards 0 it goes
    let used = consumed(clip, clip.dur);
    if (used > clip.out + 1e-6) { clip.dur = Math.max(frameDur(), tauForLength(clip, clip.out)); used = clip.out; }
    clip.in = Math.min(clip.out - 1e-4, Math.max(0, clip.out - used));
  } else {
    let used = consumed(clip, clip.dur);
    if (clip.in + used > total + 1e-6) { clip.dur = Math.max(frameDur(), tauForLength(clip, total - clip.in)); used = total - clip.in; }
    clip.out = Math.max(clip.in + 1e-4, clip.in + used);
  }
}

export function fadeFactor(clip, tau, d) {
  let f = 1;
  if (clip.fadeIn > 0 && tau < clip.fadeIn) f *= curve(clip.fadeInCurve || "linear", tau / clip.fadeIn);
  if (clip.fadeOut > 0 && tau > d - clip.fadeOut) f *= curve(clip.fadeOutCurve || "linear", (d - tau) / clip.fadeOut);
  return f;
}
export function audioTransitionGains(type, p) {
  p = clamp(p, 0, 1);
  if (type === "a_linear") return [1 - p, p];
  if (type === "a_dip") return [Math.max(0, 1 - 2 * p), Math.max(0, 2 * p - 1)];
  return [Math.cos(p * Math.PI / 2), Math.sin(p * Math.PI / 2)];
}

export function timelineEnd() {
  let end = 0;
  for (const c of P().clips) end = Math.max(end, clipEnd(c));
  return end;
}

// Where a transition sits on its cut: centred (default), ending at the cut (it uses only the incoming clip's
// footage before its in-point) or starting at it (only the outgoing clip's footage after its out-point).
export const TRANSITION_ALIGN = [["center", "Centred on the cut"], ["end", "Ending at the cut"], ["start", "Starting at the cut"]];
export function alignBefore(tr) { return tr.align === "end" ? 1 : tr.align === "start" ? 0 : 0.5; }

export function transitionInfo(tr) {
  const a = getClip(tr.a), b = getClip(tr.b);
  if (!a || !b) return null;
  const cut = clipEnd(a);
  const before = tr.duration * alignBefore(tr);
  return { a, b, cut, lo: cut - before, hi: cut + tr.duration - before };
}

export function clipWindow(clip) {
  let s = clip.start, e = clipEnd(clip);
  for (const tr of P().transitions) {
    const info = transitionInfo(tr);
    if (!info) continue;
    if (tr.a === clip.id) e = Math.max(e, info.hi);
    if (tr.b === clip.id) s = Math.min(s, info.lo);
  }
  return [s, e];
}

// ------------------------------------------------------------------ history

const history = { undo: [], redo: [] };
let coalesce = { key: null, time: 0 };

export function snapshot() { return JSON.stringify(P()); }

export function commit(label = "edit") {
  history.undo.push({ label, data: snapshot() });
  if (history.undo.length > 300) history.undo.shift();
  history.redo = [];
  coalesce = { key: null, time: 0 };
}

export function edit(label, fn, { coalesceKey = null } = {}) {
  if (state.readOnly) return;
  const now = performance.now();
  if (!(coalesceKey && coalesce.key === coalesceKey && now - coalesce.time < 900)) commit(label);
  if (coalesceKey) coalesce = { key: coalesceKey, time: now };
  const result = fn();
  finalize();
  return result;
}

export function finalize() {
  repairTimes(P());
  syncCompounds();
  validateTransitions();
  for (const id of [...state.selection]) if (!getClip(id)) state.selection.delete(id);
  if (state.selTransition && !P().transitions.find(t => t.id === state.selTransition)) state.selTransition = null;
  bus.emit("change");
}

export function restore(data) { state.project = JSON.parse(data); }

export function undo() {
  if (!history.undo.length || state.readOnly) return;
  const entry = history.undo.pop();
  history.redo.push({ label: entry.label, data: snapshot() });
  restore(entry.data);
  finalize();
  bus.emit("project");
}
export function redo() {
  if (!history.redo.length || state.readOnly) return;
  const entry = history.redo.pop();
  history.undo.push({ label: entry.label, data: snapshot() });
  restore(entry.data);
  finalize();
  bus.emit("project");
}
export const canUndo = () => history.undo.length > 0;
export const canRedo = () => history.redo.length > 0;
export function resetHistory() { history.undo = []; history.redo = []; }

// ------------------------------------------------------------------ selection

export function partners(clip) {
  if (!clip.linkId) return [];
  return P().clips.filter(c => c !== clip && c.linkId === clip.linkId);
}

export function withPartners(ids) {
  const out = new Set(ids);
  if (state.linked) for (const id of ids) { const c = getClip(id); if (c) partners(c).forEach(p => out.add(p.id)); }
  return out;
}

export function select(ids, { additive = false, toggle = false } = {}) {
  const set = withPartners(withCompounds(ids));
  if (!additive && !toggle) state.selection = set;
  else if (toggle && [...set].every(id => state.selection.has(id))) set.forEach(id => state.selection.delete(id));
  else set.forEach(id => state.selection.add(id));
  state.selTransition = null;
  bus.emit("selection");
}
export function clearSelection() { state.selection.clear(); state.selTransition = null; bus.emit("selection"); }
export const selectedClips = () => P().clips.filter(c => state.selection.has(c.id));

// ------------------------------------------------------------------ clip editing primitives

function cloneClip(clip) { return JSON.parse(JSON.stringify(clip)); }

function cropAllKeys(clip, a, b) {
  if (!clip.keys) return;
  for (const name of Object.keys(clip.keys)) {
    if (!clip.keys[name] || !clip.keys[name].length) { delete clip.keys[name]; continue; }
    clip.keys[name] = cropKeys(clip.keys[name], a, b);
  }
}

function trimStartTo(clip, newStart) {
  const tau = newStart - clip.start;
  const d = clipDur(clip);
  if (isStill(clip)) clip.in += tau;
  else if (clip.reverse) clip.out = srcTime(clip, tau);
  else clip.in = srcTime(clip, tau);
  cropAllKeys(clip, tau, d);
  if (hasSpeedKeys(clip)) clip.dur = d - tau;
  clip.start = newStart;
  clip.fadeIn = Math.min(clip.fadeIn || 0, clipDur(clip));
}

function trimEndTo(clip, newEnd) {
  const tau = newEnd - clip.start;
  if (isStill(clip)) clip.out = clip.in + tau;
  else if (clip.reverse) clip.in = srcTime(clip, tau);
  else clip.out = srcTime(clip, tau);
  cropAllKeys(clip, 0, tau);
  if (hasSpeedKeys(clip)) clip.dur = tau;
  clip.fadeOut = Math.min(clip.fadeOut || 0, clipDur(clip));
}

export function splitClip(clip, t) {
  if (t <= clip.start + EPS * 10 || t >= clipEnd(clip) - EPS * 10) return null;
  const right = cloneClip(clip);
  right.id = uid("c");
  trimStartTo(right, t);
  right.fadeIn = 0;
  trimEndTo(clip, t);
  clip.fadeOut = 0;
  P().clips.push(right);
  for (const tr of P().transitions) if (tr.a === clip.id) tr.a = right.id;
  return right;
}

function removeClip(clip) {
  P().clips = P().clips.filter(c => c !== clip);
  P().transitions = P().transitions.filter(t => t.a !== clip.id && t.b !== clip.id);
  for (const c of P().clips) if (c.parentId === clip.id) c.parentId = null;
  state.selection.delete(clip.id);
}

// Make room on a track for [a, b): trim, split or remove other clips (overwrite edit).
export function clearRange(trackId, a, b, exclude = new Set()) {
  for (const c of clipsOn(trackId)) {
    if (exclude.has(c.id)) continue;
    const s = c.start, e = clipEnd(c);
    if (s >= b - EPS || e <= a + EPS) continue;
    if (s >= a - EPS && e <= b + EPS) removeClip(c);
    else if (s < a && e > b) { const right = splitClip(c, b); trimEndTo(c, a); if (right) right.parentId = c.parentId; }
    else if (s < a) trimEndTo(c, a);
    else trimStartTo(c, b);
  }
}

function isPrimaryLinked(clip) {
  const pid = primaryId();
  return !!clip.linkId && P().clips.some(c => c.trackId === pid && c.linkId === clip.linkId && c !== clip);
}

function dependents(clip) {
  const pid = primaryId();
  return P().clips.filter(c => c !== clip && c.trackId !== pid && ((clip.linkId && c.linkId === clip.linkId) || c.parentId === clip.id));
}

export function pack(order) {
  const pid = primaryId();
  order = order || clipsOn(pid);
  let t = 0;
  for (const c of order) {
    const delta = Number.isFinite(c.start) ? t - c.start : 0;
    if (Math.abs(delta) > 1e-9 || !Number.isFinite(c.start)) {
      c.start = t;
      if (delta) for (const d of dependents(c)) d.start = Math.max(0, d.start + delta);
    }
    t += clipDur(c);
  }
}

export function assignParent(clip) {
  const pid = primaryId();
  if (!P().magnetic || clip.trackId === pid || isPrimaryLinked(clip)) { clip.parentId = null; return; }
  const host = clipsOn(pid).find(p => p.start <= clip.start + EPS && clipEnd(p) > clip.start + EPS);
  clip.parentId = host ? host.id : null;
}

// After clips were moved/added (already positioned), resolve overlaps the way the current mode dictates.
export function applyPlacement(movedIds) {
  const moved = new Set(movedIds);
  const pid = primaryId();
  if (P().magnetic) {
    const all = clipsOn(pid);
    const stationary = all.filter(c => !moved.has(c.id));
    const movers = all.filter(c => moved.has(c.id));
    const keyed = stationary.map((c, i) => ({ c, key: i }));
    movers.forEach((m, j) => {
      const idx = stationary.filter(s => s.start + clipDur(s) / 2 < m.start + EPS).length;
      keyed.push({ c: m, key: idx - 0.5 + j * 1e-4 });
    });
    keyed.sort((x, y) => x.key - y.key);
    pack(keyed.map(k => k.c));
    for (const id of moved) {
      const c = getClip(id);
      if (!c || c.trackId === pid) continue;
      if (!isPrimaryLinked(c)) clearRange(c.trackId, c.start, clipEnd(c), moved);
      assignParent(c);
    }
  } else {
    for (const id of moved) {
      const c = getClip(id);
      if (c) { clearRange(c.trackId, c.start, clipEnd(c), moved); c.parentId = null; }
    }
  }
}

// ------------------------------------------------------------------ high level operations

export function ensureAudioTrack(index) {
  while (audioTracks().length <= index) addTrack("audio", false);
  return audioTracks()[index].id;
}

export function addTrack(kind, emit = true) {
  const track = kind === "video" ? { id: uid("v"), kind, name: "", hidden: false, locked: false }
                                 : { id: uid("a"), kind, name: "", mute: false, solo: false, locked: false, volume: 0, pan: 0, fx: defaultFx(), keys: {} };
  const tracks = P().tracks;
  if (kind === "video") {
    const lastVideo = tracks.map(t => t.kind).lastIndexOf("video");
    tracks.splice(lastVideo + 1, 0, track);
  } else tracks.push(track);
  if (emit) bus.emit("tracks");
  return track;
}

export function removeTrack(trackId) {
  const track = getTrack(trackId);
  if (!track) return;
  const same = track.kind === "video" ? videoTracks() : audioTracks();
  if (same.length <= 1) return;
  for (const c of clipsOn(trackId)) removeClip(c);
  P().tracks = P().tracks.filter(t => t !== track);
}

// The part of a media item that goes onto the timeline: its in/out marks from the media bin's source viewer, or all of it
export function markedRange(item) {
  const d = Math.max(0, item?.duration || 0);
  const a = Math.min(d, Math.max(0, Number(item?.markIn) || 0));
  const b = item?.markOut != null ? Math.min(d, Math.max(0, Number(item.markOut))) : d;
  return b - a >= frameDur() / 2 ? { a, b, marked: item.markIn != null || item.markOut != null } : { a: 0, b: d, marked: false };
}

export function newClipsForMedia(item, videoTrackId, audioTrackId, start) {
  const clips = [];
  const base = { mediaId: item.id, start, name: item.name, speed: 1, interp: "default", fadeIn: 0, fadeOut: 0, fadeInCurve: "linear", fadeOutCurve: "linear",
                 parentId: null, keys: {}, reverse: false };
  const range = isStillKind(item.kind) ? { a: 0, b: DEFAULT_STILL } : markedRange(item);
  const inP = range.a, length = Math.max(range.a + frameDur(), range.b);
  const linkId = item.kind === "video" && item.has_audio ? uid("l") : null;
  if (item.kind === "video" || isStillKind(item.kind)) {
    const clip = { ...base, id: uid("c"), trackId: videoTrackId, in: inP, out: length, linkId,
                   opacity: 1, scale: 1, x: 0, y: 0, rotation: 0, cropL: 0, cropR: 0, cropT: 0, cropB: 0, grade: defaultGrade() };
    clip.effects = [];
    if (item.kind === "title") { clip.title = defaultTitle(); clip.name = "Title"; }
    else if (GENERATOR_KINDS.has(item.kind)) { clip.gen = defaultGen(item.kind); clip.name = item.name; }
    clips.push(clip);
  }
  if (item.kind === "audio" || (item.kind === "video" && item.has_audio)) {
    clips.push({ ...base, id: uid("c"), trackId: audioTrackId, in: inP, out: length, linkId, volume: 0 });
  }
  return clips;
}

export function registerMedia(item) {
  P().media[item.id] = { ...(P().media[item.id] || {}), ...item };
  if (item.generator) return;
  const s = P().settings;
  if (s.auto && item.kind === "video" && item.width && item.height && !P().clips.length) {
    s.width = Math.round(item.width / 2) * 2;
    s.height = Math.round(item.height / 2) * 2;
    if (item.fps) s.fps = Math.round(item.fps * 1000) / 1000;
    s.auto = false;
    bus.emit("settings");
  }
}

// Place media at a time on a track. trackId may be a video or audio track; the counterpart track is chosen to match.
export function placeMedia(item, trackId, time) {
  if (!Number.isFinite(time)) time = timelineEnd();
  const kind = trackKind(trackId);
  let vTrack, aTrack;
  if (item.kind === "audio") {
    aTrack = kind === "audio" ? trackId : audioTracks()[0].id;
  } else if (GENERATOR_KINDS.has(item.kind)) {
    vTrack = kind === "video" ? trackId : videoTracks()[videoTracks().length - 1].id;
  } else {
    vTrack = kind === "video" ? trackId : primaryId();
    const vIndex = videoTracks().findIndex(t => t.id === vTrack);
    aTrack = kind === "audio" ? trackId : ensureAudioTrack(Math.max(0, vIndex));
  }
  const clips = newClipsForMedia(item, vTrack, aTrack, Math.max(0, snapFrame(time)));
  P().clips.push(...clips);
  applyPlacement(clips.map(c => c.id));
  return clips;
}

export function splitAt(t, { ids = null } = {}) {
  let targets = ids ? P().clips.filter(c => ids.has(c.id)) : P().clips.slice();
  targets = targets.filter(c => c.start < t - EPS && clipEnd(c) > t + EPS && !getTrack(c.trackId).locked);
  if (state.h3Snap) {   // cut WanGP clips on H3's 17-frame grid
    const wangp = targets.find(c => trackKind(c.trackId) === "video" && mediaOf(c)?.has_metadata);
    if (wangp) {
      t = gridSnapTime(wangp, t);
      targets = targets.filter(c => c.start < t - EPS && clipEnd(c) > t + EPS);
    }
  }
  const all = new Set(targets.map(c => c.id));
  if (state.linked) for (const c of targets) for (const p of partners(c)) if (p.start < t - EPS && clipEnd(p) > t + EPS) all.add(p.id);
  const newLinks = {};
  const rights = [];
  for (const id of all) {
    const c = getClip(id);
    const right = splitClip(c, t);
    if (!right) continue;
    if (c.linkId) right.linkId = newLinks[c.linkId] ||= uid("l");
    rights.push(right);
  }
  return rights;
}

export function deleteClips(ids, ripple = false) {
  const set = withPartners(ids);
  const removed = P().clips.filter(c => set.has(c.id) && !getTrack(c.trackId).locked);
  const intervals = {};
  for (const c of removed) (intervals[c.trackId] ||= []).push([c.start, clipEnd(c)]);
  for (const c of removed) removeClip(c);
  if (P().magnetic) { pack(); return; }
  if (!ripple) return;
  for (const [trackId, list] of Object.entries(intervals)) {
    for (const c of clipsOn(trackId)) {
      let shift = 0;
      for (const [s, e] of list) if (e <= c.start + EPS) shift += e - s;
      c.start = Math.max(0, c.start - shift);
    }
  }
}

export function rangeDelete(range, ripple) {
  const a = range.start, b = range.end;
  if (b - a < EPS) return;
  const tracks = ripple ? P().tracks.map(t => t.id) : range.trackIds;
  for (const tid of tracks) if (!getTrack(tid).locked) clearRange(tid, a, b);
  if (ripple) {
    for (const c of P().clips) if (c.start >= b - EPS) c.start = Math.max(0, c.start - (b - a));
  }
  if (P().magnetic) pack();
}

// Ripple everything after `time` on the given tracks by delta (used by speed changes in free mode).
function rippleAfter(trackIds, time, delta, exclude) {
  for (const c of P().clips) {
    if (exclude.has(c.id) || !trackIds.has(c.trackId)) continue;
    if (c.start >= time - 1e-4) c.start = Math.max(0, c.start + delta);
  }
}

// Changes that alter a clip's length: ripple later clips in free mode, repack in magnetic mode.
function afterLengthChange(changed) {
  const pid = primaryId();
  if (P().magnetic) { pack(); return; }
  const done = new Set();   // a clip and its linked partners move what follows them once (both can be in changed)
  for (const { clip, oldEnd } of changed.sort((x, y) => y.oldEnd - x.oldEnd)) {
    const delta = clipEnd(clip) - oldEnd;
    if (done.has(clip.id) || Math.abs(delta) < 1e-9 || clip.trackId === pid && P().magnetic) continue;
    const groupIds = new Set([clip.id, ...partners(clip).map(p => p.id)]);
    for (const id of groupIds) done.add(id);
    rippleAfter(new Set([clip.trackId, ...partners(clip).map(p => p.trackId)]), oldEnd, delta, groupIds);
  }
}

// Point a clip (and its linked clips showing the same file from the same place) at another file and range: a live
// generation's clip growing window by window, then becoming the finished file.
export function replaceMedia(clipId, mediaId, inT, outT) {
  const clip = getClip(clipId);
  if (!clip) return;
  const group = [clip, ...partners(clip).filter(p => p.mediaId === clip.mediaId && Math.abs(p.start - clip.start) < 1e-3)];
  const oldEnd = clipEnd(clip);
  for (const c of group) { c.mediaId = mediaId; c.in = inT; c.out = outT; }
  afterLengthChange([{ clip, oldEnd }]);
}

// Constant speed (removes any speed keyframes).
export function setSpeed(ids, speed) {
  const set = withPartners(ids);
  const clips = P().clips.filter(c => set.has(c.id) && !isStill(c));
  const changed = [];
  for (const c of clips) {
    const oldEnd = clipEnd(c);
    if (c.keys) delete c.keys.speed;
    delete c.dur;
    c.speed = Math.max(0.01, speed);
    if (c.fadeIn) c.fadeIn = Math.min(c.fadeIn, clipDur(c));
    if (c.fadeOut) c.fadeOut = Math.min(c.fadeOut, clipDur(c));
    changed.push({ clip: c, oldEnd });
  }
  afterLengthChange(changed);
}

// Copy a clip's timing (speed curve, length, source range) to linked partners that are aligned with it.
function syncTimingToPartners(clip, before) {
  for (const p of partners(clip)) {
    if (Math.abs(p.start - before.start) > 1e-4 || Math.abs(p.in - before.in) > 1e-4) continue;
    p.in = clip.in; p.out = clip.out; p.speed = clip.speed; p.reverse = !!clip.reverse;
    if (hasSpeedKeys(clip)) { p.keys = { ...(p.keys || {}), speed: JSON.parse(JSON.stringify(clip.keys.speed)) }; p.dur = clip.dur; }
    else { if (p.keys) delete p.keys.speed; delete p.dur; }
  }
}

// Replace a clip's speed curve (keys in multiplier units, t from the clip start). Keeps the clip length.
export function setSpeedKeys(clipId, keys, { keepLength = true } = {}) {
  const clip = getClip(clipId);
  if (!clip || isStill(clip)) return;
  const before = { start: clip.start, in: clip.in };
  const oldEnd = clipEnd(clip);
  const dur = clipDur(clip);
  clip.keys = clip.keys || {};
  if (!keys || !keys.length) {
    const s = clip.keys.speed?.length ? Math.max(0.01, keyValue(clip.keys.speed, 0)) : clip.speed;
    delete clip.keys.speed;
    delete clip.dur;
    clip.speed = Math.max(0.01, s);
    if (clip.reverse) clip.in = Math.max(0, clip.out - clip.speed * dur);
    else clip.out = Math.min((mediaOf(clip) || {}).duration || Infinity, clip.in + clip.speed * dur);
  } else {
    clip.keys.speed = keys.map(k => ({ ...k, v: Math.max(0, k.v) }));
    if (keepLength || !clip.dur) clip.dur = dur;
    syncSpeedOut(clip);
  }
  syncTimingToPartners(clip, before);
  afterLengthChange([{ clip, oldEnd }]);
}

// Allowed new time for trimming a clip edge, honouring source length and neighbours.
export function trimLimits(clip, edge, groupIds) {
  const still = isStill(clip);
  const room = sourceRoom(clip);
  const s0 = speedAt(clip, 0);
  const free = !(P().magnetic && (clip.trackId === primaryId() || isPrimaryLinked(clip)));
  const neighbours = clipsOn(clip.trackId).filter(c => !groupIds.has(c.id));
  const minDur = frameDur();
  if (edge === "start") {
    let lo = still || s0 <= 1e-6 ? -Infinity : clip.start - room.before / s0;
    if (free) for (const n of neighbours) if (clipEnd(n) <= clip.start + EPS) lo = Math.max(lo, clipEnd(n));
    if (free) lo = Math.max(lo, 0);
    return [lo, clipEnd(clip) - minDur];
  }
  let hi = still ? Infinity : clip.start + tauForLength(clip, (clip.out - clip.in) + room.after);
  if (free) for (const n of neighbours) if (n.start >= clipEnd(clip) - EPS) hi = Math.min(hi, n.start);
  return [clip.start + minDur, hi];
}

// ---- timelines ----
// A project can hold several timelines (alternate cuts) sharing its media and settings. The open one lives at the top
// level of the project, as it always has, so everything else works on it unchanged; the others are kept in
// project.timelines[].data until they're opened.
const TIMELINE_KEYS = ["tracks", "clips", "transitions", "markers", "compounds", "master", "magnetic", "snapping", "inPoint", "outPoint", "captionStyle", "showrunner"];
function ensureTimelines() {
  const p = P();
  if (!Array.isArray(p.timelines) || !p.timelines.length) { const id = uid("t"); p.timelines = [{ id, name: "Timeline 1" }]; p.activeTimeline = id; }
  if (!p.timelines.find(t => t.id === p.activeTimeline)) p.activeTimeline = p.timelines[0].id;
  return p.timelines;
}
export function timelineList() {
  const list = ensureTimelines();
  return list.map(t => ({ id: t.id, name: t.name, active: t.id === P().activeTimeline }));
}
function stashActive() {
  const p = P();
  const cur = ensureTimelines().find(t => t.id === p.activeTimeline);
  cur.data = {};
  for (const k of TIMELINE_KEYS) if (k in p) cur.data[k] = p[k];
  return cur;
}
function openData(tl) {
  const p = P();
  for (const k of TIMELINE_KEYS) delete p[k];
  Object.assign(p, tl.data || {});
  delete tl.data;
  p.activeTimeline = tl.id;
  p.tracks ||= newProject().tracks; p.clips ||= []; p.transitions ||= []; p.markers ||= [];
  p.master ||= { volume: 0, fx: defaultFx() };
  if (p.magnetic === undefined) p.magnetic = true;
  if (p.snapping === undefined) p.snapping = true;
  if (p.inPoint === undefined) p.inPoint = null;
  if (p.outPoint === undefined) p.outPoint = null;
  state.selection.clear(); state.selTransition = null; state.range = null;
}
export function switchTimeline(id) {
  const target = ensureTimelines().find(t => t.id === id);
  if (!target || id === P().activeTimeline) return false;
  stashActive();
  openData(target);
  return true;
}
// A new empty timeline (with the current one's track layout but no clips), or a copy of the current one.
export function newTimeline(name, { duplicate = false } = {}) {
  const list = ensureTimelines();
  const cur = stashActive();
  const data = duplicate ? JSON.parse(JSON.stringify(cur.data)) : {
    tracks: cur.data.tracks.map(t => ({ ...JSON.parse(JSON.stringify(t)), id: uid(t.kind === "video" ? "v" : "a"), ...(t.kind === "audio" ? { keys: {} } : {}) })).filter(t => !t.captions),
    clips: [], transitions: [], markers: [], compounds: [], master: JSON.parse(JSON.stringify(cur.data.master || { volume: 0, fx: defaultFx() })),
    magnetic: cur.data.magnetic ?? true, snapping: cur.data.snapping ?? true, inPoint: null, outPoint: null };
  if (duplicate) {
    // fresh ids, so the copy's clips are its own (links, transitions and compounds re-pointed)
    const map = new Map();
    const fresh = (id, pre) => { if (!map.has(id)) map.set(id, uid(pre)); return map.get(id); };
    for (const t of data.tracks) t.id = fresh(t.id, t.kind === "video" ? "v" : "a");
    for (const x of data.compounds || []) x.id = fresh(x.id, "x");
    for (const c of data.clips) {
      c.id = fresh(c.id, "c"); c.trackId = map.get(c.trackId) || c.trackId;
      if (c.linkId) c.linkId = fresh(c.linkId, "l");
      if (c.compound) c.compound = map.get(c.compound) || c.compound;
      if (c.parentId) c.parentId = fresh(c.parentId, "c");
    }
    for (const tr of data.transitions) { tr.id = uid("tr"); tr.a = map.get(tr.a) || tr.a; tr.b = map.get(tr.b) || tr.b; if (tr.trackId) tr.trackId = map.get(tr.trackId) || tr.trackId; }
    for (const m of data.markers || []) m.id = uid("m");
  }
  const tl = { id: uid("t"), name: name || `Timeline ${list.length + 1}`, data };
  list.push(tl);
  openData(tl);
  return tl;
}
export function renameTimeline(id, name) {
  const t = ensureTimelines().find(x => x.id === id);
  if (t && name) t.name = name;
}
export function deleteTimeline(id) {
  const list = ensureTimelines();
  if (list.length < 2) return false;
  if (id === P().activeTimeline) switchTimeline(list.find(t => t.id !== id).id);
  P().timelines = list.filter(t => t.id !== id);
  return true;
}
// Media used by any timeline (the open one or the stored ones), for anything that cleans up unused media.
export function allTimelineClips() {
  return [...P().clips, ...(P().timelines || []).flatMap(t => t.data?.clips || [])];
}
// Media a timeline needs besides its clips': the start / end images of its blocks (and their own references and audio),
// and the project's cast members' pictures and voices.
export function blockImageIds(clips = allTimelineClips()) {
  return [...clips.filter(c => c.block).flatMap(c => [c.block.startImage?.mediaId, c.block.endImage?.mediaId,
            ...(c.block.refs || []).map(r => r.mediaId), ...(c.block.audio || []).map(r => r.mediaId)]),
          ...castMediaIds()].filter(Boolean);
}

// ---- cast: the project's characters (name, description, pictures, voice, RefMods), picked per shot ----
const CAST_COLORS = ["#8e5ba8", "#3f8aa8", "#a87a3f", "#5f9a4f", "#b0566e", "#5a6fc4", "#9a8a3c", "#4f9a8a"];
export const castList = () => (P()?.cast || []);
export const getMember = (id) => castList().find(m => m.id === id) || null;
export function castMediaIds() {
  return castList().flatMap(m => [...(m.pictures || []), ...(m.voice || [])].map(r => r.mediaId));
}
export function addMember(fields = {}) {
  P().cast ||= [];
  const m = { id: uid("cm"), name: "", desc: "", pictures: [], voice: [], refmods: null, refmodOptions: null,
              source: { kind: "project" }, color: CAST_COLORS[P().cast.length % CAST_COLORS.length], ...fields };
  P().cast.push(m);
  return m;
}
export function updateMember(id, patch) {
  const m = getMember(id);
  if (!m) return null;
  const changed = Object.keys(patch).some(k => JSON.stringify(m[k] ?? null) !== JSON.stringify(patch[k] ?? null));
  Object.assign(m, patch);
  if (changed && m.source && m.source.kind !== "project" && !patch.source) m.edited = true;    // changed here: a refresh reports, doesn't overwrite
  return m;
}
export function removeMember(id) {
  P().cast = castList().filter(m => m.id !== id);
  // shots that had them no longer do (every timeline)
  for (const c of allTimelineClips()) {
    if (c.block?.cast) c.block.cast = c.block.cast.filter(x => x !== id);
    if (c.cast) c.cast = c.cast.filter(x => x !== id);
  }
}
export const memberName = (m) => (m?.name || "").trim() || "Unnamed";

// ---- blocks: shots waiting to be generated ----
// A block is a title clip with a `block` field ({prompt, cont}): it holds a place and a length on a video track, shows
// as a slate in the viewer, never exports, and is replaced by the generation made from it.
function slate(prompt, n) {
  const words = String(prompt || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const first = words.slice(0, 140) + (words.length > 140 ? "…" : "");
  return { ...defaultTitle(), text: `TO GENERATE${n ? ` · ${n}` : ""}\n${first || "(no prompt yet)"}`, size: Math.max(18, Math.round((P().settings.height || 720) * 0.035)),
           bold: false, color: "#d8dbe2", align: "left", shadow: { ...defaultTitle().shadow, on: false },
           box: { on: true, color: "#20242c", opacity: 0.85, padding: 18 } };
}
export function blocks() {
  return P().clips.filter(c => c.block && trackKind(c.trackId) === "video").sort((a, b) => a.start - b.start || videoTracks().findIndex(t => t.id === a.trackId) - videoTracks().findIndex(t => t.id === b.trackId));
}
export function addBlock(trackId, start, { prompt = "", seconds = 5, cont = true, startImage = null, endImage = null, refs = null, audio = null, audioMode = null, refmods = null, refmodOptions = null, name = null, cast = null } = {}) {
  const [clip] = newClipsForMedia(P().media[TITLE_MEDIA.id] || TITLE_MEDIA, trackId, null, snapFrame(Math.max(0, start)));
  clip.out = Math.max(frameDur(), snapFrame(seconds));
  clip.block = { prompt, cont, startImage, endImage };
  // sent with it (Refmods Studio's Prompt Builder): its own reference pictures, voice samples and RefMods
  if (refs?.length) clip.block.refs = refs;
  if (audio?.length) clip.block.audio = audio;
  if (audio?.length && audioMode) clip.block.audioMode = audioMode;
  if (refmods) clip.block.refmods = refmods;
  if (refmods && refmodOptions) clip.block.refmodOptions = refmodOptions;
  if (cast?.length) clip.block.cast = cast.slice();
  clip.name = name ? `To generate · ${name}` : "To generate";
  clip.label = clip.label || "purple";
  clip.title = slate(prompt);
  P().clips.push(clip);
  return clip;
}
export function updateBlock(id, { prompt, seconds, cont, startImage, endImage, refs, audio, audioMode, refmods, refmodOptions, cast, castLocked }) {
  const c = getClip(id);
  if (!c?.block) return;
  // its own references, audio and RefMods: null / empty leaves the generation's settings to decide
  const keep = (key, v) => { if (v === undefined) return; if (v === null || (Array.isArray(v) && !v.length && key !== "refmods")) delete c.block[key]; else c.block[key] = v; };
  keep("refs", refs); keep("audio", audio); keep("audioMode", audio?.length ? audioMode : null);
  keep("refmods", refmods); keep("refmodOptions", refmods ? refmodOptions : null);
  keep("cast", cast);
  if (castLocked === true) c.block.castLocked = true; else if (castLocked === false) delete c.block.castLocked;
  if (prompt !== undefined) c.block.prompt = prompt;
  if (cont !== undefined) c.block.cont = cont;
  if (startImage !== undefined) c.block.startImage = startImage;
  if (endImage !== undefined) c.block.endImage = endImage;
  if (seconds !== undefined) c.out = c.in + Math.max(frameDur(), snapFrame(seconds));
  c.title = slate(c.block.prompt);
}
// The clip a block would continue from: the real clip ending where the block starts, on its track.
export function blockLead(block) {
  // (a generation a few frames short of its block still counts)
  return clipsOn(block.trackId).filter(c => !c.block && clipEnd(c) <= block.start + 1e-3 && clipEnd(c) > block.start - 0.25).pop() || null;
}

// Insert a gap: everything at or after t (on unlocked tracks) moves later by `seconds`; a clip running through t is
// split there first, so its second part moves with the rest.
export function insertGap(t, seconds) {
  t = snapFrame(t); seconds = Math.max(frameDur(), snapFrame(seconds));
  const open = (c) => !getTrack(c.trackId).locked;
  const spanning = P().clips.filter(c => open(c) && c.start < t - EPS && clipEnd(c) > t + EPS).map(c => c.id);
  if (spanning.length) splitAt(t, { ids: new Set(spanning) });
  for (const c of P().clips) if (open(c) && c.start >= t - EPS) c.start += seconds;
  for (const m of P().markers || []) if (m.t >= t - EPS) m.t += seconds;
  if (P().inPoint != null && P().inPoint >= t - EPS) P().inPoint += seconds;
  if (P().outPoint != null && P().outPoint >= t - EPS) P().outPoint += seconds;
}

// ---- clip state ----
// Clip colour labels (the timeline tints a labelled clip's header with its colour).
export const CLIP_COLOURS = [["red", "#e5484d"], ["orange", "#f76b15"], ["yellow", "#e2b100"], ["green", "#30a46c"],
  ["teal", "#12a594"], ["blue", "#3e63dd"], ["purple", "#8e4ec6"], ["pink", "#d6409f"]];
export const clipColour = (clip) => (CLIP_COLOURS.find(([n]) => n === clip?.label) || [])[1] || null;
export function setClipLabel(ids, label) {
  const set = withPartners([...ids]);
  for (const c of P().clips) if (set.has(c.id)) { if (label) c.label = label; else delete c.label; }
}
// Turn clips off (they stay on the timeline but don't play or export) or back on; linked partners follow.
export function setClipsEnabled(ids, on) {
  const set = withPartners([...ids]);
  for (const c of P().clips) if (set.has(c.id)) { if (on) delete c.disabled; else c.disabled = true; }
}
// Swap the footage of a clip (and its linked sound) for another media item, keeping its place, length, grade,
// effects and keyframes. The new footage starts at the same point as the old where it can, and the clip gets shorter
// if the new footage is. A video swapped for one without sound loses its linked sound clip.
export function replaceClipMedia(clipId, mediaId, { keepProvenance = false } = {}) {
  const clip = getClip(clipId);
  const item = P().media[mediaId];
  if (!clip || !item) return false;
  const group = [clip, ...partners(clip).filter(p => p.mediaId === clip.mediaId && Math.abs(p.start - clip.start) < 1e-3)];
  const still = isStillKind(item.kind);
  const len = clipDur(clip);
  for (const c of group) {
    const isAudio = trackKind(c.trackId) === "audio";
    if (isAudio && !(item.has_audio || item.kind === "audio")) { removeClip(c); continue; }
    c.mediaId = mediaId;
    c.name = item.name;
    if (c.keys) delete c.keys.speed;
    delete c.dur;
    if (still) { c.speed = 1; c.reverse = false; c.in = 0; c.out = len; continue; }
    const s = Math.max(0.01, c.speed || 1);
    const total = item.duration || len * s;
    const want = len * s;
    const inT = clamp(c.in, 0, Math.max(0, total - want));
    c.in = inT;
    c.out = Math.min(total, inT + want);
    // provenance of the old footage no longer applies (a processed copy of the same footage keeps it)
    if (!keepProvenance) for (const k of ["gen", "takes", "takeIndex", "seam", "windows"]) delete c[k];
  }
  if (getClip(clip.id) && !partners(clip).length) delete clip.linkId;
  return true;
}

// ---- trim tool edits ----
// A clip with the linked clips that share the given edge (or, for "both", start and end).
function edgeGroup(clip, edge, linked = true) {
  const at = (c) => edge === "start" ? c.start : clipEnd(c);
  const group = [clip];
  if (linked && state.linked) for (const p of partners(clip)) {
    if (edge === "both" ? Math.abs(p.start - clip.start) < 1e-3 && Math.abs(clipEnd(p) - clipEnd(clip)) < 1e-3 : Math.abs(at(p) - at(clip)) < 1e-3) group.push(p);
  }
  return group.filter(c => !getTrack(c.trackId).locked);
}
// The clip butting up against a clip's edge on its track (null when there's a gap).
export function neighbourAt(clip, edge) {
  return clipsOn(clip.trackId).find(c => c.id !== clip.id && (edge === "end" ? Math.abs(c.start - clipEnd(clip)) < 1e-3 : Math.abs(clipEnd(c) - clip.start) < 1e-3)) || null;
}

// Roll: move the cut between two touching clips, the first getting longer as the second gets shorter. Nothing else
// moves. Limited by the footage either clip has to spare.
export function rollEdit(leftId, rightId, time, { linked = true } = {}) {
  const L = getClip(leftId), R = getClip(rightId);
  if (!L || !R) return;
  const gl = edgeGroup(L, "end", linked), gr = edgeGroup(R, "start", linked);
  const ids = new Set([...gl, ...gr].map(c => c.id));
  let lo = -Infinity, hi = Infinity;
  for (const c of gl) { const [a, b] = trimLimits(c, "end", ids); lo = Math.max(lo, a); hi = Math.min(hi, b); }
  for (const c of gr) { const [a, b] = trimLimits(c, "start", ids); lo = Math.max(lo, a); hi = Math.min(hi, b); }
  const t = clamp(snapFrame(time), lo, hi);
  for (const c of gl) trimEndTo(c, t);
  for (const c of gr) trimStartTo(c, t);
}

// Slip: show a different part of the clip's footage in the same place and length (in and out move together).
export function slipClip(clipId, dSource) {
  const clip = getClip(clipId);
  if (!clip || isStill(clip)) return 0;
  const group = edgeGroup(clip, "both").filter(c => c.mediaId === clip.mediaId);
  let d = dSource;
  for (const c of group) {
    const total = (mediaOf(c) || {}).duration || c.out;
    d = clamp(d, -c.in, Math.max(0, total - c.out));
  }
  for (const c of group) { c.in += d; c.out += d; if (hasSpeedKeys(c)) syncSpeedOut(c); }
  return d;
}

// Slide: move a clip between its neighbours, the one before it getting longer or shorter to meet it and the one after
// it the other way, so nothing else moves. Without a neighbour on a side the clip moves into the gap there.
export function slideClip(clipId, dt) {
  const clip = getClip(clipId);
  if (!clip) return 0;
  const group = edgeGroup(clip, "both");
  const parts = group.map(c => ({ c, L: neighbourAt(c, "start"), R: neighbourAt(c, "end") }));
  const ids = new Set(parts.flatMap(p => [p.c, p.L, p.R].filter(Boolean).map(x => x.id)));
  let lo = -Infinity, hi = Infinity;
  for (const { c, L, R } of parts) {
    if (L) { const [a, b] = trimLimits(L, "end", ids); lo = Math.max(lo, a - c.start); hi = Math.min(hi, b - c.start); }
    else { const prev = clipsOn(c.trackId).filter(x => !ids.has(x.id) && clipEnd(x) <= c.start + EPS); lo = Math.max(lo, Math.max(0, ...prev.map(clipEnd)) - c.start); }
    if (R) { const [a, b] = trimLimits(R, "start", ids); lo = Math.max(lo, a - clipEnd(c)); hi = Math.min(hi, b - clipEnd(c)); }
    else { const next = clipsOn(c.trackId).filter(x => !ids.has(x.id) && x.start >= clipEnd(c) - EPS); if (next.length) hi = Math.min(hi, Math.min(...next.map(x => x.start)) - clipEnd(c)); }
  }
  const d = clamp(snapFrame(dt), lo, hi);
  if (!Number.isFinite(d) || Math.abs(d) < 1e-9) return 0;
  const groupIds = new Set(group.map(c => c.id));
  for (const { c, L, R } of parts) {
    const ns = c.start + d, ne = clipEnd(c) + d;
    if (L) trimEndTo(L, ns);
    if (R) trimStartTo(R, ne);
    c.start = ns;
  }
  // clips connected to it (magnetic mode) move with its footage
  for (const k of P().clips) if (k.parentId && groupIds.has(k.parentId) && !groupIds.has(k.id)) k.start = Math.max(0, k.start + d);
  return d;
}

// Ripple trim: trim an edge and move everything after it on every track by the same amount, so no gap opens or closes
// over. Trimming the start keeps the clip where it starts and pulls the rest up (or pushes it on).
export function rippleTrim(clipId, edge, time, { linked = true } = {}) {
  const clip = getClip(clipId);
  if (!clip) return;
  const group = edgeGroup(clip, edge, linked);
  const all = new Set(P().clips.map(c => c.id));      // ignore neighbours: they move out of the way
  let lo = -Infinity, hi = Infinity;
  for (const c of group) { const [a, b] = trimLimits(c, edge, all); lo = Math.max(lo, a); hi = Math.min(hi, b); }
  let t = clamp(snapFrame(time), lo, hi);
  const oldStart = clip.start, oldEnd = clipEnd(clip);
  let delta = edge === "end" ? t - oldEnd : oldStart - t;     // how much longer the clip gets
  if (Math.abs(delta) < 1e-9) return;
  const groupIds = new Set(group.map(c => c.id));
  const movers = P().clips.filter(c => !groupIds.has(c.id) && !getTrack(c.trackId).locked && c.start >= oldEnd - 1e-4);
  if (delta < 0) {
    // pulling up: no further than the room on every track, so a clip spanning the edit on another track isn't run
    // into (everything moves by the same amount, so the tracks stay in sync)
    const byTrack = new Map();
    for (const c of movers) byTrack.set(c.trackId, Math.min(byTrack.get(c.trackId) ?? Infinity, c.start));
    for (const [trackId, first] of byTrack) {
      const before = P().clips.filter(c => c.trackId === trackId && !groupIds.has(c.id) && c.start < oldEnd - 1e-4);
      const stop = Math.max(0, ...before.map(clipEnd));
      delta = Math.max(delta, Math.min(0, stop - first));
    }
    delta = Math.max(delta, -(oldEnd - oldStart) + frameDur());
    if (delta > -1e-9) return;
    t = edge === "end" ? oldEnd + delta : oldStart - delta;
  }
  for (const c of group) {
    if (edge === "end") trimEndTo(c, t);
    else { trimStartTo(c, t); c.start = oldStart; }
  }
  // trimming the head moves the clip's footage: clips connected to it (magnetic mode) within it move with it
  if (edge === "start") for (const k of P().clips) if (k.parentId && groupIds.has(k.parentId) && !groupIds.has(k.id) && k.start < oldEnd - 1e-4) k.start = Math.max(oldStart, k.start + delta);
  for (const c of movers) c.start = Math.max(0, c.start + delta);
  for (const m of P().markers || []) if (m.t >= oldEnd - 1e-4) m.t = Math.max(0, m.t + delta);
  if (P().magnetic) pack();
}

// Q / W: ripple-trim the clips under the playhead so they start (Q) or end (W) there. Selected clips if any span the
// playhead, otherwise every clip under it on unlocked tracks.
export function trimToPlayhead(which) {
  const t = state.playhead;
  const under = P().clips.filter(c => c.start < t - EPS && clipEnd(c) > t + EPS && !getTrack(c.trackId).locked);
  const sel = under.filter(c => state.selection.has(c.id));
  const list = sel.length ? sel : under;
  if (!list.length) return 0;
  // one per linked group (the partners follow)
  const done = new Set();
  const heads = [];
  for (const c of list) { if (done.has(c.id)) continue; done.add(c.id); for (const p of partners(c)) done.add(p.id); heads.push(c); }
  // W first from the latest so earlier ripples don't move later targets; Q similar
  heads.sort((a, b) => clipEnd(b) - clipEnd(a));
  for (const c of heads) {
    const fresh = getClip(c.id);
    if (!fresh) continue;
    if (which === "start") rippleTrim(fresh.id, "start", t);
    else rippleTrim(fresh.id, "end", t);
  }
  return heads.length;
}

// Nudge the selected clips by a number of frames (left or right), magnetic mode permitting.
export function nudgeSelection(frames) {
  const ids = [...state.selection].filter(id => getClip(id));
  if (!ids.length) return false;
  const first = getClip(ids[0]);
  moveClips(ids, frames * frameDur(), 0, trackKind(first.trackId));
  return true;
}

export function trimEdge(clipId, edge, time, { linked = true, snap = true } = {}) {
  const clip = getClip(clipId);
  if (!clip) return;
  if (snap && state.h3Snap && trackKind(clip.trackId) === "video") time = gridSnapTime(clip, time);
  const edgeTime = edge === "start" ? clip.start : clipEnd(clip);
  const group = [clip];
  if (linked && state.linked) for (const p of partners(clip)) {
    const pt = edge === "start" ? p.start : clipEnd(p);
    if (Math.abs(pt - edgeTime) < 1e-3) group.push(p);
  }
  const ids = new Set(group.map(c => c.id));
  let lo = -Infinity, hi = Infinity;
  for (const g of group) {
    const [a, b] = trimLimits(g, edge, ids);
    lo = Math.max(lo, a); hi = Math.min(hi, b);
  }
  const t = clamp(time, lo, hi);
  for (const g of group) {
    if (edge === "start") trimStartTo(g, t); else trimEndTo(g, t);
  }
  if (P().magnetic) pack();
}

export function moveClips(ids, dt, trackShift, grabbedKind) {
  const set = withPartners(ids);
  const clips = P().clips.filter(c => set.has(c.id) && !getTrack(c.trackId).locked);
  if (!clips.length) return;
  const minStart = Math.min(...clips.map(c => c.start));
  dt = Math.max(dt, -minStart);
  const kinds = { video: videoTracks(), audio: audioTracks() };
  if (trackShift) {
    const list = kinds[grabbedKind];
    const indices = clips.filter(c => trackKind(c.trackId) === grabbedKind).map(c => list.findIndex(t => t.id === c.trackId));
    const lo = Math.min(...indices), hi = Math.max(...indices);
    trackShift = clamp(trackShift, -lo, list.length - 1 - hi);
  }
  for (const c of clips) {
    c.start = Math.max(0, c.start + dt);
    if (trackShift && trackKind(c.trackId) === grabbedKind) {
      const list = kinds[grabbedKind];
      c.trackId = list[list.findIndex(t => t.id === c.trackId) + trackShift].id;
    }
  }
  applyPlacement(clips.map(c => c.id));
}

// ------------------------------------------------------------------ keyframe editing
// Times are seconds from the owner's start (clip start, or 0 for track automation); values in stored units.

function indexNear(ks, tau, tol) {
  tol = tol ?? frameDur() / 2 + 1e-6;
  let best = -1, dist = Infinity;
  ks.forEach((k, i) => { const d = Math.abs(k.t - tau); if (d <= tol && d < dist) { best = i; dist = d; } });
  return best;
}
function resetShape(ks, i) { for (const j of [i - 1, i]) if (ks[j]) delete ks[j].r; }
function tidy(ks) { for (const k of ks) if (k.r && Math.abs(k.r[0]) < 1e-9 && Math.abs(k.r[1] - 1) < 1e-9) delete k.r; return ks; }

// Pure operations on a key list (sorted copies in, sorted copies out).
const KeyOps = {
  set(list, tau, value) {
    const ks = K.sorted(list).map(k => ({ ...k }));
    const i = indexNear(ks, tau);
    if (i >= 0) { ks[i].v = value; resetShape(ks, i); return ks; }
    if (!ks.length) return [{ t: tau, v: value, ease: "linear" }];
    const before = keyValue(ks, tau);
    const j = ks.findIndex((k, n) => ks[n + 1] && k.t < tau && tau < ks[n + 1].t);
    const key = { t: tau, v: before, ease: j >= 0 ? (ks[j].ease || "linear") : "linear" };
    if (j >= 0) {
      const [r0, r1] = ks[j].r || [0, 1];
      const xm = r0 + (tau - ks[j].t) / (ks[j + 1].t - ks[j].t) * (r1 - r0);
      ks[j].r = [r0, xm];
      key.r = [xm, r1];
    }
    ks.push(key);
    const out = K.sorted(ks);
    if (Math.abs(value - before) > 1e-9) { key.v = value; resetShape(out, out.indexOf(key)); }
    return tidy(out);
  },
  remove(list, index) { const ks = K.sorted(list).map(k => ({ ...k })); if (ks[index]) { ks.splice(index, 1); resetShape(ks, index); } return ks; },
  ease(list, index, ease) { const ks = K.sorted(list).map(k => ({ ...k })); if (ks[index]) { ks[index].ease = ease; delete ks[index].r; } return ks; },
  move(list, index, tau, value, maxT) {
    const ks = K.sorted(list).map(k => ({ ...k }));
    const k = ks[index];
    if (!k) return ks;
    const fd = frameDur() / 4;
    const lo = index > 0 ? ks[index - 1].t + fd : 0;
    const hi = index < ks.length - 1 ? ks[index + 1].t - fd : maxT;
    if (tau !== null && tau !== undefined) k.t = clamp(tau, Math.min(lo, hi), Math.max(lo, hi));
    if (value !== null && value !== undefined) k.v = value;
    resetShape(ks, index);
    return ks;
  },
  offset(list, indices, delta, [lo, hi]) {
    const ks = K.sorted(list).map(k => ({ ...k }));
    for (const i of indices) if (ks[i]) { ks[i].v = clamp(ks[i].v + delta, lo, hi); resetShape(ks, i); }
    return ks;
  },
};

export function keyIndexAt(clip, name, tau, tol = null) { return indexNear(keysOf(clip, name), tau, tol); }

function storeKeys(clip, name, ks) {
  ks = K.sorted(ks);
  if (name === "speed") { setSpeedKeys(clip.id, ks); return; }
  clip.keys = clip.keys || {};
  if (ks.length) clip.keys[name] = ks;
  else delete clip.keys[name];
}

export function setKeyAt(clipId, name, tau, value) {
  const clip = getClip(clipId);
  if (!clip) return;
  storeKeys(clip, name, KeyOps.set(keysOf(clip, name), clamp(tau, 0, clipDur(clip)), value));
}
export function removeKey(clipId, name, index) {
  const clip = getClip(clipId);
  if (!clip) return;
  const ks = K.sorted(keysOf(clip, name));
  if (!ks[index]) return;
  const after = KeyOps.remove(ks, index);
  if (!after.length && name !== "speed" && !name.startsWith("grade:") && !name.startsWith("fx:")) clip[name] = ks[index].v;
  if (!after.length && name.startsWith("fx:")) { const { id, key } = parseLane(name); updateEffect(clip.id, id, f => { f.params[key] = ks[index].v; }); }
  if (!after.length && name.startsWith("grade:")) { clip.grade = { ...(clip.grade || defaultGrade()) }; setPath(clip.grade, name.slice(6), ks[index].v); }
  storeKeys(clip, name, after);
}
export function clearKeys(clipId, name, keepValue) {
  const clip = getClip(clipId);
  if (!clip) return;
  if (name !== "speed" && keepValue !== undefined) clip[name] = keepValue;
  storeKeys(clip, name, []);
}
export function setKeyEase(clipId, name, index, ease) {
  const clip = getClip(clipId);
  if (clip) storeKeys(clip, name, KeyOps.ease(keysOf(clip, name), index, ease));
}
export function moveKey(clipId, name, index, tau, value) {
  const clip = getClip(clipId);
  if (clip) storeKeys(clip, name, KeyOps.move(keysOf(clip, name), index, tau, value, clipDur(clip)));
}
export function offsetKeys(clipId, name, indices, delta, limits) {
  const clip = getClip(clipId);
  if (clip) storeKeys(clip, name, KeyOps.offset(keysOf(clip, name), indices, delta, limits));
}

// Set a property at a clip time: a keyframe if the property is keyframed, otherwise the static value.
export function setPropAt(clipId, name, tau, value) {
  const clip = getClip(clipId);
  if (!clip) return;
  if (hasKeys(clip, name)) { if (tau >= -1e-6 && tau <= clipDur(clip) + 1e-6) setKeyAt(clipId, name, snapFrame(clamp(tau, 0, clipDur(clip))), value); }
  else if (name === "speed") setSpeed([clipId], Math.max(0.01, value));
  else if (name.startsWith("fx:")) setEffectStatic(clip, name, value);
  else clip[name] = value;
}

// ---- grade keyframes: every grade field is keyed together at the same times
export function gradeKeyTimes(clip) {
  const times = new Set();
  for (const f of GRADE_FIELDS) for (const k of keysOf(clip, "grade:" + f)) times.add(+k.t.toFixed(6));
  return [...times].sort((a, b) => a - b);
}
export function setGradeAt(clipId, tau, grade, { addKey = false } = {}) {
  const clip = getClip(clipId);
  if (!clip) return;
  const keyed = hasGradeKeys(clip);
  if (!keyed && !addKey) { clip.grade = JSON.parse(JSON.stringify(grade)); return; }
  tau = snapFrame(clamp(tau, 0, clipDur(clip)));
  // the fields that aren't keyframed (on/off, LUT, wheel style, curves, shot match) live on the base grade
  clip.grade = { ...mergeGrade(clip.grade), enabled: grade.enabled, lut: grade.lut ?? null, style: grade.style || "lgg",
                 curves: grade.curves ?? null, curvesOn: grade.curvesOn, match: grade.match ?? null,
                 wbGain: grade.wbGain ?? null, wbOn: grade.wbOn };
  for (const f of GRADE_FIELDS) storeKeys(clip, "grade:" + f, KeyOps.set(keysOf(clip, "grade:" + f), tau, gradeFieldValue(grade, f)));
}
export function removeGradeKeyAt(clipId, tau) {
  const clip = getClip(clipId);
  if (!clip) return;
  const current = gradeAt(clip, tau);
  for (const f of GRADE_FIELDS) {
    const i = keyIndexAt(clip, "grade:" + f, tau);
    if (i >= 0) storeKeys(clip, "grade:" + f, KeyOps.remove(keysOf(clip, "grade:" + f), i));
  }
  if (!hasGradeKeys(clip)) clip.grade = current;
}
export function clearGradeKeys(clipId, tau) {
  const clip = getClip(clipId);
  if (!clip) return;
  const current = gradeAt(clip, tau);
  for (const f of GRADE_FIELDS) storeKeys(clip, "grade:" + f, []);
  clip.grade = current;
}
export function setGradeEaseAt(clipId, tau, ease) {
  const clip = getClip(clipId);
  if (!clip) return;
  for (const f of GRADE_FIELDS) {
    const i = keyIndexAt(clip, "grade:" + f, tau);
    if (i >= 0) storeKeys(clip, "grade:" + f, KeyOps.ease(keysOf(clip, "grade:" + f), i, ease));
  }
}

// ---- track volume automation (times are timeline seconds, values dB added to the fader)
export const trackKeys = (track) => (track && track.keys && track.keys.volume) || [];
export function trackGainDb(track, t) { const ks = trackKeys(track); return ks.length ? keyValue(ks, t) : 0; }
function storeTrackKeys(track, ks) { track.keys = track.keys || {}; if (ks.length) track.keys.volume = K.sorted(ks); else delete track.keys.volume; }
export function trackKeyIndexAt(trackId, t) { return indexNear(trackKeys(getTrack(trackId)), t, Math.max(frameDur() / 2, 1e-3)); }
export function setTrackKeyAt(trackId, t, value) { const tr = getTrack(trackId); if (tr) storeTrackKeys(tr, KeyOps.set(trackKeys(tr), Math.max(0, snapFrame(t)), value)); }
export function removeTrackKey(trackId, index) { const tr = getTrack(trackId); if (tr) storeTrackKeys(tr, KeyOps.remove(trackKeys(tr), index)); }
export function setTrackKeyEase(trackId, index, ease) { const tr = getTrack(trackId); if (tr) storeTrackKeys(tr, KeyOps.ease(trackKeys(tr), index, ease)); }
export function moveTrackKey(trackId, index, t, value) { const tr = getTrack(trackId); if (tr) storeTrackKeys(tr, KeyOps.move(trackKeys(tr), index, t, value, 1e9)); }
export function offsetTrackKeys(trackId, indices, delta) { const tr = getTrack(trackId); if (tr) storeTrackKeys(tr, KeyOps.offset(trackKeys(tr), indices, delta, [-60, 12])); }
export function clearTrackKeys(trackId) { const tr = getTrack(trackId); if (tr) storeTrackKeys(tr, []); }

// ------------------------------------------------------------------ shot detection
// Clip time (from the clip start) at which a source time is shown.
export function clipTimeForSource(clip, src) {
  return tauForLength(clip, clip.reverse ? clip.out - src : src - clip.in);
}

// Split a clip (and its aligned linked audio) at cuts ({t: source time, keys: ["W1S2", ...]}), then label every piece
// as a shot. `shots` is the prompt's shot list: a piece gets the shot matched to the cut that starts it (the first shot
// for the opening piece) plus any shot that continues without a cut inside it. Pieces are named "Name · Shot N".
export function splitIntoShots(clipId, cuts, shots = []) {
  cuts = cuts.map(c => (typeof c === "number" ? { t: c, keys: [] } : c));
  const srcTimes = cuts.map(c => c.t);
  const clip = getClip(clipId);
  if (!clip) return [];
  const base = clip.name || (mediaOf(clip) || {}).name || "Clip";
  const mediaId = clip.mediaId;
  const start = clip.start, end = clipEnd(clip);
  const tracks = new Set([clip.trackId, ...partners(clip).filter(p => Math.abs(p.start - start) < 1e-3).map(p => p.trackId)]);
  const times = srcTimes.map(src => start + clipTimeForSource(clip, src))
    .filter(t => t > start + frameDur() / 2 && t < end - frameDur() / 2).sort((a, b) => a - b);
  for (const t of times) {
    const ids = new Set(P().clips.filter(c => c.mediaId === mediaId && tracks.has(c.trackId) && c.start < t - EPS && clipEnd(c) > t + EPS).map(c => c.id));
    splitAt(snapFrame(t), { ids });
  }
  const pieces = P().clips.filter(c => c.mediaId === mediaId && tracks.has(c.trackId) && c.start >= start - 1e-3 && clipEnd(c) <= end + 1e-3);
  const videoPieces = pieces.filter(c => c.trackId === clip.trackId).sort((a, b) => a.start - b.start);
  const keyOf = (s) => `W${s.window}S${s.shot}`;
  const matched = new Set(cuts.flatMap(c => c.keys || []));
  const ordered = shots.slice().sort((x, y) => x.start - y.start);
  videoPieces.forEach((piece, i) => {
    const a = srcTime(piece, 0), b = srcTime(piece, clipDur(piece));
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const startSrc = a;   // where this piece begins in playback order
    const cut = cuts.find(c => Math.abs(c.t - startSrc) < frameDur());
    const primary = cut && cut.keys?.length ? ordered.filter(s => cut.keys.includes(keyOf(s)))
      : i === 0 ? ordered.filter(s => !matched.has(keyOf(s))).slice(0, 1) : [];
    // shots that begin inside this piece without a cut of their own (e.g. a window continuing the same camera)
    const continuing = ordered.filter(s => !matched.has(keyOf(s)) && s.start > lo + frameDur() && s.start < hi - frameDur() && !primary.includes(s));
    const info = { index: i + 1, count: videoPieces.length, source: [lo, hi], shots: [...primary, ...continuing] };
    const name = `${base} · Shot ${i + 1}`;
    for (const c of pieces.filter(c => Math.abs(c.start - piece.start) < 1e-3)) { c.shotInfo = info; c.name = name; }
  });
  return videoPieces;
}

// Split a clip (and its linked audio) where its sliding windows meet: srcTimes are seconds in its file. The first
// piece keeps the generation's lineage; each piece is named for its window.
export function splitAtWindows(clipId, srcTimes) {
  const clip = getClip(clipId);
  if (!clip) return [];
  const base = (clip.name || (mediaOf(clip) || {}).name || "Clip").replace(/ · Window \d+$/, "");
  const mediaId = clip.mediaId;
  const start = clip.start, end = clipEnd(clip);
  const tracks = new Set([clip.trackId, ...partners(clip).filter(p => Math.abs(p.start - start) < 1e-3).map(p => p.trackId)]);
  const lo = Math.min(clip.in, clip.out), hi = Math.max(clip.in, clip.out);
  const firstWindow = 1 + srcTimes.filter(src => src <= lo + frameDur() / 2).length;
  const times = srcTimes.map(src => start + clipTimeForSource(clip, src))
    .filter(t => Number.isFinite(t) && t > start + frameDur() / 2 && t < end - frameDur() / 2).sort((a, b) => a - b);
  for (const t of times) {
    const ids = new Set(P().clips.filter(c => c.mediaId === mediaId && tracks.has(c.trackId) && c.start < t - EPS && clipEnd(c) > t + EPS).map(c => c.id));
    splitAt(snapFrame(t), { ids });
  }
  const pieces = P().clips.filter(c => c.mediaId === mediaId && tracks.has(c.trackId) && c.start >= start - 1e-3 && clipEnd(c) <= end + 1e-3);
  const videoPieces = pieces.filter(c => c.trackId === clip.trackId).sort((a, b) => a.start - b.start);
  videoPieces.forEach((piece, i) => {
    for (const c of pieces.filter(c => Math.abs(c.start - piece.start) < 1e-3)) {
      c.name = `${base} · Window ${firstWindow + i}`;
      c.windowInfo = { index: firstWindow + i, count: firstWindow + srcTimes.filter(src => src > lo && src < hi).length };
      if (i > 0) { delete c.gen; delete c.seam; delete c.takes; delete c.takeIndex; delete c.level; }
      else if (c.seam) delete c.seam.right;
    }
  });
  return videoPieces;
}

// ------------------------------------------------------------------ takes (regenerated versions of a shot)

// The original material of a clip: its first take when it has takes, else the clip itself.
export function originalOf(clip) {
  const t = clip.takes && clip.takes[0];
  const src = t || clip;
  return { mediaId: src.mediaId, in: Math.min(src.in, src.out), out: Math.max(src.in, src.out) };
}
const alignedPartners = (clip) => partners(clip).filter(p => Math.abs(p.start - clip.start) < 1e-3);

// Add a take to a clip and switch to it. take: {mediaId, length (seconds of usable footage), label, seed, audio: "keep"|"new", jobId}
export function addTake(clipId, take, { activate = true } = {}) {
  const clip = getClip(clipId);
  if (!clip) return null;
  if (!clip.takes || !clip.takes.length) {
    clip.takes = [{ id: uid("tk"), mediaId: clip.mediaId, in: clip.in, out: clip.out, label: "Original",
                    partners: alignedPartners(clip).map(p => ({ id: p.id, mediaId: p.mediaId, in: p.in, out: p.out })),
                    joins: clip.gen?.joins || null }];
    clip.takeIndex = 0;
  }
  const t0 = take.in || 0;
  const entry = { id: uid("tk"), mediaId: take.mediaId, in: t0, out: t0 + Math.max(frameDur(), take.length), label: take.label || `Take ${clip.takes.length + 1}`,
                  seed: take.seed ?? null, audio: take.audio || "new", jobId: take.jobId || null, created: Date.now() };
  if (take.sr) entry.sr = take.sr;          // the Showrunner take it is
  clip.takes.push(entry);
  if (activate) setTake(clipId, clip.takes.length - 1);
  return entry;
}

// Show take `index` in the clip (and its linked audio when that take brought new audio).
export function setTake(clipId, index) {
  const clip = getClip(clipId);
  if (!clip || !clip.takes || !clip.takes[index]) return;
  const take = clip.takes[index];
  const oldEnd = clipEnd(clip);
  const before = alignedPartners(clip);
  clip.mediaId = take.mediaId;
  if (clip.reverse) { clip.out = take.out; clip.in = take.in; } else { clip.in = take.in; clip.out = take.out; }
  if (hasSpeedKeys(clip)) syncSpeedOut(clip);
  clip.takeIndex = index;
  const original = clip.takes[0].partners || [];
  // a take can borrow another take's sound (a final render keeps the sound of the draft it was rendered over)
  const soundIndex = take.audioFrom != null && clip.takes[take.audioFrom] && take.audioFrom !== index ? take.audioFrom : index;
  const sound = clip.takes[soundIndex];
  for (const p of before) {
    const o = original.find(x => x.id === p.id);
    if (soundIndex > 0 && sound.audio === "new") { p.mediaId = sound.mediaId; p.in = sound.in; p.out = sound.out; }
    else if (o) { p.mediaId = o.mediaId; p.in = o.in; p.out = o.out; }
    p.speed = clip.speed;
    if (hasSpeedKeys(clip)) { p.keys = { ...(p.keys || {}), speed: JSON.parse(JSON.stringify(clip.keys.speed)) }; p.dur = clip.dur; }
  }
  afterLengthChange([{ clip, oldEnd }]);
  restoreJoins(clip, take.joins);
}

// Where a generated take met its neighbours: {left: {clipId, cut}, right: {clipId, cut}} (source times in the
// neighbours' files). Each take was made against cuts of its own (latent grade and handovers move them), so switching
// takes puts the neighbours' cuts back where that take joins them.
function restoreJoins(clip, joins) {
  if (!joins) return;
  // a cut is in its file's time: only put it back while the neighbour shows that file (not its final render, say)
  const same = (c, j) => c && c.trackId === clip.trackId && (!j.mediaId || c.mediaId === j.mediaId);
  const L = joins.left && getClip(joins.left.clipId), R = joins.right && getClip(joins.right.clipId);
  if (L && same(L, joins.left) && Math.abs(Math.max(L.in, L.out) - joins.left.cut) > 1e-4) setCutSource(L.id, "end", joins.left.cut);
  if (R && same(R, joins.right) && Math.abs(Math.min(R.in, R.out) - joins.right.cut) > 1e-4) setCutSource(R.id, "start", joins.right.cut);
  if (clip.gen) clip.gen.joins = joins;
}

export function removeTake(clipId, index) {
  const clip = getClip(clipId);
  if (!clip || !clip.takes || index <= 0 || !clip.takes[index]) return;
  const active = clip.takeIndex || 0;
  clip.takes.splice(index, 1);
  if (active === index) setTake(clipId, 0);
  else if (active > index) clip.takeIndex = active - 1;
  if (clip.takes.length === 1 && (clip.takeIndex || 0) === 0) { delete clip.takes; delete clip.takeIndex; }
}

// ---- timeline generations (extend / prepend / bridge / fill / loop)

// The empty stretch of a track around time t: {start, end, prev, next}, or null when t is on a clip.
export function gapAt(trackId, t) {
  const list = clipsOn(trackId).filter(c => !c.block);   // blocks waiting to be generated hold their place, not a clip's
  if (list.some(c => c.start <= t + EPS && clipEnd(c) > t + EPS)) return null;
  const prev = list.filter(c => clipEnd(c) <= t + EPS).pop() || null;
  const next = list.find(c => c.start >= t - EPS) || null;
  return { start: prev ? clipEnd(prev) : 0, end: next ? next.start : Infinity, prev, next };
}

// Place media at a time with its source range [inT, outT], pushing later clips on its tracks along to make room
// (or, filling a gap, only by the part that does not fit). Returns the new clips (video first).
export function insertMedia(item, trackId, time, inT, outT, { room = 0, close = false } = {}) {
  const vIndex = videoTracks().findIndex(t => t.id === trackId);
  const audioTrack = item.has_audio ? ensureAudioTrack(Math.max(0, vIndex)) : null;
  const clips = newClipsForMedia(item, trackId, audioTrack, snapFrame(time));
  for (const c of clips) { c.in = inT; c.out = outT; }
  const dur = outT - inT;
  // a fill that comes back shorter than its gap pulls the later clips in, so it still meets the next clip
  const push = close && room > 0 ? dur - room : Math.max(0, dur - room);
  if (Math.abs(push) > EPS) rippleAfter(new Set([trackId, ...(audioTrack ? [audioTrack] : [])]), time + room - EPS, push, new Set());
  P().clips.push(...clips);
  if (P().magnetic && trackId === primaryId()) applyPlacement(clips.map(c => c.id));
  return clips;
}

// Move a clip's cut (the source time at its end or start) to `src` seconds, with its aligned linked audio.
export function setCutSource(clipId, edge, src) {
  const clip = getClip(clipId);
  if (!clip) return;
  const tau = clipTimeForSource(clip, src);
  if (!Number.isFinite(tau)) return;
  trimEdge(clipId, edge === "end" ? "end" : "start", clip.start + tau, { snap: false });
}

// The generated clip that already sits in a slot (so a new take goes onto it instead of adding another clip).
export function generatedIn(mode, parentId, childId) {
  return P().clips.find(c => c.gen && c.gen.mode === mode && (c.gen.parent || null) === (parentId || null) && (c.gen.child || null) === (childId || null)) || null;
}

// H3 compresses time in 17-frame groups; latent-grade pins need cuts on that grid.
export function gridSnapTime(clip, t) {
  const item = mediaOf(clip);
  if (!item || item.kind !== "video" || !item.has_metadata) return t;
  const f = item.fps || fps();
  const src = srcTime(clip, clamp(t - clip.start, 0, clipDur(clip)));
  const snapped = Math.round(src * f / 17) * 17 / f;
  const tau = clipTimeForSource(clip, Math.min(Math.max(snapped, 0), item.duration || snapped));
  return Number.isFinite(tau) ? clip.start + tau : t;
}

// Neighbouring clips on the same track that touch this one (for previous / next shot frames).
export function touchingNeighbours(clip) {
  const list = clipsOn(clip.trackId);
  const tol = frameDur() * 0.6;
  return { prev: list.find(c => c.id !== clip.id && Math.abs(clipEnd(c) - clip.start) < tol) || null,
           next: list.find(c => c.id !== clip.id && Math.abs(c.start - clipEnd(clip)) < tol) || null };
}

// ------------------------------------------------------------------ reverse, freeze frame, markers

export function setReverse(ids, on) {
  const set = withPartners(ids);
  for (const c of P().clips) if (set.has(c.id) && !isStill(c)) c.reverse = !!on;
}

// Insert a held frame of the clip under the playhead, pushing later material along.
export function freezeFrame(t, duration = 2, preferIds = null) {
  const candidates = videoTracks().slice().reverse()
    .flatMap(tr => clipsOn(tr.id))
    .filter(c => !isStill(c) && c.start <= t + EPS && clipEnd(c) > t + EPS && !getTrack(c.trackId).hidden && !getTrack(c.trackId).locked);
  const source = (preferIds && candidates.find(c => preferIds.has(c.id))) || candidates[0];
  if (!source) return null;
  const tau = clamp(t - source.start, 0, clipDur(source));
  const frozen = cloneClip(source);
  frozen.id = uid("c");
  frozen.linkId = null;
  frozen.parentId = null;
  for (const name of Object.keys(frozen.keys || {})) {
    if (name === "speed") continue;
    const v = keyValue(frozen.keys[name], tau);
    frozen.keys[name] = [{ t: 0, v, ease: "linear" }];
  }
  const src = srcTime(source, Math.min(tau, Math.max(0, clipDur(source) - frameDur() / 2)));
  frozen.reverse = false;
  frozen.in = src;
  frozen.out = src + 1e-3;
  frozen.keys = { ...(frozen.keys || {}), speed: [{ t: 0, v: 0, ease: "linear" }] };
  frozen.dur = Math.max(frameDur(), duration);
  frozen.fadeIn = 0; frozen.fadeOut = 0;
  frozen.name = `${source.name || "Clip"} (freeze)`;
  const pid = primaryId();
  const cut = snapFrame(t);
  splitAt(cut, { ids: new Set([source.id]) });
  frozen.start = cut;
  frozen.trackId = source.trackId;
  if (P().magnetic && source.trackId === pid) {
    const order = clipsOn(pid);
    const idx = order.findIndex(c => c.start >= cut - EPS);
    order.splice(idx < 0 ? order.length : idx, 0, frozen);
    P().clips.push(frozen);
    pack(order);
  } else if (P().magnetic) {
    // freeze on a connected track: push only that track's later clips (and what is linked to them)
    const moving = new Set(clipsOn(source.trackId).filter(c => c.start >= cut - EPS).map(c => c.id));
    for (const id of [...moving]) for (const p of partners(getClip(id))) moving.add(p.id);
    for (const c of P().clips) if (moving.has(c.id)) c.start += frozen.dur;
    P().clips.push(frozen);
    assignParent(frozen);
  } else {
    for (const c of P().clips) if (c.start >= cut - EPS) c.start += frozen.dur;
    for (const m of P().markers || []) if (m.t >= cut - EPS) m.t += frozen.dur;
    P().clips.push(frozen);
  }
  return frozen;
}

export const MARKER_COLORS = ["#4f8cff", "#ff5a5a", "#ffcc4d", "#36c46f", "#b86bff", "#ff8a3d", "#e0e0e0"];
export function addMarker(t, name = "") {
  P().markers = P().markers || [];
  t = Math.max(0, snapFrame(t));
  const existing = P().markers.find(m => Math.abs(m.t - t) < frameDur() / 2);
  if (existing) return existing;
  const m = { id: uid("m"), t, name: name || `Marker ${P().markers.length + 1}`, color: MARKER_COLORS[0], note: "" };
  P().markers.push(m);
  P().markers.sort((a, b) => a.t - b.t);
  return m;
}
export const getMarker = (id) => (P().markers || []).find(m => m.id === id);
export function removeMarker(id) { P().markers = (P().markers || []).filter(m => m.id !== id); }

// ------------------------------------------------------------------ transitions

export function findCut(trackId, time, tolerance) {
  const list = clipsOn(trackId);
  let best = null;
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i], b = list[i + 1];
    const cut = clipEnd(a);
    if (Math.abs(cut - b.start) > frameDur() / 2 + 1e-4) continue;
    const dist = Math.abs(cut - time);
    if (dist <= tolerance && (!best || dist < best.dist)) best = { a, b, cut, dist };
  }
  return best;
}

export function addTransition(trackId, a, b, presetId, duration, align = "center") {
  const max = Math.max(frameDur(), Math.min(clipDur(a), clipDur(b)));
  duration = clamp(snapFrame(duration) || frameDur(), frameDur(), max);
  P().transitions = P().transitions.filter(t => !(t.a === a.id && t.b === b.id));
  const { type, params } = presetTransition(presetId);
  const tr = { id: uid("t"), trackId, a: a.id, b: b.id, type, params, duration, feather: false, border: 0, borderColor: "#ffffff" };
  if (align !== "center") tr.align = align;
  P().transitions.push(tr);
  return tr;
}

export function validateTransitions() {
  const fd = frameDur();
  P().transitions = P().transitions.filter(tr => {
    const a = getClip(tr.a), b = getClip(tr.b);
    if (!a || !b || a.trackId !== b.trackId) return false;
    if (Math.abs(clipEnd(a) - b.start) > fd / 2 + 1e-4) return false;
    tr.trackId = a.trackId;
    tr.duration = clamp(tr.duration, fd, Math.max(fd, Math.min(clipDur(a), clipDur(b))));
    return true;
  });
}

// How many seconds of real footage a transition can use beyond each cut (for the "frames will be held" warning).
export function transitionHandles(tr) {
  const info = transitionInfo(tr);
  if (!info) return null;
  const { a, b } = info;
  const neededB = tr.duration * alignBefore(tr), neededA = tr.duration - neededB;
  const endSpeed = speedAt(a, clipDur(a)), startSpeed = speedAt(b, 0);
  const spareA = isStill(a) || endSpeed <= 1e-6 ? Infinity : sourceRoom(a).after / endSpeed;
  const spareB = isStill(b) || startSpeed <= 1e-6 ? Infinity : sourceRoom(b).before / startSpeed;
  return { needed: Math.max(neededA, neededB), neededA, neededB, spareA, spareB };
}

// ------------------------------------------------------------------ compound clips
// A compound clip groups clips (on one video track, with their linked audio) into one clip on the timeline. Nothing
// is rendered to a new file: the clips stay as they are, with their own takes, grades and latents, and can be opened
// to edit them. The compound's record (P().compounds) is shaped like a clip and holds its outer grade, effects,
// opacity, transform and fades, which apply on top of the clips' own. Its start and length follow its clips.

// The fades a compound clip puts on its sound (its own fade fields are the picture's)
export const compoundAudioFades = (x) => ({ fadeIn: x.aFadeIn || 0, fadeOut: x.aFadeOut || 0, fadeInCurve: x.aFadeInCurve, fadeOutCurve: x.aFadeOutCurve });
export const compoundOf = (clip) => clip && clip.compound ? (P().compounds || []).find(x => x.id === clip.compound) || null : null;
export const compoundMembers = (cid) => P().clips.filter(c => c.compound === cid);
export const isCompound = (c) => !!c && c.kind === "compound";
// a closed compound's clips act as one; an open one's are edited one by one
export const closedCompoundOf = (clip) => { const x = compoundOf(clip); return x && !x.open ? x : null; };

function withCompounds(ids) {
  const out = new Set(ids);
  for (const id of ids) {
    const c = P().clips.find(x => x.id === id);
    const x = closedCompoundOf(c);
    if (x) compoundMembers(x.id).forEach(m => out.add(m.id));
  }
  return out;
}

// The selection as one compound clip, when it is exactly a closed compound's clips (else null).
export function selectedCompound() {
  const clips = selectedClips();
  if (!clips.length) return null;
  const x = clips.map(closedCompoundOf).find(Boolean);
  if (!x) return null;
  const members = compoundMembers(x.id);
  // all of its clips, and nothing else but their linked partners (audio left outside it when it was made)
  const linked = new Set(members.flatMap(m => partners(m).map(p => p.id)));
  return members.every(m => state.selection.has(m.id)) && clips.every(c => c.compound === x.id || (!c.compound && linked.has(c.id))) ? x : null;
}
// What the colour, effects and transform controls edit: a selected closed compound as one clip, else the clips.
export const editTargets = () => { const x = selectedCompound(); return x ? [x] : selectedClips(); };

// Why these clips can't become a compound clip (null when they can).
const withLinked = (ids) => { const out = new Set(ids); for (const id of ids) { const c = P().clips.find(x => x.id === id); if (c) partners(c).forEach(p => out.add(p.id)); } return out; };

export function compoundProblem(ids) {
  const clips = [...withLinked(ids)].map(id => P().clips.find(c => c.id === id)).filter(Boolean);
  const video = clips.filter(c => trackKind(c.trackId) === "video");
  if (!video.length) return "select video clips";
  if (new Set(video.map(c => c.trackId)).size > 1) return "the video clips must be on one track";
  if (clips.some(c => c.compound)) return "a clip is already in a compound clip";
  return null;
}

export function makeCompound(ids, name) {
  if (compoundProblem(ids)) return null;
  const clips = [...withLinked(ids)].map(id => P().clips.find(c => c.id === id)).filter(Boolean);
  const video = clips.filter(c => trackKind(c.trackId) === "video").sort((a, b) => a.start - b.start);
  const id = uid("cp");
  const x = { id, kind: "compound", name: name || `Compound · ${video[0].name || "clip"}`, trackId: video[0].trackId, open: false,
              start: 0, in: 0, out: 1, speed: 1, grade: null, effects: [], keys: {} };
  (P().compounds ||= []).push(x);
  for (const c of clips) c.compound = id;
  syncCompounds();
  return x;
}

export function breakCompound(cid) {
  for (const c of compoundMembers(cid)) delete c.compound;
  P().compounds = (P().compounds || []).filter(x => x.id !== cid);
}

export function setCompoundOpen(cid, open) {
  const x = (P().compounds || []).find(y => y.id === cid);
  if (x) x.open = !!open;
}

// Keep each compound's span on its clips (it moves and trims with them); drop compounds that lost all their clips.
export function syncCompounds() {
  const p = P();
  if (!p || !p.compounds || !p.compounds.length) return;
  p.compounds = p.compounds.filter(x => {
    const video = p.clips.filter(c => c.compound === x.id && trackKind(c.trackId) === "video");
    if (!video.length) { for (const c of p.clips) if (c.compound === x.id) delete c.compound; return false; }
    const start = Math.min(...video.map(c => c.start)), end = Math.max(...video.map(c => clipEnd(c)));
    const fps = p.settings.fps || 24;
    // keyframes follow the footage: trimming the compound's start (or a ripple that slides its footage) moves them
    // with the picture, as on a clip, while moving the whole compound leaves them where they are in it
    const first = video.reduce((a, c) => (c.start < a.start ? c : a), video[0]);
    const plainRef = !first.reverse && !hasSpeedKeys(first);
    const origin = plainRef ? first.start - first.in / (first.speed || 1) : null;   // where its source's zero sits
    if (x.ref && x.ref.clipId === first.id && origin !== null && Number.isFinite(x.start) && x.keys) {
      const shift = (x.start + (origin - x.ref.origin)) - start;
      if (Math.abs(shift) > 1e-6) {
        for (const name of Object.keys(x.keys)) {
          const ks = x.keys[name];
          if (Array.isArray(ks)) for (const k of ks) if (Number.isFinite(k.t)) k.t = Math.round((k.t + shift) * 1e6) / 1e6;
        }
      }
    }
    x.ref = origin !== null ? { clipId: first.id, origin } : null;
    x.kind = "compound";
    x.trackId = video[0].trackId;
    x.start = start; x.in = 0; x.out = Math.max(1 / fps, end - start); x.speed = 1;
    return true;
  });
}

// ------------------------------------------------------------------ clipboard

export function copySelection() {
  const clips = selectedClips();
  if (!clips.length) return 0;
  const minStart = Math.min(...clips.map(c => c.start));
  state.clipboard = clips.map(c => ({ ...cloneClip(c), rel: c.start - minStart }));
  const cids = new Set(clips.map(c => c.compound).filter(Boolean));
  state.clipboardCompounds = (P().compounds || []).filter(x => cids.has(x.id)).map(cloneClip);
  return clips.length;
}

export function paste(at) {
  if (!state.clipboard || !state.clipboard.length) return [];
  const linkMap = {}, compoundMap = {};
  const created = [];
  for (const src of state.clipboard) {
    if (!P().media[src.mediaId] || !getTrack(src.trackId)) continue;
    const c = cloneClip(src);
    delete c.rel;
    c.id = uid("c");
    c.start = snapFrame(at + src.rel);
    c.parentId = null;
    if (c.linkId) c.linkId = linkMap[c.linkId] ||= uid("l");
    if (c.compound) {
      // a pasted compound clip is a copy: a new compound with the same outer grade, effects and transform
      const from = (state.clipboardCompounds || []).find(x => x.id === c.compound);
      if (!from) delete c.compound;
      else {
        if (!compoundMap[from.id]) {
          const copy = { ...cloneClip(from), id: uid("cp") };
          (P().compounds ||= []).push(copy);
          compoundMap[from.id] = copy.id;
        }
        c.compound = compoundMap[from.id];
      }
    }
    P().clips.push(c);
    created.push(c);
  }
  applyPlacement(created.map(c => c.id));
  return created;
}

export function setMagnetic(on) {
  P().magnetic = on;
  if (on) {
    pack();
    for (const c of P().clips) assignParent(c);
  } else for (const c of P().clips) c.parentId = null;
}

export function linkClips(ids) {
  const linkId = uid("l");
  for (const id of ids) { const c = getClip(id); if (c) c.linkId = linkId; }
}
export function unlinkClips(ids) {
  for (const id of ids) { const c = getClip(id); if (c) c.linkId = null; }
}

// Edit points (clip starts and ends) for up/down navigation and snapping.
export function editPoints() {
  const pts = new Set([0]);
  for (const c of P().clips) { pts.add(+c.start.toFixed(6)); pts.add(+clipEnd(c).toFixed(6)); }
  for (const m of P().markers || []) pts.add(+m.t.toFixed(6));
  return [...pts].sort((a, b) => a - b);
}

// Bring projects saved by older versions (or hand edited) up to the current shape.
// Clip times must be real numbers; anything else (from an earlier bug) is reset so the clip shows up again.
export function repairTimes(project) {
  let fixed = 0;
  for (const c of project.clips) {
    for (const key of ["start", "in", "out"]) {
      if (!Number.isFinite(c[key])) { c[key] = key === "out" ? (Number.isFinite(c.in) ? c.in : 0) + 1 : 0; fixed++; }
    }
    if (c.out <= c.in) { c.out = c.in + 1 / (project.settings.fps || 24); fixed++; }
  }
  if (!Number.isFinite(project.inPoint)) project.inPoint = null;
  if (!Number.isFinite(project.outPoint)) project.outPoint = null;
  return fixed;
}

function mergeFx(fx) {
  const d = defaultFx();
  fx = fx || {};
  return { eq: { ...d.eq, ...(fx.eq || {}), low: { ...d.eq.low, ...(fx.eq?.low || {}) }, mid: { ...d.eq.mid, ...(fx.eq?.mid || {}) }, high: { ...d.eq.high, ...(fx.eq?.high || {}) } },
           comp: { ...d.comp, ...(fx.comp || {}) } };
}
export function mergeTitle(t) {
  const d = defaultTitle();
  t = t || {};
  return { ...d, ...t, outline: { ...d.outline, ...(t.outline || {}) }, shadow: { ...d.shadow, ...(t.shadow || {}) }, box: { ...d.box, ...(t.box || {}) } };
}

export function normalizeProject(project) {
  const base = newProject(project.name || "Untitled");
  for (const key of Object.keys(base)) if (project[key] === undefined) project[key] = base[key];
  project.settings = { ...base.settings, ...project.settings };
  Object.assign(project.media, generatorMedia());
  project.markers ??= [];
  project.cast ??= [];
  project.master = { volume: 0, ...(project.master || {}) };
  project.master.fx = mergeFx(project.master.fx);
  for (const t of project.tracks) if (t.kind === "audio") { t.fx = mergeFx(t.fx); t.keys ??= {}; }
  for (const tr of project.transitions) normalizeTransition(tr);
  for (const c of project.clips) {
    c.speed ??= 1; c.interp ??= "default"; c.fadeIn ??= 0; c.fadeOut ??= 0; c.parentId ??= null; c.linkId ??= null;
    c.fadeInCurve ??= "linear"; c.fadeOutCurve ??= "linear"; c.keys ??= {}; c.reverse ??= false;
    // Older projects stored a linear ramp as speed -> rampTo; turn it into two speed keyframes.
    if (c.rampTo !== undefined && c.rampTo !== null && c.rampTo !== "" && Math.abs(Number(c.rampTo) - c.speed) > 1e-9 && project.media[c.mediaId]?.kind !== "image") {
      const s0 = Math.max(0.05, Number(c.speed) || 1), s1 = Math.max(0.05, Number(c.rampTo));
      const d = 2 * (c.out - c.in) / (s0 + s1);
      c.keys.speed = [{ t: 0, v: s0, ease: "linear" }, { t: d, v: s1, ease: "linear" }];
      c.dur = d;
    }
    delete c.rampTo;
    if (project.tracks.find(t => t.id === c.trackId)?.kind === "video") {
      c.opacity ??= 1; c.scale ??= 1; c.x ??= 0; c.y ??= 0; c.rotation ??= 0; c.cropL ??= 0; c.cropR ??= 0; c.cropT ??= 0; c.cropB ??= 0;
      c.grade = mergeGrade(c.grade);
      c.effects = Array.isArray(c.effects) ? c.effects : [];
      const kind = project.media[c.mediaId]?.kind;
      if (kind === "title") c.title = mergeTitle(c.title);
      else if (GENERATOR_KINDS.has(kind)) c.gen = { ...defaultGen(kind), ...(c.gen || {}) };
    } else c.volume ??= 0;
  }
  return project;
}
