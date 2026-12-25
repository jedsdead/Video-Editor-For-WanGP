// Timeline generations: extend a clip, prepend to one, bridge two, replace a clip between its neighbours, fill a gap
// or loop the end back to the start. The neighbouring clips' frames are pinned into the generation as fixed context
// (latent grade when WanGP saved their latents, otherwise re-encoded from the file) and trimmed off the result, so the
// new clip continues out of / runs into them. Results come back as clips (or takes) placed by RegenJobs.applyCompose.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, modal, toast, clamp, debounce, timecode } from "./util.js";
import { ensureGenSettings, genLabel, genOutput, genSizeNode } from "./finalrender.js";
import { ImagePick, RefsField, AudioRefsField } from "./imagepick.js";
import { SettingsSource } from "./genpresets.js";
import { RefModsField } from "./refmodspick.js";
import { CastPicker } from "./cast.js";
import { EnhanceButton } from "./promptenhance.js";

const PREFS = "ve_gen_prefs";
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS) || "{}"); } catch (_) { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS, JSON.stringify({ ...loadPrefs(), ...p })); } catch (_) { /* storage blocked */ } };

// The sound switches, written into the prompt: an H3 prompt's own sections are rewritten where it has them, otherwise
// a line is added at the end.
const JOIN_CHECKS_OFF = true;

export function applySound(prompt, o = {}) {
  let p = String(prompt || "");
  const section = (tag, text) => {
    const re = new RegExp(`(<${tag}>)([\\s\\S]*?)(</${tag}>)`, "i");
    if (re.test(p)) { p = p.replace(re, `$1\n${text}\n$3`); return true; }
    return false;
  };
  const lines = [];
  if (o.ambience) {
    section("non_diegetic_music", "N/A");
    if (!section("overall_soundscape", "Only quiet, steady room tone. No music, no voices, no sound effects.")) lines.push("Sound: only quiet room tone; no music, no voices, no sound effects.");
    if (/<d>/i.test(p)) lines.push("Nobody speaks; any lines above are not spoken.");
  } else {
    if (o.noMusic) {
      const had = section("non_diegetic_music", "N/A");
      const m = /<overall_soundscape>([\s\S]*?)<\/overall_soundscape>/i.exec(p);
      if (m && /music|song|score|melod/i.test(m[1])) {
        // the soundscape's sentences that mention music go; the rest stay
        const kept = (m[1].trim().match(/[^.!?]+[.!?]*/g) || []).map(x => x.trim()).filter(Boolean).filter(x => !/music|song|score|melod/i.test(x));
        section("overall_soundscape", `${kept.join(" ")}${kept.length ? " " : ""}No music.`);
      }
      else if (!had) lines.push("No music.");
    }
    if (o.noSpeech) lines.push("Nobody speaks: no dialogue, no voices.");
    if (o.noFx) {
      const m = /<overall_soundscape>([\s\S]*?)<\/overall_soundscape>/i.exec(p);
      if (m) section("overall_soundscape", `${m[1].trim()} Only ambience and voices: no sound effects.`);
      else lines.push("No sound effects: only ambience and voices.");
    }
  }
  return lines.length ? `${p.trimEnd()}\n${lines.join(" ")}` : p;
}

export const MODE_LABEL = { new: "New shot", extend: "Extend", prepend: "Prepend", bridge: "Bridge", replace: "Replace", fill: "Fill gap", loop: "Loop" };

// Which clips a mode pins, from where the user asked. Returns {left, right, anchor, trackId, gap} or a reason.
export function sides(mode, { clipId = null, trackId = null, t = null, targetId = null } = {}) {
  const clip = clipId ? M.getClip(clipId) : null;
  trackId = trackId || clip?.trackId;
  if (!trackId || M.trackKind(trackId) !== "video") return { reason: "Generations work on video tracks" };
  const touch = clip ? M.touchingNeighbours(clip) : {};
  const list = M.clipsOn(trackId).filter(c => !M.isStill(c));
  if (mode === "new") {
    // a shot from nothing, placed where asked (a reroll of one passes the clip as targetId and gets a new take on it)
    const target = targetId ? M.getClip(targetId) : null;
    const at = target ? target.start : Math.max(0, t ?? 0);
    const gap = target ? null : M.gapAt(trackId, at);
    if (!target && !gap) return { reason: "Right-click empty space on a video track" };
    const near = gap ? [gap.prev, gap.next].find(c => c && M.mediaOf(c)?.has_metadata) : M.mediaOf(target)?.has_metadata ? target : null;
    return { left: null, right: null, anchor: target || null, trackId, gap, at, target, near };
  }
  if (mode === "extend") return { left: clip, right: null, anchor: clip, trackId };
  if (mode === "prepend") return { left: null, right: clip, anchor: clip, trackId };
  if (mode === "bridge") return touch.next ? { left: clip, right: touch.next, anchor: clip, trackId } : { reason: "No clip right after this one to bridge into" };
  if (mode === "replace") {
    if (!touch.prev && !touch.next) return { reason: "Replace needs a clip touching this one on at least one side" };
    return { left: touch.prev || null, right: touch.next || null, anchor: clip, trackId, replace: clip };
  }
  if (mode === "fill") {
    const gap = M.gapAt(trackId, t);
    if (!gap || (!gap.prev && !gap.next)) return { reason: "Right-click empty space between clips" };
    return { left: gap.prev, right: gap.next, anchor: gap.prev || gap.next, trackId, gap };
  }
  if (mode === "loop") {
    if (list.length < 1) return { reason: "Nothing on this track to loop" };
    return { left: list[list.length - 1], right: list[0], anchor: list[list.length - 1], trackId };
  }
  return { reason: "Unknown mode" };
}

// Whether a clip can be pinned: plain forward playback of a video file.
export function pinProblem(clip) {
  if (!clip) return null;
  const item = M.mediaOf(clip);
  if (!item || item.kind !== "video") return `${clip.name || "The clip"} isn't a video`;
  if (clip.reverse) return `${clip.name || "The clip"} plays in reverse`;
  if (M.hasSpeedKeys(clip) || Math.abs((clip.speed || 1) - 1) > 1e-6) return `${clip.name || "The clip"} has a speed change`;
  return null;
}

const endSource = (clip) => Math.max(clip.in, clip.out);     // forward clips only (see pinProblem)
const startSource = (clip) => Math.min(clip.in, clip.out);

// preset: {prompt, seconds, blockId, auto} — a block to generate: its prompt and length, and with auto the dialog
// queues itself once it's ready without being shown (it's shown instead if something needs looking at). With auto
// the returned promise gives the job id, or null when it didn't queue.
// opts.page: the Generate page to lay the controls out in (instead of a dialog). Interactive generations open there
// unless opts.dialog; block runs (preset.auto) keep to the hidden dialog.
export async function openGenerate(app, mode, where, preset = {}, opts = {}) {
  if (!P()) return null;
  if (!opts.page && !opts.dialog && !preset.auto && app.genPage) {
    const ok = sides(mode, where);
    if (ok.reason) { toast(ok.reason, "warn"); return null; }
    return app.genPage.open(mode, where, preset);
  }
  const s = sides(mode, where);
  if (s.reason) { toast(s.reason, "warn"); return null; }
  const problem = pinProblem(s.left) || pinProblem(s.right);
  if (problem) { toast(`${problem}, so its frames can't be pinned`, "warn"); return null; }
  let resolveAuto = () => {};
  const autoDone = new Promise(r => { resolveAuto = r; });
  const prefs = loadPrefs();
  const leftItem = s.left && M.mediaOf(s.left), rightItem = s.right && M.mediaOf(s.right);
  const replaceItem = s.replace && P().media[M.originalOf(s.replace).mediaId];
  const fresh = mode === "new";
  const settingsItem = fresh ? (s.near ? P().media[M.originalOf(s.near).mediaId] : null) : [replaceItem, leftItem, rightItem].find(i => i && i.has_metadata) || null;
  // the prompt starts from the clip the new footage continues (or replaces)
  const promptClip = s.replace || s.left || s.right;
  const promptRange = fresh ? null : s.replace ? [M.originalOf(s.replace).in, M.originalOf(s.replace).out]
    : s.left ? [Math.max(startSource(s.left), endSource(s.left) - 0.25), endSource(s.left)]
    : [startSource(s.right), startSource(s.right) + 0.25];
  const gapLen = s.gap && Number.isFinite(s.gap.end) ? s.gap.end - s.gap.start : null;
  const roomLen = fresh && s.gap && Number.isFinite(s.gap.end) ? s.gap.end - s.at : null;
  const defaultSeconds = fresh ? (s.target ? M.clipDur(s.target) : roomLen && roomLen > 0.5 && roomLen < 30 ? roomLen : prefs.freshSeconds || 5)
    : s.replace ? M.clipDur(s.replace) : gapLen ?? (prefs.newSeconds || 3);

  await ensureGenSettings();
  const curGen = () => P().settings.gen || null;       // (changed on this page too, so read when used)
  let status = { available: false, reason: "Checking…", current: null, h3: {} };
  try { status = await api("api/regen/status"); } catch (_) { /* shown below */ }

  const radio = (name, value, label, checked, extra = {}) => {
    const input = el("input", { type: "radio", name, value, checked, ...extra });
    return { input, row: el("label.rrow", {}, input, el("span", {}, label)) };
  };
  const what = {
    new: s.target ? `A new take of “${s.target.name}”, generated from scratch with no pinned frames.`
      : `Generate a new shot from scratch and ${P().magnetic && s.trackId === M.primaryId() ? (s.gap?.prev ? "add it after the last clip" : "start the sequence with it") : `place it at ${timecode(s.at, P().fps || 24)}`}. Nothing is pinned, so it doesn't continue from other clips; use Extend, Prepend or Bridge for that.`,
    extend: `Continue “${s.left?.name || "the clip"}” from its last frames.`,
    prepend: `Generate what happens before “${s.right?.name || "the clip"}”, running into its first frames.`,
    bridge: `Generate a new piece between “${s.left?.name}” and “${s.right?.name}”, joining both.`,
    replace: `Regenerate “${s.replace?.name}” so it joins ${s.left && s.right ? "both neighbours" : s.left ? "the clip before it" : "the clip after it"}. The result is a new take of it.`,
    fill: `Fill the ${gapLen != null ? gapLen.toFixed(2) + "s " : ""}gap${s.left && s.right ? " between the two clips, joining both" : s.left ? " after the clip" : " before the clip"}.`,
    loop: `Bridge the end of “${s.left?.name}” back into the start of “${s.right?.name}”, so the sequence can loop.`,
  }[mode];

  const windowSel = el("select", {}, [22, 39, 56].map(f => el("option", { value: f }, `${f} frames`)));
  windowSel.value = String(prefs.window || 22);
  const opt = (v, l) => el("option", { value: v }, l);
  const leaveSel = el("select", {}, opt("motion", "WanGP default: WanGP's own Continue Video, as on its main page"),
    opt("motion_masked", "Motion + masked: motion context, then held by the mask"),
    opt("both", "Masked + keyframes"), opt("masked", "Masked: held exactly inside the run"),
    opt("pinned", "Pinned keyframes (re-rendered, trimmed)"));
  // Motion + masked became the recommended way to leave a clip: a choice saved while plain motion context was the
  // default moves to it once (a deliberate choice made since is kept)
  if (!prefs.leaveModeV2) { if (!prefs.leaveMode || prefs.leaveMode === "motion") prefs.leaveMode = "motion_masked"; }
  leaveSel.value = prefs.leaveMode || (prefs.pinMode === "pinned" ? "pinned" : "motion_masked");
  const arriveSel = el("select", {}, opt("both", "Masked + keyframes: steer toward it, arrive exactly (recommended)"), opt("masked", "Masked: held exactly inside the run"),
    opt("pinned", "Pinned keyframes (re-rendered, trimmed)"));
  arriveSel.value = prefs.arriveMode || "both";
  const modeNote = el("div.dim.small", {}, "WanGP default hands the clip to WanGP as its Source Video and lets it continue it exactly as its main page would: its own sliding-window settings, the prompt's tags and any continuation plugin (Latent Carry, Sliding Window Anchor…). Masked holds the neighbour's frames inside the run with a denoise mask (WanGP's Denoise Control Video), so they are never re-drawn and the join has one rendering. Motion + masked does both: the earlier frames go in as history, the last ones are held. Pinned keyframes are re-drawn by the model and trimmed off.");
  const modeRow = (label, sel) => el("div", { style: { display: "flex", gap: "8px", alignItems: "center", margin: "6px 0 2px" } }, el("span.dim.small", { style: { width: "92px" } }, label), sel);
  const seconds = el("input", { type: "number", min: 0.5, max: fresh || !s.right ? 120 : 19, step: 0.1, value: (+(preset.seconds || defaultSeconds)).toFixed(2), style: { width: "76px" } });
  const lengthNote = el("div.dim.small");
  const pinsBox = el("div.gpins");
  const keepCut = el("input", { type: "checkbox", checked: !!prefs.keepCut });
  const carryAudio = el("input", { type: "checkbox", checked: prefs.carryAudio !== false });
  const crossfade = el("input", { type: "checkbox", checked: prefs.crossfade !== false });
  const splitWindows = el("input", { type: "checkbox", checked: !!prefs.splitWindows });
  const splitRow = el("label.rrow", { style: { marginLeft: "22px" } }, splitWindows, el("span", { title: "Each window becomes its own clip: its own file when the Sliding Window Clips plugin (or the editor's add-on) kept one, else cut from the finished file" }, "One clip per sliding window (cut where the windows meet; uses Sliding Window Clips' files when there are some)"));
  const windowJoin = el("input", { type: "checkbox", checked: prefs.windowJoin !== false });
  const joinRow = el("label.rrow", { style: { marginLeft: "22px" }, title: "Each window takes the previous one's last frames as motion context and holds its final 18 frames (and their sound) inside the new window with the denoise mask, so the seam falls inside one rendering. Uses an overlap of at least 35 frames and discards each window's last 4." },
    windowJoin, el("span", {}, "Join the windows as Motion + masked (seamless)"));
  // Sliding windows: on when the length needs more than one window, and also when the prompt sets its own windows
  // ([/duration=...] blocks override the length here), so tick it for those
  const slidingAllowed = !s.right;   // a run arriving on a clip must fit one window
  const sliding = el("input", { type: "checkbox", checked: !!prefs.sliding });
  let slidingTouched = false;
  const slidingOpts = el("div", {}, splitRow, joinRow);
  const slidingRow = el("div", { style: { display: slidingAllowed ? "" : "none" } },
    el("label.rrow", { title: "Run in WanGP's sliding windows. Needed when the prompt sets its own windows with [/duration=...]: the length here is then only a starting point." },
      sliding, el("span", {}, "Sliding windows (several windows, or windows set in the prompt)")), slidingOpts);
  const syncSliding = () => { slidingOpts.style.display = sliding.checked ? "" : "none"; };
  sliding.addEventListener("change", () => { slidingTouched = true; syncSliding(); prepare(); });
  syncSliding();
  const joinMatch = el("input", { type: "checkbox", checked: (prefs.joinMatch ?? prefs.levelLock) !== false });
  // where the settings come from: the clip's own, the Media Generator's now, or a preset (remembered across windows)
  // a block from a Showrunner shot carries the settings Showrunner would make it with
  const shotSettings = preset.shotSettings && preset.shotSettings.model_type ? preset.shotSettings : null;
  const source = new SettingsSource({ status, clipLabel: shotSettings ? "The shot's settings (Showrunner)" : settingsItem ? (fresh ? `The same settings as “${s.near.name}”` : "The clip's settings") : null,
    clipDefault: shotSettings ? true : !fresh && !prefs.useCurrent, clipNote: shotSettings ? "The settings Showrunner gave this shot: its template, model, size and flags." : null, prefer: shotSettings ? "clip" : null, onChange: () => prepare() });
  const useInline = () => !!shotSettings && source.value.clip;
  const useClip = () => source.value.clip && !!settingsItem && !shotSettings;
  const modelNote = el("div.dim.small");
  const sizeSel = el("select", {}, el("option", { value: "project" }, "The project's generation size"), el("option", { value: "clip" }, "The settings' own size"));
  sizeSel.value = prefs.size !== "clip" ? "project" : "clip";
  const sizeNote = el("div.dim.small");
  // the project's size, presets and passes, set here (every generation in the project uses them)
  const genBox = genSizeNode({ app, onChange: () => { syncSize(); prepare(); } });
  const genWrap = opts.page ? el("div", {}, genBox) : el("details.gen-size-more", {}, el("summary", {}, "Change the project's generation size…"), genBox);
  const syncSize = () => {
    const g = curGen();
    sizeSel.options[0].textContent = g ? `The project's size: ${genLabel(g)}` : "The project's size (not set yet)";
    genWrap.hidden = sizeSel.value !== "project";
    updateSizeNote();
  };
  const updateSizeNote = () => {
    const out = sizeSel.value === "project" ? genOutput(curGen()) : null;
    const nb = [s.left, s.right].filter(Boolean).map(c => M.mediaOf(c)).filter(Boolean);
    const odd = out && nb.some(i => i.width && (i.width !== out[0] || i.height !== out[1]));
    sizeNote.textContent = odd ? "The clips it joins are a different size, so their frames are pinned from pixels and this stretch can't be rendered final together with them." : "";
  };
  const seedSel = el("select", {}, el("option", { value: "new" }, "New random seed"), el("option", { value: "same" }, "Same seed as the clip"), el("option", { value: "custom" }, "Custom seed…"));
  seedSel.value = prefs.seed === "custom" ? "custom" : "new";
  const seedInput = el("input", { type: "number", min: 0, step: 1, style: { width: "130px" }, value: prefs.customSeed || "" });
  // Start / end images: the run's first and last frames, where nothing is pinned on that side (a new shot takes both,
  // an extension can end on a picture, a prepend can start from one)
  const wantStart = !s.left, wantEnd = !s.right;
  const startPick = wantStart ? new ImagePick(app, "start", { onChange: () => imagesNote() }) : null;
  const endPick = wantEnd ? new ImagePick(app, "end", { onChange: () => imagesNote() }) : null;
  if (preset.startImage && startPick) startPick.setRef(preset.startImage);
  if (preset.endImage && endPick) endPick.setRef(preset.endImage);
  const imagesNoteEl = el("div.dim.small");
  // reference images (WanGP's image_refs): the settings' own, or a list made here
  const refsField = new RefsField(app, { onChange: () => refresh() });
  const audioField = new AudioRefsField(app, { onChange: () => refresh() });
  // RefMods: the settings' own until changed here; a block's (sent from Refmods Studio) or the ones Studio armed replace them
  const refmodsField = new RefModsField(app, { onChange: () => prepare() });
  const armed = preset.refmods ?? app.armedRefmods ?? null;
  if (armed) refmodsField.setRows(armed, preset.refmods ? preset.refmodOptions : app.armedRefmodOptions);
  // a block's own reference pictures and voice samples (sent with it from Refmods Studio's Prompt Builder)
  if (preset.refs?.length) { refsField.items = preset.refs.map(r => ({ ...r })); refsField.edited = true; refsField.render(); }
  if (preset.audio?.length) { audioField.items = preset.audio.map(a => ({ ...a })); audioField.mode = preset.audioMode || "reference"; audioField.edited = true; audioField.render(); }
  // RefMods a block's cast gave it keep the member they came from (so the Cast picker can swap them)
  for (const i of refmodsField.items) if (i.row?.cast) { i.cast = i.row.cast; delete i.row.cast; }
  let refmodsRow = null;
  let audioRow = null;
  let refsRow = null;
  const imagesNote = () => {
    const caps = info?.capabilities || {};
    const lines = [];
    if (startPick && !caps.start) lines.push("This model can't start from an image.");
    if (endPick && !caps.end) lines.push("This model can't end on an image.");
    const using = (startPick?.value && caps.start) || (endPick?.value && caps.end);
    if (using) lines.push("The images count as the generation's own pictures in the prompt: the start image is <Picture 1> and the end image comes next; RefMod pictures move up after them.");
    if (endPick?.value && caps.end && sliding.checked) lines.push("With sliding windows the end image steers every window and the last one lands on it.");
    imagesNoteEl.textContent = lines.join(" ");
    refresh();
  };
  const imagesField = (startPick || endPick) ? (() => {
    const row = (label, pick) => el("div.imgpick-line", {}, el("span.dim.small", { style: { width: "42px" } }, label), pick.node);
    return el("div", {}, startPick ? row("Start", startPick) : null, endPick ? row("End", endPick) : null, imagesNoteEl);
  })() : null;
  const promptBox = el("textarea.rgprompt", { rows: 10, spellcheck: false });
  // the cast in this shot: their pictures, voices and RefMods go first in the fields
  const castPick = new CastPicker({ refsField, audioField, refmodsField, prompt: promptBox,
    offsets: () => ({ pictureOffset: pictures().filter(p => p.kind !== "ref").length }), onChange: () => { refresh(); prepare(); } });
  if (preset.cast?.length) { castPick.locked = !!preset.castLocked; castPick.set(preset.cast); }
  // regenerating a clip: who was in it (its pictures, voice and RefMods come with it from the clip, in their order)
  else if (mode === "replace" && s.replace?.cast?.length) { castPick.locked = true; castPick.set(s.replace.cast); }
  // the Generate page's live parts (the dialog shows the checks too)
  const stripNode = el("div.gp-strip");
  const insertRow = el("div.gp-insert");
  const checksRow = el("div.gp-checks");
  const sentList = el("div.gp-sent");
  const enhance = new EnhanceButton(promptBox, () => ({ modelType: info?.model?.type, preset: source.value.preset, inline: useInline() ? shotSettings : null, seconds: info?.lengths?.newSeconds ?? (parseFloat(seconds.value) || 0),
    // what the run will show the model: its pictures (start / end images, references) and RefMods
    // (the fields show the settings' own until changed, so what they list is what the run sends)
    refImages: info?.capabilities?.refs === false ? [] : refsField.items.filter(r => !r.missing).map(r => r.mediaId ? { mediaId: r.mediaId, t: r.t || 0, name: r.name } : { path: r.path, name: r.name }),
    startImage: startPick && !startPick.disabled && info?.capabilities?.start ? startPick.ref : null,
    endImage: endPick && !endPick.disabled && info?.capabilities?.end ? endPick.ref : null,
    refmods: refmodsField.items.filter(i => i.on && i.strength > 0).map(i => i.row) }));
  // the pictures the run sends, in WanGP's numbering: the start image, then the end image, then the reference pictures
  function pictures() {
    const caps = info?.capabilities || {};
    const list = [];
    if (startPick?.value && caps.start && !startPick.disabled) list.push({ name: "start image", kind: "start" });
    if (endPick?.value && caps.end && !endPick.disabled) list.push({ name: "end image", kind: "end" });
    for (const r of refsField.items) list.push({ name: r.name, kind: "ref" });
    return list;
  }
  const audios = () => audioField.mode === "soundtrack" ? [] : (audioField.items || []);
  const tagsIn = (re) => new Set([...promptBox.value.matchAll(re)].map(x => +x[1]));
  var built = false;    // (var: refresh can be asked for before the controls below exist)
  function refresh() { if (!built) return; renderChecks(); renderSent(); renderInsert(); renderStrip(); }
  function renderChecks() {
    checksRow.innerHTML = "";
    if (!info) return;
    const ok = (t) => el("span.gp-ok", {}, `✓ ${t}`), bad = (t) => el("span.gp-bad", {}, `! ${t}`), note = (t) => el("span.gp-note", {}, t);
    const pics = pictures(), used = tagsIn(/<Picture\s+(\d+)>/gi), aud = audios(), aused = tagsIn(/<Audio\s+(\d+)>/gi);
    const mods = info.refmodsArmed || [];
    const out = [];
    const over = [...used].filter(n => n > pics.length).sort((a, b) => a - b);
    // RefMods bring pictures of their own, numbered after these, so a higher number can be one of theirs
    if (over.length && !mods.length) out.push(bad(`<Picture ${over[0]}> is in the prompt, but ${pics.length ? `only ${pics.length} picture${pics.length > 1 ? "s are" : " is"}` : "no pictures are"} sent`));
    const unused = pics.map((p, i) => i + 1).filter(n => pics[n - 1].kind === "ref" && !used.has(n));
    if (unused.length) out.push(bad(`${unused.map(n => `<Picture ${n}>`).join(", ")} (${unused.map(n => pics[n - 1].name).join(", ")}) ${unused.length > 1 ? "aren't" : "isn't"} named in the prompt`));
    else if (pics.some(p => p.kind === "ref")) out.push(ok("every reference used"));
    const aover = [...aused].filter(n => n > aud.length);
    if (aover.length && !mods.length) out.push(bad(`<Audio ${aover[0]}> is in the prompt, but ${aud.length ? `only ${aud.length} audio sample${aud.length > 1 ? "s are" : " is"}` : "no audio samples are"} sent`));
    const aunused = aud.map((a, i) => i + 1).filter(n => !aused.has(n));
    if (aunused.length) out.push(bad(`${aunused.map(n => `<Audio ${n}>`).join(", ")} ${aunused.length > 1 ? "aren't" : "isn't"} named in the prompt`));
    const w = info.windows || 1;
    out.push(w > 1 ? note(`${w} sliding windows`) : ok(`fits one window (${(info.lengths?.totalSeconds || 0).toFixed(1)} s)`));
    if (mods.length) out.push(note(`RefMods on: ${mods.join(", ")}`));
    checksRow.append(...out);
  }
  function renderSent() {
    sentList.innerHTML = "";
    if (!info) { sentList.append(el("div.dim.small", {}, error.textContent ? "Nothing yet: see the message under the prompt." : "Working it out…")); return; }
    const row = (k, ...v) => el("div.gp-sentrow", {}, el("span.gp-k", {}, k), el("span.gp-v", {}, ...v));
    const rows = [row("Model", info.model.name), row("Settings", source.label)];
    const L = info.lengths || {};
    const pinned = (place) => (info.pins || []).filter(p => p.place === place && p.kind !== "history").reduce((a, p) => a + p.frames, 0);
    if (info.native) rows.push(row("Source video", `${s.left?.name || "the clip"}: WanGP continues it (${info.native.overlap} frames overlap)`));
    if (pinned("before")) rows.push(row("Held before", `${pinned("before")} frames of ${s.left?.name || "the previous clip"}`));
    if (pinned("after")) rows.push(row("Held after", `${pinned("after")} frames of ${s.right?.name || "the next clip"}`));
    rows.push(row("Length", `${(L.totalSeconds || 0).toFixed(2)} s, ${(info.windows || 1) > 1 ? `${info.windows} sliding windows` : "one window"}`));
    pictures().forEach((p, i) => rows.push(row(i ? "" : "Pictures", el("span.gp-tag", {}, `<Picture ${i + 1}>`), ` ${p.name}`)));
    if (audioField.mode === "soundtrack" && (audioField.items || []).length) rows.push(row("Soundtrack", audioField.items[0].name));
    audios().forEach((a, i) => rows.push(row(i ? "" : "Audio", el("span.gp-tag.au", {}, `<Audio ${i + 1}>`), ` ${a.name}`)));
    if ((info.refmodsArmed || []).length) rows.push(row("RefMods", info.refmodsArmed.join(", ")));
    rows.push(row("Size", sizeSel.selectedOptions[0]?.textContent || ""), row("Seed", seedSel.value === "custom" ? (seedInput.value || "custom") : seedSel.selectedOptions[0]?.textContent || ""));
    sentList.append(...rows);
  }
  function insertText(t) {
    const a = promptBox.selectionStart ?? promptBox.value.length, b = promptBox.selectionEnd ?? a;
    promptBox.setRangeText(t, a, b, "end");
    promptBox.focus();
    promptBox.dispatchEvent(new Event("input"));
  }
  function renderInsert() {
    insertRow.innerHTML = "";
    const chip = (label, text, title) => el("button.chip", { title: title || `Insert ${text}`, onmousedown: (e) => e.preventDefault(), onclick: () => insertText(text) }, label);
    insertRow.append(el("span.dim.small", {}, "Insert"));
    pictures().forEach((p, i) => insertRow.append(chip(`<Picture ${i + 1}> ${p.name}`, `<Picture ${i + 1}>`)));
    audios().forEach((a, i) => insertRow.append(chip(`<Audio ${i + 1}> ${a.name}`, `<Audio ${i + 1}>`)));
    const n = (promptBox.value.match(/\[Shot\s+\d+\]/gi) || []).length + 1;
    insertRow.append(chip("Shot", `\n[Shot ${n}] `, "Start a new shot (a camera change)"), chip("Dialogue", "<d></d>", "A spoken line: type it between the tags"));
  }
  function renderStrip() {
    stripNode.innerHTML = "";
    const seg = (cls, label, flex, title) => el(`div.gp-seg.${cls}`, { style: { flex: String(flex) }, title: title || label }, el("span", {}, label));
    const pinned = (place) => (info?.pins || []).filter(p => p.place === place).reduce((a, p) => a + p.frames, 0);
    const L = info?.lengths;
    const newS = L?.newSeconds ?? (parseFloat(seconds.value) || 0);
    if (s.left) stripNode.append(seg("clip", s.left.name, 3));
    if (info?.native) stripNode.append(seg("pin", `${info.native.overlap} overlap`, 1));
    else if (pinned("before")) stripNode.append(seg("pin", `${pinned("before")} pinned`, 1));
    stripNode.append(seg("new", `${s.replace ? "Replaces " + s.replace.name + " · " : ""}New footage · ${newS.toFixed(1)} s`, 4));
    if (pinned("after")) stripNode.append(seg("pin", `${pinned("after")} pinned`, 1));
    if (s.right) stripNode.append(seg("clip", s.right.name, 3));
  }
  const promptNote = el("div.dim.small");
  // sound switches: applied to the prompt as it's sent (the box keeps what you wrote)
  const soundPrefs = loadPrefs().sound || {};
  const sndBox = (key, label, title) => { const i = el("input", { type: "checkbox", checked: !!soundPrefs[key] }); i.dataset.key = key; return el("label.snd", { title }, i, label); };
  const soundRow = el("div.sound-row", {}, sndBox("noMusic", "No music", "Clears the prompt's music section (or adds a line saying so)"),
    sndBox("noSpeech", "No speech", "Nobody speaks: adds a line saying so (dialogue in the prompt is still sent: take it out if it's there)"),
    sndBox("ambience", "Ambience only", "Only quiet room tone: no music, voices or sound effects"),
    sndBox("noFx", "No sound effects", "Keeps the soundscape to ambience and voices"));
  const soundFlags = () => Object.fromEntries([...soundRow.querySelectorAll("input")].map(i => [i.dataset.key, i.checked]));
  const joinBox = el("div.joincheck", { hidden: true });
  const error = el("div.warn");
  const addonNote = status.h3?.installed || fresh ? null : el("div.warn", { style: { marginBottom: "8px" } },
    `The editor's H3 add-on isn't active in WanGP${status.h3?.problems?.length ? `: ${status.h3.problems.join("; ")}` : ""}. Restart WanGP after updating the plugin.`);

  const field = (label, ...children) => el("div.rgfield", {}, el("label.rglabel", {}, label), el("div.rgctl", {}, ...children));
  const pinsParts = () => [el("div", { style: { display: "flex", gap: "8px", alignItems: "center" } }, windowSel, el("span.dim.small", {}, "of each neighbour held as fixed context")),
      s.left ? modeRow("Leaving a clip", leaveSel) : null, s.right ? modeRow("Arriving at one", arriveSel) : null, s.left || s.right ? modeNote : null,
      pinsBox,
      el("label.rrow", {}, keepCut, el("span", {}, "Keep every frame (no seamless join: the clip's last 4 frames aren't handed to the new footage)")),
      el("label.rrow", {}, carryAudio, el("span", {}, "Carry the pinned audio too")),
      el("label.rrow", {}, joinMatch, el("span", {}, "Join match: correct the new footage's exposure and colour where it meets the clip it joins, fading out over about half a second")),
      el("label.rrow", {}, crossfade, el("span", {}, "Blend the joins: crossfade across the frames both sides rendered (pinned frames inside the run only)"))];
  const lengthParts = () => [el("div", { style: { display: "flex", gap: "6px", alignItems: "center" } }, seconds, el("span.dim", {}, "seconds")), lengthNote, slidingRow];
  const seedParts = () => [el("div", { style: { display: "flex", gap: "6px", alignItems: "center" } }, seedSel, seedInput)];
  const imagesLabel = fresh ? "Start / end images" : wantStart ? "Start image" : "End image";
  const warnings = [status.available ? null : el("div.warn", { style: { marginBottom: "8px" } }, status.reason || "Generation is unavailable"), addonNote];
  let m, go;
  if (opts.page) {
    // the Generate page: what's generated across the top, references on the left, the prompt in the middle, settings
    // and what gets sent on the right
    go = el("button.primary.gp-go", { onclick: () => submit() }, "Queue in WanGP");
    const section = (title, ...children) => el("div.gp-sec", {}, el("div.gp-sech", {}, title), ...children);
    refsRow = section("Reference pictures", refsField.node);
    audioRow = section("Voice and audio", audioField.node);
    m = opts.page.mount({
      mode, label: MODE_LABEL[mode], what, strip: stripNode,
      left: [section("Cast", castPick.node), imagesField ? section(imagesLabel, imagesField) : null, refsRow, audioRow, refmodsRow = section("RefMods", refmodsField.node),
        el("div.dim.small.gp-hint", {}, "Pictures can come from the media bin, the frame at the playhead, a clip's first or last frame, or a file. A voice sample can be any audio clip or a video's sound.")],
      center: [...warnings, insertRow, promptBox, enhance.node, promptNote, checksRow, joinBox, section("Sound", soundRow), error],
      right: [section("What gets sent", sentList), section("Settings", source.node, modelNote), section(fresh ? "Length" : "New footage", ...lengthParts()),
        section("Generation size", sizeSel, sizeNote, genWrap), section("Seed", ...seedParts()),
        fresh ? null : el("details.gp-adv", { open: !!prefs.pageJoinOpen, ontoggle: (e) => savePrefs({ pageJoinOpen: e.target.open }) }, el("summary", {}, "Joins and pinned frames"), ...pinsParts())],
      go,
    });
  } else {
    const body = el("div.rgbody", {},
      el("div", { style: { marginBottom: "8px" } }, what),
      ...warnings,
      fresh ? null : field("Pinned frames", ...pinsParts()),
      field(fresh ? "Length" : "New footage", ...lengthParts()),
      imagesField ? field(imagesLabel, imagesField) : null,
      field("Settings", source.node, modelNote),
      field("Cast", castPick.node),
      refsRow = field("References", refsField.node),
      audioRow = field("Audio", audioField.node),
      refmodsRow = field("RefMods", refmodsField.node),
      field("Size", sizeSel, sizeNote, genWrap),
      field("Seed", ...seedParts()),
      field("Prompt", promptBox, enhance.node, promptNote, checksRow, joinBox),
      field("Sound", soundRow),
      error);
    m = modal({ title: `${MODE_LABEL[mode]}: generate in WanGP`, body, buttons: ["spacer", { label: "Cancel" }, { label: "Queue in WanGP", primary: true, id: "btnGenGo", action: () => { submit(); return false; } }] });
    m.box.classList.add("wide");
    go = m.box.querySelector("#btnGenGo");
  }
  refsRow.hidden = true;   // until the run's model and settings are known
  refmodsRow.hidden = true;
  audioRow.hidden = true;

  let info = null, promptEdited = false;
  if (preset.prompt) { promptBox.value = preset.prompt; promptEdited = true; }
  if (preset.auto) m.box.parentElement.style.display = "none";
  let autoTried = false;
  // Join check: the clip a run leaves shouldn't be cut in the middle of a word (off for now).
  const joinCheck = () => {
    joinBox.innerHTML = "";
    // switched off for now: the prompt-timing check and the move-the-cut-into-the-pause check
    joinBox.hidden = true;
    if (!info || JOIN_CHECKS_OFF) return;
    const rows = [];
    // (the prompt-timing check for continuations — Fix the timings — is switched off for now)
    const sp = info.speech;
    if (sp && sp.speaking) {
      const sg = sp.suggest;
      const left = s.left && M.getClip(s.left.id);
      const move = sg && left ? el("button.small", { onclick: () => {
        // trim the clip being left so the cut lands in the pause
        const end = M.clipEnd(left) - (endSource(left) - sg.request) / Math.abs(left.speed || 1);
        M.edit("Move the cut to a pause", () => M.trimEdge(left.id, "end", end, { snap: false }));
        s.left = M.getClip(left.id);
        toast(`Cut moved ${sg.earlier.toFixed(2)}s earlier, into the pause`);
        prepare();
      } }, `Move the cut ${sg.earlier.toFixed(2)}s earlier, into the pause`) : null;
      rows.push(el("div.jc-row.warn", {}, el("div", {},
        el("div", {}, "Someone is speaking at the cut: the held frames end in the middle of a word, so the new footage starts on a cut-off word."),
        el("div.dim.small", {}, sg ? `There's a pause ${sg.earlier.toFixed(2)}s before it${keepCut.checked ? "" : " that the cut can land on (on H3's grid)"}.`
          : keepCut.checked ? "There's no pause in the last 4 seconds; trim the clip back to one yourself." : "No pause in the last 4 seconds lands on H3's grid; tick Keep my exact cuts to cut on any frame, or trim the clip back yourself.")), move));
    }
    joinBox.hidden = !rows.length;
    joinBox.append(...rows);
  };
  const joinCheckSoon = debounce(joinCheck, 250);
  promptBox.addEventListener("input", () => {
    promptEdited = true;
    refresh();
    joinCheckSoon();
    prepareForPrompt();
    if (slidingAllowed && !slidingTouched && /\[\s*\/\s*duration/i.test(promptBox.value) && !sliding.checked) { sliding.checked = true; syncSliding(); }
  });

  const request = () => ({
    blockId: preset.blockId || null,
    blockSeconds: preset.blockId ? (+preset.seconds || null) : null,
    project: P().name, mode, trackId: s.trackId, clipId: s.anchor?.id,
    left: s.left ? { clipId: s.left.id, mediaId: s.left.mediaId, cut: endSource(s.left), pixel: keepCut.checked, audio: carryAudio.checked } : null,
    right: s.right ? { clipId: s.right.id, mediaId: s.right.mediaId, cut: startSource(s.right), pixel: keepCut.checked, audio: carryAudio.checked } : null,
    replaceId: s.replace?.id || null, replaceMediaId: s.replace?.mediaId || null,
    gap: s.gap ? { start: s.gap.start, end: Number.isFinite(s.gap.end) ? s.gap.end : null } : null,
    window: parseInt(windowSel.value, 10), leaveMode: leaveSel.value, arriveMode: arriveSel.value, crossfade: crossfade.checked, joinMatch: joinMatch.checked, newSeconds: clamp(parseFloat(seconds.value) || 3, 0.2, 120), sliding: slidingAllowed && sliding.checked,
    splitWindows: slidingAllowed && sliding.checked && splitWindows.checked, windowJoin: slidingAllowed && sliding.checked && windowJoin.checked,
    useCurrent: source.value.useCurrent, preset: source.value.preset, inline: useInline() ? shotSettings : null,
    settingsFrom: useInline() ? null : settingsItem?.id || (s.left || s.right)?.mediaId || null, promptRange,
    at: s.at ?? null, targetId: s.target?.id || null,
    gen: sizeSel.value === "project" ? curGen() : null,
    startImage: startPick && !startPick.disabled ? startPick.value : null,
    endImage: endPick && !endPick.disabled ? endPick.value : null,
    refImages: refsField.value,
    refmods: refmodsField.value, refmodOptions: refmodsField.options, refmodDefaults: refmodsField.defaults,
    cast: castPick.value.length ? castPick.value : null,
    audioRefs: audioField.value,
    // the prompt as typed: its first shot (a camera cut, or not) decides how the join is made
    prompt: promptEdited ? promptBox.value : null,
  });

  const describePin = (p) => {
    const who = p.place === "before" ? "Previous clip" : "Next clip";
    const fps = info?.fps || 24;
    const grade = p.grade === "latent" ? el("span.grade.latent", {}, "latent grade") : el("span.grade.pixel", {}, "pixel grade");
    const extra = (p.grade === "latent" && p.shift ? ` · the cut moves ${(p.shift / fps).toFixed(2)}s ${p.place === "before" ? "earlier" : "later"} onto H3's grid` : "")
      + (p.reason ? ` · ${p.reason}` : "");
    const how = { motion: "as motion context", history: "as motion context (H3 history, before the run)", masked: "held by the mask", both: "held by the mask + keyframes", pinned: "pinned keyframes" }[p.kind] || "";
    const hand = p.handover ? ` · handover ${p.handover} frames inside the window` : "";
    return el("div.gpin", {}, el("b", {}, `${who}: `), `${p.frames} frames ${how}, `, grade, extra, hand);
  };

  // re-plan when the prompt's opening changes between a camera cut and a continuation
  let lastCut = null;
  const cutRe = /\[Shot\s+1\]\s*(?:at\s+\d+:\d+(?:\.\d+)?\s*,\s*)?(?:the camera (?:cuts|hard[- ]cuts|smash[- ]cuts|jump[- ]cuts)(?: back)? to|(?:hard |smash |jump )?cuts? to)\b/i;
  const prepareForPrompt = debounce(() => {
    const cut = cutRe.test(promptBox.value);
    if (cut !== lastCut) { lastCut = cut; prepare(); }
  }, 400);
  const prepare = debounce(async () => {
    error.textContent = "";
    try {
      info = await api("api/gen/prepare", { method: "POST", body: request() });
      pinsBox.innerHTML = "";
      for (const p of info.pins) pinsBox.append(describePin(p));
      if (info.native) pinsBox.append(el("div.gpin", {}, el("b", {}, "WanGP default: "),
        `WanGP continues the previous clip itself (Continue Video, ${info.native.overlap} frames of overlap), as its main page does. `
        + "Its sliding-window settings, the prompt's tags and any continuation plugin (Latent Carry, Sliding Window Anchor…) apply; nothing of the editor's own is added."));
      if (!fresh && info.pins.length) pinsBox.append(el("div.gpin.dim", {}, info.joinCut
        ? "Join: a camera cut (the prompt's first shot cuts), so the clip is kept whole and the new footage starts after it."
        : "Join: a continuation. The clip keeps its end; only its very last 4 frames go to the new footage when it ends at its file's end (seamless join)."));
      const L = info.lengths;
      if (fresh) lengthNote.textContent = `${L.totalSeconds.toFixed(2)}s (${L.total} frames)${(info.windows || 1) > 1 ? `, ${info.windows} sliding windows` : ""}. ${L.note}`;
      const motionPin = info.pins.some(p => p.kind === "motion");
      const windows = info.windows || 1;
      // a length past one window turns sliding windows on (unless you've chosen yourself)
      if (slidingAllowed && !slidingTouched && windows > 1 && !sliding.checked) { sliding.checked = true; syncSliding(); }
      if (!fresh && info.native) lengthNote.textContent = `${windows > 1 ? `${windows} sliding windows` : "One run"} of ${L.totalSeconds.toFixed(2)}s (${L.total} frames, ${info.native.overlap} of them the overlap with the clip): about ${L.newSeconds.toFixed(2)}s new (the prompt's /duration tags can change that).${L.warn ? ` ⚠ ${L.warn}` : ""}`;
      else if (!fresh) lengthNote.textContent = `${windows > 1 ? `${windows} sliding windows` : "One run"} of ${L.totalSeconds.toFixed(2)}s (${L.total} frames): ${motionPin ? "the join frame + " : L.before ? `${(L.before / info.fps).toFixed(2)}s pinned + ` : ""}${L.newSeconds.toFixed(2)}s new${L.after ? ` + ${(L.after / info.fps).toFixed(2)}s pinned` : ""}. ${L.note}`;
      modelNote.textContent = `Model: ${info.model.name}`;
      refsField.setSource(info.refs, info.clipInputs ? "the clip being regenerated" : source.value.preset ? "the preset" : useInline() ? "the shot's settings" : source.value.useCurrent || !(settingsItem || s.left || s.right) ? "the Media Generator" : "the clip's settings");
      refsRow.hidden = !(info.capabilities?.refs || (info.refs || []).length || refsField.edited);
      refmodsField.setSource(info.refmodRows || [], info.clipInputs ? "the clip being regenerated" : source.value.preset ? "the preset" : useInline() ? "the shot's settings"
        : source.value.useCurrent || !(settingsItem || s.left || s.right) ? "the Media Generator (armed there)" : "the clip's settings");
      await refmodsField.ready;
      refmodsRow.hidden = !(refmodsField.available && /minimax_h3/.test(info.model?.type || "")) && !(info.refmodRows || []).length && !refmodsField.edited;
      // audio references / soundtrack: what the settings bring, or a list made here
      const caps = info.capabilities || {};
      audioField.setCaps({ max: caps.audioRefsMax || 0, soundtrack: !!caps.keepAudio });
      audioField.setSource(info.audioInputs || []);
      audioRow.hidden = !(caps.audioRefs || (info.audioInputs || []).length || audioField.edited);
      for (const r of info.refmods || []) modelNote.append(el(r.status === "relinked" ? "div" : "div.warn", {},
        r.status === "relinked" ? `RefMod '${r.mod}' has moved: using ${r.now}.` : `RefMod '${r.mod}' can't be found, so it will be skipped.`));
      if (!promptEdited) promptBox.value = info.prompt || "";
      if (slidingAllowed && !slidingTouched && /\[\s*\/\s*duration/i.test(promptBox.value) && !sliding.checked) { sliding.checked = true; syncSliding(); }
      if (fresh) promptNote.textContent = useClip() ? `Started from ${s.near.name}'s prompt.` : source.value.preset ? `Started from the preset's prompt.` : "Started from the Media Generator's prompt.";
      else if (motionPin) promptNote.textContent = `Describe the run: it starts on the previous clip's last frame and carries on from its motion${L.after ? `; the last ${(L.after / info.fps).toFixed(2)}s are the next clip's first frames` : ""}. Started from ${promptClip?.name || "the clip"}'s prompt.`;
      else promptNote.textContent = `Describe the whole run, pinned frames included: ${L.before ? `the first ${(L.before / info.fps).toFixed(2)}s are the previous clip's last frames` : ""}${L.before && L.after ? " and " : ""}${L.after ? `the last ${(L.after / info.fps).toFixed(2)}s are the next clip's first frames` : ""}. Started from ${promptClip?.name || "the clip"}'s prompt.`;
      seedSel.options[1].textContent = info.originalSeed != null ? `Same seed as the clip (${info.originalSeed})` : "Same seed as the clip";
    } catch (e) { info = null; error.textContent = e.message; }
    joinCheck();
    update();
    // a block run: queue straight away when it's ready, or show the dialog to say why not
    if (preset.auto && !autoTried) {
      autoTried = true;
      // a block's picture that this run can't use: show the dialog rather than generate without it
      const caps = info?.capabilities || {};
      const lost = [preset.endImage && (!endPick || !caps.end || !endPick.value) ? "end" : null,
        preset.startImage && (!startPick || !caps.start || !startPick.value) ? "start" : null].filter(Boolean);
      if (info && lost.length) error.textContent = `This block has a${lost.length > 1 ? " start and end" : `n ${lost[0]}`} image this run can't use: ${!info.capabilities?.[lost[0]] ? `the model (${info.model.name}) doesn't take ${lost[0]} images` : lost[0] === "end" ? "a clip follows it, so the run has to join that instead" : "the image is missing"}. Switch to H3 FL2VA or Ref2VA in the Media Generator, or change the block.`;
      if (info && !go.disabled && !lost.length) submit();
      else { m.box.parentElement.style.display = ""; resolveAuto(null); }
    }
  }, 200);

  const update = () => {
    seedInput.hidden = seedSel.value !== "custom";
    refresh();
    const caps = info?.capabilities;
    if (caps) { if (startPick) startPick.disabled = !caps.start; if (endPick) endPick.disabled = !caps.end; }
    imagesNote();
    go.disabled = !info || !status.available || (!fresh && !status.h3?.installed);
  };
  sizeSel.addEventListener("change", () => { syncSize(); prepare(); });
  syncSize();
  updateSizeNote();
  for (const c of [windowSel, leaveSel, arriveSel, seconds, keepCut, carryAudio]) c.addEventListener("change", prepare);
  // motion context runs WanGP's sliding windows as its main page does, so the seamless window join doesn't apply
  const nativeRows = () => { joinRow.style.display = s.left && leaveSel.value === "motion" ? "none" : ""; };
  leaveSel.addEventListener("change", nativeRows);
  nativeRows();
  seedSel.addEventListener("change", update);

  async function submit() {
    if (!info) return;
    let seed = "new";
    if (seedSel.value === "same") seed = info.originalSeed ?? "new";
    else if (seedSel.value === "custom") {
      seed = parseInt(seedInput.value, 10);
      if (!Number.isFinite(seed) || seed < 0) { error.textContent = "Enter a seed of 0 or more"; return; }
    }
    const req = { ...request(), seed, prompt: applySound(promptBox.value, soundFlags()) };
    savePrefs({ sound: soundFlags(), size: sizeSel.value, window: req.window, leaveMode: req.leaveMode, leaveModeV2: true, arriveMode: req.arriveMode, crossfade: req.crossfade, joinMatch: req.joinMatch, splitWindows: splitWindows.checked, windowJoin: windowJoin.checked, sliding: sliding.checked, newSeconds: s.gap || s.replace || fresh ? prefs.newSeconds : req.newSeconds,
      freshSeconds: fresh && !s.target ? req.newSeconds : prefs.freshSeconds, keepCut: keepCut.checked, carryAudio: carryAudio.checked,
      useCurrent: req.useCurrent, seed: seedSel.value === "custom" ? "custom" : "new", customSeed: seedInput.value });
    go.disabled = true;
    try {
      const job = await api("api/gen/submit", { method: "POST", body: req });
      if (!preset.auto) toast(`${MODE_LABEL[mode]} queued in WanGP (seed ${job.seed})`);
      m.close();
      app.regen.poll();
      resolveAuto(job.id);
    } catch (e) {
      error.textContent = e.message; go.disabled = false;
      if (preset.auto) { m.box.parentElement.style.display = ""; resolveAuto(null); }
    }
  }

  built = true;
  await source.ready;
  update();
  prepare();
  return preset.auto ? autoDone : null;
}

// Reroll: the same generation again with a new seed (from a generated clip's lineage).
export function rerollFor(app, clip) {
  const g = clip?.gen;
  if (!g) return;
  if (g.mode === "new") { openGenerate(app, "new", { trackId: clip.trackId, targetId: clip.id }); return; }
  const where = g.mode === "fill" ? { trackId: clip.trackId, t: clip.start } : { clipId: g.mode === "prepend" ? g.child : g.mode === "replace" ? clip.id : g.parent || clip.id };
  if (g.mode === "fill") {
    // the gap is now filled by this clip: regenerate it as a replacement between its neighbours
    openGenerate(app, "replace", { clipId: clip.id });
    return;
  }
  openGenerate(app, g.mode === "replace" ? "replace" : g.mode, where);
}
