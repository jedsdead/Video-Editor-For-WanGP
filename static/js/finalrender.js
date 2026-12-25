// Final render: draft clips refined as one piece per continuous stretch, at twice the size, by WanGP's own two-phase
// machinery (phase 2 refines the stretch's drafts instead of a fresh phase 1), then cut back onto the clips as "Final"
// takes. Also the project's generation size (the draft size editor generations use).
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, modal, toast, debounce } from "./util.js";

// ---------------------------------------------------------------- project generation size

const metaCache = new Map();
async function metaOf(mediaId) {
  if (!metaCache.has(mediaId)) metaCache.set(mediaId, api(`api/media/${mediaId}/metadata`).catch(() => null));
  return metaCache.get(mediaId);
}

// The size editor generations use. Defaults from the first WanGP clip on the timeline.
export async function ensureGenSettings() {
  if (!P()) return null;
  if (P().settings.gen) return P().settings.gen;
  const clips = [...M.clipsOn(M.primaryId()), ...P().clips].filter(c => M.mediaOf(c)?.has_metadata);
  for (const c of clips) {
    const meta = await metaOf(c.mediaId);
    const [w, h] = String(meta?.resolution || "").split("x").map(Number);
    if (!w || !h) continue;
    const gen = { width: w, height: h, phases: Math.max(1, parseInt(meta.guidance_phases, 10) || (meta.switch_threshold != null && meta.num_inference_steps2 ? 2 : 1)),
                  vaeX2: String(meta.spatial_upsampling || "").startsWith("h3_vae") };
    if (!P().settings.gen) { M.edit("Generation size", () => { P().settings.gen = gen; }); bus.emit("settings"); }
    return P().settings.gen;
  }
  return null;
}

export const genOutput = (g) => g ? [g.width * (g.vaeX2 ? 2 : 1), g.height * (g.vaeX2 ? 2 : 1)] : null;
export const genLabel = (g) => g ? `${g.width} × ${g.height}, ${g.phases > 1 ? "two phases" : "one phase"}${g.vaeX2 ? ", VAE ×2" : ""}` : "the clip's own settings";

// ---------------------------------------------------------------- stretches

const plain = (c) => {
  const item = M.mediaOf(c);
  return item && item.kind === "video" && !c.reverse && !M.hasSpeedKeys(c) && Math.abs((c.speed || 1) - 1) < 1e-6;
};
// Whether b continues a on screen (so they are refined together): a generation joining them, or one shot split.
function continues(a, b) {
  if (b.gen?.parent === a.id || a.gen?.child === b.id) return true;
  if ((b.seam?.left?.verdict && b.seam.left.verdict !== "hard cut")) return true;
  // judged on the drafts: a clip showing its final would otherwise break the stretch it was rendered in
  const da = draftTake(a), db = draftTake(b);
  return da.mediaId === db.mediaId && Math.abs(Math.max(da.in, da.out) - Math.min(db.in, db.out)) < 1.5 / M.fps();
}

export function stretches() {
  const list = M.clipsOn(M.primaryId());
  const out = [];
  let cur = null;
  for (const c of list) {
    if (!plain(c)) { cur = null; continue; }
    const prev = cur && cur.clips[cur.clips.length - 1];
    if (prev && Math.abs(M.clipEnd(prev) - c.start) < M.frameDur() / 2 && continues(prev, c)) cur.clips.push(c);
    else { cur = { clips: [c] }; out.push(cur); }
  }
  for (const s of out) {
    s.start = s.clips[0].start;
    s.end = M.clipEnd(s.clips[s.clips.length - 1]);
    s.final = s.clips.every(c => finalIndex(c) >= 0);
    s.stale = s.clips.some(c => isStale(c));
  }
  return out;
}

// ---------------------------------------------------------------- final takes

export const finalIndex = (c) => (c.takes || []).findIndex(t => t.final);
const draftSig = (t) => `${t.mediaId}|${(+t.in).toFixed(4)}|${(+t.out).toFixed(4)}`;
// The draft a clip shows (or would show): the take the final was rendered over, else the active one.
function draftTake(c) {
  const fi = finalIndex(c);
  const idx = fi >= 0 && (c.takeIndex || 0) === fi ? (c.takes[fi].draftIndex ?? 0) : (c.takeIndex || 0);
  if (c.takes && c.takes[idx]) {
    // the active draft's live range is the clip's own (trims move it); a parked draft keeps its stored range
    return (c.takeIndex || 0) === idx ? { mediaId: c.mediaId, in: c.in, out: c.out } : c.takes[idx];
  }
  return { mediaId: c.mediaId, in: c.in, out: c.out };
}
export function isStale(c) {
  const fi = finalIndex(c);
  if (fi < 0) return false;
  return c.takes[fi].sig !== draftSig(draftTake(c));
}

export function showFinals(on) {
  P().settings.showFinal = !!on;
  M.edit(on ? "Show finals" : "Show drafts", () => {
    for (const c of P().clips) {
      const fi = finalIndex(c);
      if (fi < 0) continue;
      const active = c.takeIndex || 0;
      if (on && active !== fi && !isStale(c)) { c.takes[fi].draftIndex = active; M.setTake(c.id, fi); }
      if (!on && active === fi) M.setTake(c.id, c.takes[fi].draftIndex ?? 0);
    }
  });
  bus.emit("change");
}

// A finished render: one Final take per clip of the stretch, cut from the rendered file at the clip's place in it.
export function applyRender(app, job) {
  const item = job.media;
  app.bin.register([item], null);
  const fps = job.fps || M.fps();
  let added = 0;
  M.edit("Add final renders", () => {
    for (const part of job.parts || []) {
      const c = M.getClip(part.clipId);
      if (!c) continue;
      const sig = (job.request?.clips || []).find(x => x.clipId === part.clipId);
      const old = finalIndex(c);
      let draftIndex = c.takeIndex || 0;
      if (old >= 0) {
        if (draftIndex === old) draftIndex = c.takes[old].draftIndex ?? 0;
        M.removeTake(c.id, old);
        if (draftIndex > old) draftIndex -= 1;
        if (!c.takes) draftIndex = 0;
      }
      const take = M.addTake(c.id, { mediaId: item.id, in: part.offset / fps, length: part.frames / fps, label: "Final", audio: "keep", jobId: job.id, seed: job.seed });
      if (!take) continue;
      Object.assign(take, { final: true, draftIndex, audioFrom: draftIndex, sig: sig ? draftSig(sig) : "" });
      // addTake switched to it; stay on the draft unless finals are showing
      if (!P().settings.showFinal) M.setTake(c.id, draftIndex);
      else M.setTake(c.id, c.takes.indexOf(take));
      added++;
    }
  });
  toast(added ? `Final render added to ${added} clip${added > 1 ? "s" : ""}${P().settings.showFinal ? "" : " (View → Show final renders to see it)"}` : "A final render finished, but its clips have gone; it was added to the Media panel", added ? "info" : "warn");
}

// ---------------------------------------------------------------- what to render

// How much of a neighbouring final the new render re-renders and holds fixed at a join, so it carries on out of it.
const CONTEXT_SECONDS = 1.5;
const freshFinal = (c) => !!c && finalIndex(c) >= 0 && !isStale(c);
function finalRange(c) {
  const fi = finalIndex(c), t = c.takes[fi];
  return (c.takeIndex || 0) === fi ? { mediaId: c.mediaId, in: Math.min(c.in, c.out), out: Math.max(c.in, c.out) }
                                   : { mediaId: t.mediaId, in: Math.min(t.in, t.out), out: Math.max(t.in, t.out) };
}
function contextOf(c, side) {
  if (!freshFinal(c)) return null;
  const r = finalRange(c);
  const k = Math.min(CONTEXT_SECONDS, r.out - r.in);
  return side === "before" ? { mediaId: r.mediaId, in: r.out - k, out: r.out } : { mediaId: r.mediaId, in: r.in, out: r.in + k };
}

// Render units: runs of clips within a stretch. With `clipIds`, the chosen clips; otherwise each stretch's clips
// without an up-to-date final (or the whole stretch, when it is all final). A run next to a final in its stretch
// takes that final's frames at the join as fixed context, so the two renders flow into each other.
export function renderUnits(clipIds) {
  const units = [];
  for (const s of stretches()) {
    let pick;
    if (clipIds) pick = s.clips.map(c => clipIds.has(c.id));
    else {
      pick = s.clips.map(c => !freshFinal(c));
      if (!pick.some(Boolean)) pick = s.clips.map(() => true);
    }
    for (let i = 0; i < s.clips.length; i++) {
      if (!pick[i]) continue;
      let j = i;
      while (j + 1 < s.clips.length && pick[j + 1]) j++;
      const clips = s.clips.slice(i, j + 1);
      const before = i > 0 ? s.clips[i - 1] : null, after = j + 1 < s.clips.length ? s.clips[j + 1] : null;
      units.push({ clips, start: clips[0].start, end: M.clipEnd(clips[clips.length - 1]),
                   final: clips.every(freshFinal), stale: clips.some(isStale),
                   contextBefore: contextOf(before, "before"), contextAfter: contextOf(after, "after") });
      i = j;
    }
  }
  return units;
}

// ---------------------------------------------------------------- dialog

export async function openRenderDialog(app, opts = {}) {
  if (!P()) return;
  const gen = await ensureGenSettings();
  const list = renderUnits(opts.clipIds || null);
  if (!list.length) {
    toast(opts.clipIds ? "Final renders work on plain video clips on the main video track" : "Nothing to render: the main video track has no plain video clips", "warn");
    return;
  }
  const prefs = (() => { try { return JSON.parse(localStorage.getItem("ve_render") || "{}"); } catch (_) { return {}; } })();
  const fmt = (t) => `${t.toFixed(1)}s`;
  const rows = list.map((s, i) => {
    const box = el("input", { type: "checkbox", checked: !s.final || !!opts.clipIds });
    const names = s.clips.length === 1 ? s.clips[0].name : `${s.clips[0].name} … ${s.clips[s.clips.length - 1].name}`;
    const joins = [s.contextBefore ? "continues out of the final before it" : "", s.contextAfter ? "runs into the final after it" : ""].filter(Boolean);
    const note = el("span.dim.small", {}, (s.final ? " · rendered" : s.stale ? " · final is out of date" : "") + (joins.length ? ` · ${joins.join(", ")}` : ""));
    return { s, box, row: el("label.rrow", {}, box, el("span", {}, `${fmt(s.start)}–${fmt(s.end)} · ${s.clips.length} clip${s.clips.length > 1 ? "s" : ""} · ${names}`), note) };
  });
  // refine at twice the draft size (one-phase drafts), or at the draft size when the drafts already had a phase 2
  const base = gen ? [gen.width, gen.height] : [M.mediaOf(list[0].clips[0])?.width || 768, M.mediaOf(list[0].clips[0])?.height || 320];
  const k = gen && gen.phases > 1 ? 1 : 2;
  const wIn = el("input", { type: "number", min: 64, step: 32, value: prefs.width || base[0] * k, style: { width: "90px" } });
  const hIn = el("input", { type: "number", min: 64, step: 32, value: prefs.height || base[1] * k, style: { width: "90px" } });
  const strength = el("input", { type: "number", min: 0.05, max: 1, step: 0.05, value: prefs.strength ?? "", placeholder: "clip's", style: { width: "70px" } });
  const steps = el("input", { type: "number", min: 1, max: 20, step: 1, value: prefs.steps ?? "", placeholder: "clip's", style: { width: "70px" } });
  const vae = el("input", { type: "checkbox", checked: prefs.vaeX2 !== false });
  const keepLoras = el("input", { type: "checkbox", checked: !!prefs.keepLoras });
  // phase 2's refiner: WanGP's Turbo (H3 Original 2 Phases) or Open-H3 Regenerate 2K; "" follows the clips' settings
  const refiner = el("select", {},
    el("option", { value: "" }, "As the clips"),
    el("option", { value: "turbo" }, "Turbo (H3 Original 2 Phases)"),
    el("option", { value: "regenerate" }, "Open-H3 Regenerate 2K"));
  refiner.value = prefs.refiner || "";
  const windowIn = el("input", { type: "number", min: 3, max: 20, step: 1, value: prefs.window || 10, style: { width: "60px" } });
  const prompt = el("textarea.rgprompt", { rows: 4, placeholder: "Leave empty to use the prompt of each stretch's first clip" });
  const note = el("div.dim.small");
  const error = el("div.warn");
  const field = (label, ...children) => el("div.rgfield", {}, el("label.rglabel", {}, label), el("div.rgctl", {}, ...children));
  const body = el("div.rgbody", {},
    el("div", { style: { marginBottom: "8px" } }, "Refine each continuous stretch of the main track as one piece, at the final size, with the same phase 2 as your clips (Turbo or Open-H3 Regenerate 2K, noise level and steps). Each clip gets a Final take; its draft is kept. Next to a clip that already has a final, the render re-uses that final's frames at the join, so the two flow into each other."),
    field(opts.clipIds ? "Clips" : "Stretches", ...rows.map(r => r.row)),
    field("Refine at", el("div", { style: { display: "flex", gap: "6px", alignItems: "center" } }, wIn, el("span", {}, "×"), hIn),
      el("label.rrow", {}, vae, el("span", {}, "Decode with the H3 VAE ×2")), note),
    field("Phase 2", el("div", { style: { display: "flex", gap: "10px", alignItems: "center", marginBottom: "6px" } },
      el("span.dim", {}, "refiner"), refiner),
      el("div", { style: { display: "flex", gap: "10px", alignItems: "center" } },
      el("span.dim", {}, "noise level start"), strength, el("span.dim", {}, "steps"), steps, el("span.dim", {}, "window (s)"), windowIn),
      el("label.rrow", {}, keepLoras, el("span", {}, "Keep the clips' LoRAs in the refine (otherwise only RefMods, references and the Turbo LoRA)"))),
    field("Prompt", prompt),
    error);
  const m = modal({ title: "Render final", body, buttons: ["spacer", { label: "Cancel" }, { label: "Queue in WanGP", primary: true, id: "btnRenderGo", action: () => { submit(); return false; } }] });
  m.box.classList.add("wide");
  const go = m.box.querySelector("#btnRenderGo");
  const request = (s) => ({
    project: P().name, size: [parseInt(wIn.value, 10), parseInt(hIn.value, 10)], vaeX2: vae.checked,
    strength: strength.value === "" ? null : parseFloat(strength.value), steps: steps.value === "" ? null : parseInt(steps.value, 10),
    prompt: prompt.value.trim(), keepLoras: keepLoras.checked, refiner: refiner.value || null, clips: s.clips.map(c => ({ clipId: c.id, ...draftTake(c) })),
    contextBefore: s.contextBefore, contextAfter: s.contextAfter, window: parseFloat(windowIn.value) || 10,
    settingsFrom: (s.clips.find(c => M.mediaOf(c)?.has_metadata) || s.clips[0]).mediaId,
  });
  const refresh = debounce(async () => {
    error.textContent = "";
    const first = rows.find(r => r.box.checked);
    if (!first) { note.textContent = "Pick at least one stretch."; go.disabled = true; return; }
    try {
      const info = await api("api/render/prepare", { method: "POST", body: request(first.s) });
      const longest = rows.filter(r => r.box.checked).reduce((a, r) => Math.max(a, r.s.end - r.s.start), 0);
      note.textContent = `${longest > (parseFloat(windowIn.value) || 10) ? `Longer stretches are refined in overlapping ${windowIn.value}s windows, blended at every step. ` : ""}Phase 1 size ${info.phase1[0]} × ${info.phase1[1]} (the drafts are scaled to it), refined at ${info.size[0]} × ${info.size[1]}, output ${info.output[0]} × ${info.output[1]}. ${info.model}; noise ${info.strength}, ${info.steps} steps${info.loras.length ? `; the clips' LoRAs: ${info.loras.join(", ")}${keepLoras.checked ? " (kept)" : " (left out)"}` : ""}.`;
      const regen = info.refiner === "regenerate";
      strength.disabled = steps.disabled = regen;
      strength.title = steps.title = regen ? "Open-H3 Regenerate uses its own fixed schedule (0.909, 3 steps)" : "";
      if (!strength.value || regen) strength.placeholder = String(info.strength);
      if (!steps.value || regen) steps.placeholder = String(info.steps);
      refiner.options[2].disabled = !info.regenAvailable;
      refiner.options[0].textContent = `As the clips (${regen ? "Regenerate 2K" : "Turbo"})`;
      if (regen) note.textContent += " Phase 2 uses Open-H3 Regenerate 2K (its own schedule, silent audio conditioning); the drafts' soundtrack is kept.";
      go.disabled = !info.available || !info.h3?.installed;
      if (!info.available) error.textContent = info.reason;
      else if (!info.h3?.installed) error.textContent = "The editor's H3 add-on isn't active in WanGP (restart WanGP).";
    } catch (e) { error.textContent = e.message; go.disabled = true; }
  }, 250);
  for (const c of [wIn, hIn, vae, keepLoras, refiner, strength, steps, windowIn, ...rows.map(r => r.box)]) c.addEventListener("change", refresh);
  async function submit() {
    const chosen = rows.filter(r => r.box.checked);
    if (!chosen.length) return;
    try { localStorage.setItem("ve_render", JSON.stringify({ width: +wIn.value, height: +hIn.value, vaeX2: vae.checked, strength: strength.value === "" ? null : +strength.value, steps: steps.value === "" ? null : +steps.value, keepLoras: keepLoras.checked, refiner: refiner.value, window: parseFloat(windowIn.value) || 10 })); } catch (_) { /* ignore */ }
    go.disabled = true;
    let queued = 0;
    for (const r of chosen) {
      try { await api("api/render/submit", { method: "POST", body: request(r.s) }); queued++; }
      catch (e) { error.textContent = `${fmt(r.s.start)}–${fmt(r.s.end)}: ${e.message}`; }
    }
    if (queued) { toast(`${queued} final render${queued > 1 ? "s" : ""} queued in WanGP`); app.regen.poll(); m.close(); }
    else go.disabled = false;
  }
  refresh();
}

// ---------------------------------------------------------------- generation size in the project inspector

// WanGP's resolution groups: [name, the group's pixel cap, its 16:9 size, WanGP's own sizes by shape] (shared/resolutions.py).
// A shape WanGP lists in the group is used as it is. For the others: the largest size of exactly that shape on the grid
// within the group's cap (2.40:1 → 768 × 320, 1536 × 640, 1920 × 800…), unless that falls well short of the group (under
// 70% of its 16:9 size), then the closest size within the cap.
export const GEN_BUDGETS = [
  ["320p", 448 * 448, [576, 320], { "16:9": [576, 320], "1:1": [448, 448] }],
  ["384p", 512 * 512, [672, 384], { "16:9": [672, 384], "1:1": [512, 512] }],
  ["480p", 832 * 624, [832, 480], { "16:9": [832, 480], "4:3": [832, 624], "1:1": [720, 720] }],
  ["540p", 960 * 544, [960, 544], { "16:9": [960, 544] }],
  ["720p", 1024 * 1024, [1280, 720], { "16:9": [1280, 720], "4:3": [1104, 832], "1:1": [1024, 1024], "21:9": [1280, 544] }],
  // H3's native 768p keeps the short side at 768 whatever the shape
  ["768p (H3 native)", 1856 * 768, [1344, 768], { "16:9": [1344, 768], "4:3": [1024, 768], "1:1": [768, 768], "3:2": [1152, 768], "21:9": [1824, 768], "2.40:1": [1856, 768] }],
  ["1080p", 1920 * 1088, [1920, 1088], { "16:9": [1920, 1088], "1:1": [1440, 1440], "3:2": [1536, 1024], "21:9": [1920, 832] }],
  ["1440p", 2560 * 1440, [2560, 1440], { "16:9": [2560, 1440], "4:3": [1920, 1440], "1:1": [1920, 1920], "3:2": [2160, 1440], "21:9": [2688, 1152] }]];
export const GEN_SHAPES = [["16:9", 16 / 9], ["4:3", 4 / 3], ["1:1", 1], ["3:2", 3 / 2], ["21:9", 64 / 27], ["2.40:1", 2.4]];
const GRID = 32;
// the named shape closest to a ratio (within 3%): 2.40:1 and 21:9 are only 1.3% apart, so the nearest one wins
export function shapeOf(ratio) {
  let best = null;
  for (const shape of GEN_SHAPES) {
    const d = Math.abs(Math.log(ratio / shape[1]));
    if (d < 0.03 && (!best || d < best.d)) best = { shape, d };
  }
  return best ? best.shape : undefined;
}
// as WanGP fits a size to H3's 32-pixel blocks: each side rounded down
const toGrid = ([w, h]) => [Math.max(GRID, Math.floor(w / GRID) * GRID), Math.max(GRID, Math.floor(h / GRID) * GRID)];

// The size for a shape in one of WanGP's groups (landscape).
export function presetSize(budgetName, shape) {
  const b = GEN_BUDGETS.find(x => x[0] === budgetName);
  const listed = b[3][shape];
  if (listed) return toGrid(listed);
  const ratio = GEN_SHAPES.find(x => x[0] === shape)[1];
  const floor = 0.7 * b[2][0] * b[2][1];
  let exact = null;
  for (let h = GRID; h * h * ratio <= b[1]; h += GRID) {
    const w = Math.round(ratio * h / GRID) * GRID;
    if (Math.abs(w / h / ratio - 1) < 0.001 && w * h <= b[1] && w * h >= floor) exact = [w, h];
  }
  return exact || sizeFor(ratio, b[1]);
}

// The size (multiples of 32) closest to a shape at a pixel budget: the shape matters most, then staying near the budget.
export function sizeFor(ratio, pixels) {
  let best = null;
  const h0 = Math.sqrt(pixels / ratio);
  for (let h = Math.max(GRID, Math.floor(h0 / GRID - 3) * GRID); h <= h0 + 4 * GRID; h += GRID) {
    for (const w of [Math.floor(ratio * h / GRID) * GRID, Math.ceil(ratio * h / GRID) * GRID]) {
      if (w < GRID || w * h > pixels * 1.005) continue;
      const cost = Math.abs(Math.log(w / h / ratio)) + 0.5 * Math.abs(Math.log(w * h / pixels));
      if (!best || cost < best.cost) best = { w, h, cost };
    }
  }
  return best ? [best.w, best.h] : [GRID * Math.round(ratio * h0 / GRID), GRID * Math.round(h0 / GRID)];
}

// The project's generation size: width × height (WanGP's sizes and shapes as presets), passes and the VAE ×2. Shown on
// the Generate page. onChange() after each change. It keeps itself up to date (undo, another copy of it) while shown.
export function genSizeNode({ onChange = () => {}, app = null } = {}) {
  const g = () => P().settings.gen || { width: 768, height: 320, phases: 1, vaeX2: false };
  const change = (label, fn) => { M.edit(label, () => { const v = { ...g() }; fn(v); P().settings.gen = v; }); bus.emit("settings"); onChange(); };
  const snap = (v) => Math.max(64, Math.round(v / GRID) * GRID);
  const w = el("input", { type: "number", min: 64, step: GRID, style: { width: "80px" } });
  const h = el("input", { type: "number", min: 64, step: GRID, style: { width: "80px" } });
  w.onchange = () => change("Generation size", (v) => {
    const nw = snap(+w.value);
    if (v.lockAspect && v.width) v.height = snap(v.height * nw / v.width);
    v.width = nw;
  });
  h.onchange = () => change("Generation size", (v) => {
    const nh = snap(+h.value);
    if (v.lockAspect && v.height) v.width = snap(v.width * nh / v.height);
    v.height = nh;
  });
  const lock = el("input", { type: "checkbox", onchange: (e) => change("Lock generation aspect ratio", (v) => { v.lockAspect = e.target.checked; }) });
  const flip = el("button.small", { title: "Swap width and height (portrait ↔ landscape)", onclick: () => change("Flip generation size", (v) => { [v.width, v.height] = [v.height, v.width]; }) }, "⇄ Flip");
  // the budget nearest the current size
  const budget = el("select", { title: "WanGP's pixel budget for the shapes below" },
    GEN_BUDGETS.map(([name, cap]) => el("option", { value: name }, `${name} (up to ${(cap / 1e6).toFixed(2)} MP)`)));
  budget.onchange = () => {
    // the same shape at the new budget
    const cur = g();
    if (!cur.width || !cur.height) return;
    const r = Math.max(cur.width, cur.height) / Math.min(cur.width, cur.height);
    const named = shapeOf(r);
    let [nw, nh] = named ? presetSize(budget.value, named[0]) : sizeFor(r, GEN_BUDGETS.find(b => b[0] === budget.value)[1]);
    if (cur.height > cur.width) [nw, nh] = [nh, nw];
    change("Generation size", (v) => { v.width = nw; v.height = nh; });
  };
  const shapes = el("div.btnrow", { style: { flexWrap: "wrap" } }, GEN_SHAPES.map(([label, ratio]) => el("button.small", {
    title: `${label} in the chosen group (WanGP's own size when it lists one)`,
    onclick: () => {
      let [nw, nh] = presetSize(budget.value, label);
      const cur = g();
      if (cur.height > cur.width && ratio !== 1) [nw, nh] = [nh, nw];   // keep a portrait size portrait
      change("Generation size", (v) => { v.width = nw; v.height = nh; });
    } }, label)));
  const aspect = el("span.dim");
  const phases = el("select", { onchange: (e) => change("Generation passes", (v) => { v.phases = +e.target.value; }) },
    el("option", { value: 1 }, "One phase (fast drafts)"), el("option", { value: 2 }, "Two phases"));
  const vae = el("input", { type: "checkbox", onchange: (e) => change("Generation VAE ×2", (v) => { v.vaeX2 = e.target.checked; }) });
  const pickBudget = () => {
    const v = g(), px = (v.width || 768) * (v.height || 320);
    // the smallest group the size fits in, as WanGP groups sizes
    const lw = Math.max(v.width || 0, v.height || 0), lh = Math.min(v.width || 0, v.height || 0);
    const hit = GEN_BUDGETS.find(b => GEN_SHAPES.some(([shape]) => { const [pw, ph] = presetSize(b[0], shape); return pw === lw && ph === lh; }));
    budget.value = (hit || GEN_BUDGETS.find(b => px <= b[1] * 1.005) || GEN_BUDGETS[GEN_BUDGETS.length - 1])[0];
  };
  const sync = () => {
    if (!P()) return;
    const v = g();
    if (document.activeElement !== w) w.value = v.width ?? "";
    if (document.activeElement !== h) h.value = v.height ?? "";
    lock.checked = !!v.lockAspect;
    phases.value = String(v.phases === 2 ? 2 : 1);
    vae.checked = !!v.vaeX2;
    if (document.activeElement !== budget) pickBudget();
    const r = v.width / v.height;
    const named = shapeOf(Math.max(r, 1 / r));
    aspect.textContent = v.width && v.height ? `${named ? named[0] : `${Math.max(r, 1 / r).toFixed(2)}:1`}${r < 1 && named?.[0] !== "1:1" ? " portrait" : ""} · ${(v.width * v.height / 1e6).toFixed(2)} MP${v.vaeX2 ? ` · out ${v.width * 2} × ${v.height * 2}` : ""}` : "";
  };
  const reset = el("button.small", { title: "Take the size and passes from the first WanGP clip on the timeline", onclick: async () => { M.edit("Generation size", () => { delete P().settings.gen; }); await ensureGenSettings(); bus.emit("settings"); onChange(); } }, "From the first clip");
  const node = el("div.gen-size", {},
    el("div.dim.small", { style: { marginBottom: "6px" } }, "The size every generation in this project runs at (extend, prepend, bridges, new shots…). Keep it the same across a project so joins stay latent grade and stretches can be rendered final together."),
    el("div.field.wide", {}, el("label", {}, "Size"), el("div", { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } }, w, el("span", {}, "×"), h, flip)),
    el("div.field.wide", {}, el("label", {}, ""), aspect),
    el("label.rrow", {}, lock, el("span", {}, "Lock the aspect ratio (changing one side changes the other)")),
    el("div.field.wide", {}, el("label", {}, "Presets"), el("div", { style: { display: "flex", flexDirection: "column", gap: "6px", flex: "1" } }, budget, shapes)),
    el("div.field.wide", {}, el("label", {}, "Passes"), phases),
    el("label.rrow", {}, vae, el("span", {}, "Decode drafts with the H3 VAE ×2")),
    el("div.btnrow", {}, reset, app ? el("button.small", { title: "Refine draft stretches at twice the size, as Final takes", onclick: () => openRenderDialog(app) }, "Render final…") : null));
  pickBudget();
  sync();
  // kept up to date while it's on the page (an undo, or the size changed elsewhere)
  const offs = [];
  const watch = () => { if (!node.isConnected && node.dataset.shown) { offs.forEach(f => f()); return; } if (node.isConnected) node.dataset.shown = "1"; sync(); };
  offs.push(bus.on("settings", watch), bus.on("project", watch));
  return node;
}

// The Inspector's line about it: the size is set on the Generate page now.
export function genSection(inspector) {
  const v = P().settings.gen;
  inspector.section("Generation",
    el("div.dim", { style: { fontSize: "12px", marginBottom: "6px" } }, v ? `Generations run at ${genLabel(v)}${v.vaeX2 ? ` (out ${v.width * 2} × ${v.height * 2})` : ""}.` : "Generations take their size from the first WanGP clip, until one is set."),
    el("div.btnrow", {},
      el("button.small", { title: "The generation size, presets and passes are on the Generate page", onclick: () => inspector.app.setPage("generate") }, "Generation settings…"),
      el("button.small.primary", { onclick: () => openRenderDialog(inspector.app) }, "Render final…")));
}
