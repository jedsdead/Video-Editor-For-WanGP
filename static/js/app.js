// Editor bootstrap: builds the panels, menus, toolbar, transport, keyboard shortcuts and project persistence.
import { EnhanceJobs, openEnhance, canEnhance } from "./enhance.js";
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, toast, showMenu, closeMenu, modal, prompt_, confirm_, debounce, isTyping, timecode, uid, clock, clockMode_, setClockMode } from "./util.js";
import { Renderer } from "./renderer.js";
import { Playback, diag } from "./playback.js";
import { Timeline } from "./timeline.js";
import { Docks, PAGE_NAMES } from "./docks.js";
import { applyUi, openUiPopover, onUiChange, stepSize, watchHelp, uiSettings } from "./ui.js";
import { ViewerPopout } from "./popout.js";
import { StatusBar } from "./statusbar.js";
import { openNormalise, openDuck, audioClipsOf } from "./audiotools.js";
import { CaptionsPanel } from "./captions.js";
import { exportInterchange, collectProject, openCollected, importOtio } from "./handoff.js";
import { openShowrunnerImport, refreshFromShowrunner } from "./showrunner.js";
import { CastPanel, CastPage } from "./cast.js";
import { blockDialog, generateBlock, generateAll, stopAll, generatingAll, planFor, openDrift } from "./blocks.js";
import { MediaBin } from "./mediabin.js";
import { Inspector } from "./inspector.js";
import { ColourPanel } from "./colour.js";
import { ScopesPanel } from "./scopes.js";
import { MixerPanel } from "./mixer.js";
import { TransitionsPanel } from "./transitionspanel.js";
import { EffectsPanel } from "./effectspanel.js";
import { initCollapsible } from "./collapse.js";
import { openExportDialog } from "./exportdialog.js";
import { CompressPage, sendToCompress } from "./compresspage.js";
import { openRenderDialog, showFinals, ensureGenSettings } from "./finalrender.js";
import { CURVES, FADE_CURVES } from "./keys.js";
import { TransformOverlay } from "./transform.js";
import { MarkersPanel } from "./markers.js";
import { ShotStrip } from "./shotstrip.js";
import { SpectrumPanel } from "./spectrum.js";
import { ColourPicker, eyedropper } from "./picker.js";
import { ScrubBar } from "./scrubbar.js";
import { openShotDetect } from "./shotdetect.js";
import { RegenJobs, openRegenDialog, canRegenerate } from "./regen.js";
import { openGenerate, sides, MODE_LABEL } from "./gendialog.js";
import { clipSendItems, playheadSendItems, startInbox } from "./sendgen.js";
import { GeneratePage } from "./genpage.js";
import { openPresetManager } from "./genpresets.js";

const $ = (id) => document.getElementById(id);
const app = { status: {} };
window.veApp = app;
const instanceId = uid("w");
const channel = "BroadcastChannel" in window ? new BroadcastChannel("wan2gp-video-editor") : null;
let loading = false;

// ------------------------------------------------------------------ persistence
function setSaveState(text) { $("saveState").textContent = text; }

async function saveNow() {
  if (!P() || state.readOnly) return;
  save.cancel();
  setSaveState("Saving…");
  try {
    await api(`api/projects/${encodeURIComponent(P().name)}`, { method: "PUT", body: P() });
    setSaveState("Saved");
  } catch (e) { setSaveState("Save failed"); toast(`Could not save: ${e.message}`, "error"); }
}
const save = debounce(() => saveNow(), 1200);

function setProject(project) {
  loading = true;
  state.project = M.normalizeProject(project);
  const repaired = M.repairTimes(state.project);
  if (repaired && state.project.magnetic) {
    M.pack();
    for (const c of state.project.clips) M.assignParent(c);
  }
  state.selection.clear();
  state.selTransition = null;
  state.range = null;
  state.selectedMedia = null;
  M.resetHistory();
  localStorage.setItem("ve_last_project", project.name);
  $("projectTitle").textContent = project.name;
  document.title = `${project.name} – Video Editor`;
  app.playback.seek(0);
  bus.emit("project");
  bus.emit("change");
  bus.emit("settings");
  syncToggles();
  app.playback.layout();
  setTimeout(() => app.timeline.zoomToFit(), 50);
  app.bin.refreshAll();
  ensureGenSettings().catch(() => {});
  loading = false;
  setSaveState("Saved");
  claim();
  if (repaired) { toast("Repaired clips that had no position on the timeline"); saveNow(); }
}

async function uniqueName(base) {
  const names = new Set((await api("api/projects").catch(() => [])).map(p => p.name.toLowerCase()));
  let name = base, i = 2;
  while (names.has(name.toLowerCase())) name = `${base} ${i++}`;
  return name;
}

async function loadProject(name) {
  try { setProject(await api(`api/projects/${encodeURIComponent(name)}`)); return true; }
  catch (_) { return false; }
}

async function newProject() {
  const name = await prompt_("New project", "Project name", await uniqueName("Untitled"));
  if (!name) return;
  await saveNow();
  setProject(M.newProject(await uniqueName(name)));
  saveNow();
}

async function openProjectDialog() {
  const list = await api("api/projects").catch(() => []);
  const box = el("div.browser-list", { style: { height: "calc(50vh / var(--z, 1))" } });
  let m;
  for (const p of list) {
    box.append(el("div.brow", { style: { gridTemplateColumns: "22px 1fr 150px 30px" }, ondblclick: async () => { await saveNow(); await loadProject(p.name); m.close(); } },
      el("span", {}, "🎬"), el("span", {}, p.name), el("span.meta", {}, new Date(p.mtime * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })),
      el("button.icon", { title: "Delete project", onclick: async (e) => {
        e.stopPropagation();
        if (p.name === P().name) { toast("That project is open"); return; }
        if (await confirm_("Delete project", `Delete "${p.name}"? Media files are not touched.`, "Delete")) { await api(`api/projects/${encodeURIComponent(p.name)}`, { method: "DELETE" }); e.target.closest(".brow").remove(); }
      } }, "✕")));
  }
  if (!list.length) box.append(el("div.empty-note", {}, "No saved projects yet."));
  m = modal({ title: "Open project", body: el("div", {}, el("div.dim", { style: { marginBottom: "6px" } }, "Double-click a project to open it."), box), buttons: ["spacer", { label: "Close" }] });
}

async function saveAs() {
  const name = await prompt_("Save project as", "New project name", await uniqueName(`${P().name} copy`));
  if (!name) return;
  const copy = JSON.parse(JSON.stringify(P()));
  copy.name = await uniqueName(name);
  setProject(copy);
  await saveNow();
  toast(`Saved as "${copy.name}"`);
}

async function renameProject() {
  const old = P().name;
  const name = await prompt_("Rename project", "Project name", old);
  if (!name || name === old) return;
  const fresh = await uniqueName(name);
  P().name = fresh;
  await saveNow();
  await api(`api/projects/${encodeURIComponent(old)}`, { method: "DELETE" }).catch(() => {});
  localStorage.setItem("ve_last_project", fresh);
  $("projectTitle").textContent = fresh;
  document.title = `${fresh} – Video Editor`;
  claim();
}

// ------------------------------------------------------------------ multi-window handover
function claim() { if (channel && P()) channel.postMessage({ type: "claim", id: instanceId, project: P().name }); }
if (channel) channel.onmessage = (e) => {
  const msg = e.data || {};
  if (msg.type === "claim" && msg.id !== instanceId && P() && msg.project === P().name && !state.readOnly) {
    save.flush();
    state.readOnly = true;
    app.playback.pause();
    $("takeover").hidden = false;
  }
};

// ------------------------------------------------------------------ actions
function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll(".tool").forEach(b => b.classList.toggle("active", b.dataset.tool === tool));
  if (tool !== "range" && state.range) { state.range = null; bus.emit("range"); }
  app.timeline.draw();
  updateInfo();
}

// Timelines: the switcher in the timeline toolbar
function syncTimelines() {
  const sel = $("tlSelect");
  if (!sel || !P()) return;
  const list = M.timelineList();
  sel.innerHTML = "";
  for (const t of list) sel.append(el("option", { value: t.id, selected: t.active }, t.name));
  sel.title = list.length > 1 ? `${list.length} timelines in this project` : "Timelines in this project (alternate cuts share the media)";
}
function openTimeline(id) {
  if (!M.edit("Switch timeline", () => M.switchTimeline(id))) return;
  app.playback.seek(Math.min(state.playhead, M.timelineEnd()));
  bus.emit("project");
}
function timelineMenu(x, y) {
  const cur = M.timelineList().find(t => t.active);
  showMenu(x, y, [
    { label: "New timeline", action: () => { M.edit("New timeline", () => M.newTimeline()); bus.emit("project"); toast("New empty timeline"); } },
    { label: "Duplicate this timeline", action: () => { M.edit("Duplicate timeline", () => M.newTimeline(`${cur.name} copy`, { duplicate: true })); bus.emit("project"); toast("Duplicated: you're on the copy"); } },
    { label: "Rename…", action: async () => { const n = await prompt_("Rename timeline", "Name", cur.name); if (n) { M.edit("Rename timeline", () => M.renameTimeline(cur.id, n)); syncTimelines(); } } },
    "-",
    { label: "Delete this timeline", disabled: M.timelineList().length < 2, action: () => { M.edit("Delete timeline", () => M.deleteTimeline(cur.id)); bus.emit("project"); toast("Timeline deleted (Ctrl+Z brings it back)"); } },
  ]);
}

// Stabilise: a stabilised copy of the clip's file (made in the background), swapped in when it's ready
function openStabilise(clip) {
  const item = M.mediaOf(clip);
  let smooth = "30", zoomOn = true;
  try { const s = JSON.parse(localStorage.getItem("ve_stab") || "{}"); smooth = s.smooth || smooth; zoomOn = s.zoom ?? true; } catch {}
  const level = el("select", {}, ...[["10", "Light (keeps intended camera moves)"], ["30", "Medium"], ["60", "Strong (locks the frame down)"]].map(([v, l]) => el("option", { value: v, selected: v === smooth }, l)));
  const zoom = el("input", { type: "checkbox", checked: zoomOn });
  modal({ title: "Stabilise", narrow: true, body: el("div", {},
      el("div.field.wide", {}, el("label", {}, "Smoothing"), level),
      el("div.field.wide", {}, el("label", {}, "Edges"), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, zoom, "Zoom in to hide the moving edges")),
      el("div.dim.small", {}, `Makes a stabilised copy of “${item.name}” (the whole file, sound unchanged) and puts it in this clip, keeping its timing, grade and effects. It runs in the background; the clip changes when it's done. Undo puts the original back.`)),
    buttons: ["spacer", { label: "Cancel" }, { label: "Stabilise", primary: true, action: async () => {
      try { localStorage.setItem("ve_stab", JSON.stringify({ smooth: level.value, zoom: zoom.checked })); } catch {}
      let job;
      try { job = await api(`api/media/${item.id}/stabilise`, { method: "POST", body: { smoothing: +level.value, zoom: zoom.checked } }); }
      catch (e) { toast(`Couldn't stabilise: ${e.message}`, "error"); return; }
      toast(`Stabilising “${item.name}”…`);
      while (job.status === "running") {
        await new Promise(r => setTimeout(r, 1500));
        try { job = await api(`api/stabilise/${job.id}`); } catch (e) { toast(`Stabilising stopped: ${e.message}`, "error"); return; }
      }
      if (job.status !== "done") { toast(`Couldn't stabilise: ${job.error || "unknown error"}`, "error", 8000); return; }
      app.bin.register([job.media], null);
      const target = M.getClip(clip.id);
      if (!target) { toast("Stabilised copy is in the media bin (the clip has gone)"); return; }
      M.edit("Stabilise", () => M.replaceClipMedia(clip.id, job.media.id, { keepProvenance: true }));
      toast(`Stabilised${job.method === "deshake" ? " (ffmpeg's deshake: this ffmpeg has no vidstab)" : ""}`);
    } }] });
}

// Shift+E: turn the selected clips off (kept, but not played or exported) or back on
function toggleEnabled() {
  const ids = [...state.selection].filter(id => M.getClip(id));
  if (!ids.length) { toast("Select clips to turn them off or on"); return; }
  const on = ids.every(id => M.getClip(id).disabled);
  M.edit(on ? "Turn clips on" : "Turn clips off", () => M.setClipsEnabled(new Set(ids), on));
}
// Replace a clip's footage with the media bin's selected item
function replaceItem(clip, row) {
  if (M.isGenerator(clip)) return null;
  const item = state.selectedMedia && P().media[state.selectedMedia];
  const fits = item && item.id !== clip.mediaId && (row.kind === "video" ? (item.kind === "video" || item.kind === "image") : (item.has_audio || item.kind === "audio"));
  return { label: item ? `Replace with “${item.name}”` : "Replace with… (select media in the bin first)", disabled: !fits,
    title: "Swap the footage, keeping the clip's place, length, grade, effects and keyframes",
    action: () => M.edit("Replace clip", () => M.replaceClipMedia(clip.id, item.id)) };
}
// Alt+← / →: move the selected clips a frame (Shift: 10 frames)
function nudge(frames) {
  if (!state.selection.size) { toast("Select clips to nudge them"); return; }
  M.edit(`Nudge ${frames > 0 ? "right" : "left"}`, () => M.nudgeSelection(frames), { coalesceKey: "nudge" });
}
// Q / W: ripple-trim the clip under the playhead to start / end there
function trimToPlayhead(which) {
  let n = 0;
  M.edit(which === "start" ? "Trim start to playhead" : "Trim end to playhead", () => { n = M.trimToPlayhead(which); });
  if (!n) toast("No clip under the playhead to trim");
}

function syncToggles() {
  if (!P()) return;
  $("tglSnap").classList.toggle("active", !!P().snapping);
  $("tglMagnetic").classList.toggle("active", !!P().magnetic);
  $("tglLink").classList.toggle("active", !!state.linked);
  $("tglLoop").classList.toggle("active", !!app.playback.loop);
}

function toggleSnap() { P().snapping = !P().snapping; syncToggles(); bus.emit("change"); toast(`Snapping ${P().snapping ? "on" : "off"}`); }
function toggleMagnetic() {
  const on = !P().magnetic;
  M.edit("Magnetic timeline", () => M.setMagnetic(on));
  syncToggles();
  toast(on ? "Magnetic timeline on: V1 closes gaps and clips above connect to it" : "Magnetic timeline off: free placement, clips overwrite");
}
function toggleLinked() { state.linked = !state.linked; syncToggles(); toast(`Linked selection ${state.linked ? "on" : "off"}`); }

function deleteSelection(ripple) {
  if (state.range && state.range.end > state.range.start) {
    M.edit(ripple ? "Ripple delete range" : "Delete range", () => M.rangeDelete(state.range, ripple));
    state.range = null; bus.emit("range");
    return;
  }
  if (state.selTransition) { M.edit("Delete transition", () => { P().transitions = P().transitions.filter(t => t.id !== state.selTransition); }); return; }
  const ids = [...state.selection];
  if (ids.length) M.edit(ripple ? "Ripple delete" : "Delete", () => M.deleteClips(ids, ripple));
}

function splitAtPlayhead() {
  const ids = state.selection.size ? new Set(state.selection) : null;
  const before = P().clips.length;
  M.edit("Split", () => M.splitAt(state.playhead, { ids }));
  if (P().clips.length === before) toast("Nothing under the playhead to split", "warn");
}

function copy(cut = false) {
  const n = M.copySelection();
  if (!n) return;
  if (cut) M.edit("Cut", () => M.deleteClips([...state.selection], false));
  toast(`${cut ? "Cut" : "Copied"} ${n} clip${n > 1 ? "s" : ""}`);
}
function paste() {
  const clips = M.edit("Paste", () => M.paste(state.playhead));
  if (clips && clips.length) M.select(clips.map(c => c.id));
}

function setIn() { M.edit("Set in", () => { P().inPoint = state.playhead; if (P().outPoint !== null && P().outPoint <= P().inPoint) P().outPoint = null; }); }
function setOut() { M.edit("Set out", () => { P().outPoint = state.playhead; if (P().inPoint !== null && P().inPoint >= P().outPoint) P().inPoint = null; }); }
function clearInOut() { M.edit("Clear in/out", () => { P().inPoint = null; P().outPoint = null; }); }

function jumpEdit(dir) {
  const pts = M.editPoints();
  const t = state.playhead;
  const next = dir > 0 ? pts.find(p => p > t + 1e-4) : [...pts].reverse().find(p => p < t - 1e-4);
  if (next !== undefined) { app.playback.pause(); app.playback.seek(next); }
}

function addMarker() {
  const m = M.edit("Add marker", () => M.addMarker(state.playhead));
  if (m) toast(`${m.name} at ${timecode(m.t, M.fps())}`);
}
app.addMarker = addMarker;

function editMarker(id) {
  const m = M.getMarker(id);
  if (!m) return;
  prompt_("Marker", "Name", m.name || "").then((name) => { if (name !== null) M.edit("Rename marker", () => { const x = M.getMarker(id); if (x) x.name = name; }); });
}

function freezeFrame() {
  const sel = state.selection.size ? new Set(state.selection) : null;
  const frozen = M.edit("Freeze frame", () => M.freezeFrame(state.playhead, 2, sel));
  if (frozen) { M.select([frozen.id]); toast("Added a 2 second freeze frame (trim it to change the length)"); }
  else toast("Put the playhead over a video clip to freeze it", "warn");
}
app.freezeFrame = freezeFrame;

function detectShots() {
  const clip = M.selectedClips().find(c => M.trackKind(c.trackId) === "video" && !M.isStill(c));
  if (!clip) { toast("Select a video clip to detect its shots", "warn"); return; }
  openShotDetect(app, clip.id);
}

function toggleReverse() {
  const clips = M.selectedClips().filter(c => !M.isStill(c));
  if (!clips.length) { toast("Select clips to reverse", "warn"); return; }
  const on = !clips[0].reverse;
  M.edit(on ? "Reverse" : "Play forwards", () => M.setReverse(clips.map(c => c.id), on));
  if (on) for (const c of clips) prepareReverse(M.mediaOf(c));
}

// Build a reversed preview proxy for smooth backwards playback (export does not need it).
const reverseRequests = new Set();
function prepareReverse(item) {
  if (!item || item.proxy_rev === "ready" || reverseRequests.has(item.id) || !["video", "audio"].includes(item.kind)) return;
  reverseRequests.add(item.id);
  P().media[item.id] = { ...item, proxy_rev: "pending" };
  toast("Preparing reversed playback…");
  api(`api/media/${item.id}/reverse`, { method: "POST" }).then((info) => {
    if (P().media[item.id]) P().media[item.id] = { ...P().media[item.id], ...info };
    bus.emit("media-updated", item.id);
  }).catch((e) => toast(`Could not prepare reversed playback: ${e.message}`, "error")).finally(() => reverseRequests.delete(item.id));
}
app.prepareReverse = prepareReverse;

// Regeneration and takes in the clip menu.
function regenItems(clip, row) {
  if (row.kind !== "video" || M.isStill(clip)) return [];
  const items = [];
  const gen = [];
  for (const mode of ["extend", "prepend", "bridge", "replace", "loop"]) {
    const sd = sides(mode, { clipId: clip.id });
    if (mode === "loop" && (sd.reason || sd.left?.id !== clip.id)) continue;
    gen.push({ label: { extend: "Extend after this clip…", prepend: "Prepend before this clip…", bridge: "Bridge into the next clip…",
      replace: "Replace, joining its neighbours…", loop: "Loop back to the first clip…" }[mode], disabled: !!sd.reason, action: () => openGenerate(app, mode, { clipId: clip.id }) });
  }
  const range = rangeOn(clip);
  gen.push("-", { label: range ? `Regenerate ${timecode(range[0], M.fps())} – ${timecode(range[1], M.fps())}, joining the rest…` : "Regenerate a range…",
    title: "Mark a part of the clip with the Range tool (R) or in / out points (I / O): it's cut out and replaced by a generation that joins the footage either side",
    disabled: !range || !!sides("replace", { clipId: clip.id }).reason, action: () => regenerateRange(clip, range[0], range[1]) });
  if (canRegenerate(clip)) gen.push("-", { label: "Fresh take, new seed (no pins)…", action: () => openRegenDialog(app, clip.id, "new") },
    { label: "Fresh take, same seed (no pins)…", action: () => openRegenDialog(app, clip.id, "same") });
  items.push({ label: "Generate", submenu: gen });
  if (clip.takes?.length) {
    items.push({ label: `Takes (${(clip.takeIndex || 0) + 1} of ${clip.takes.length})`, submenu: clip.takes.map((t, i) => ({
      label: `${i + 1}. ${t.label}${t.seed != null ? ` (seed ${t.seed})` : ""}`, check: (clip.takeIndex || 0) === i,
      action: () => M.edit("Switch take", () => M.setTake(clip.id, i)) })) });
  }
  return items;
}

// The marked range on a clip (the Range tool's, else the in / out points), clipped to it: [a, b], or null.
function rangeOn(clip) {
  const r = state.range ? [state.range.start, state.range.end] : P().inPoint != null && P().outPoint != null ? [P().inPoint, P().outPoint] : null;
  if (!r || (state.range?.trackIds?.length && !state.range.trackIds.includes(clip.trackId))) return null;
  const a = Math.max(r[0], clip.start), b = Math.min(r[1], M.clipEnd(clip));
  const eps = M.frameDur() / 2;
  if (b - a < 2 * M.frameDur() || (a <= clip.start + eps && b >= M.clipEnd(clip) - eps)) return null;
  return [a, b];
}

// Cut the range out of the clip (with its linked sound) and open Replace on the piece, so the generation joins both sides.
function regenerateRange(clip, a, b) {
  let middle = null;
  M.edit("Regenerate range", () => {
    middle = M.getClip(clip.id);
    if (a > middle.start + M.frameDur() / 2) middle = M.splitAt(a, { ids: new Set([middle.id]) }).find(c => c.trackId === clip.trackId) || middle;
    if (b < M.clipEnd(middle) - M.frameDur() / 2) M.splitAt(b, { ids: new Set([middle.id]) });
  });
  state.range = null; bus.emit("range");
  M.select([middle.id]);
  openGenerate(app, "replace", { clipId: middle.id });
}
app.regenerateRange = (clip) => { const r = rangeOn(clip); if (r) regenerateRange(clip, r[0], r[1]); return !!r; };

// Effects clipboard: the whole effect chain (with its keyframes) of one clip, pasted onto others (added after theirs).
function copyEffects() {
  const clip = M.editTargets().find(c => M.trackKind(c.trackId) === "video" && (c.effects || []).length);
  if (!clip) { toast("Select a video clip with effects", "warn"); return; }
  const lanes = Object.fromEntries(Object.entries(clip.keys || {}).filter(([k]) => k.startsWith("fx:")));
  state.effectsClipboard = JSON.parse(JSON.stringify({ effects: clip.effects, lanes }));
  toast(`Copied ${clip.effects.length} effect${clip.effects.length > 1 ? "s" : ""}`);
}
function pasteEffects() {
  const data = state.effectsClipboard;
  const targets = M.editTargets().filter(c => M.trackKind(c.trackId) === "video");
  if (!data || !targets.length) return;
  M.edit("Paste effects", () => {
    for (const t of targets) {
      const c = M.getClip(t.id);
      for (const fx of data.effects) {
        const id = uid("fx");
        c.effects = [...(c.effects || []), { ...JSON.parse(JSON.stringify(fx)), id }];
        for (const [lane, ks] of Object.entries(data.lanes)) {
          const [, oldId, key] = lane.split(":");
          if (oldId !== fx.id) continue;
          const d = M.clipDur(c);
          const kept = ks.filter(k => k.t <= d + 1e-6);
          if (kept.length) { c.keys ||= {}; c.keys[M.effectLane(id, key)] = JSON.parse(JSON.stringify(kept)); }
        }
      }
    }
  });
  toast(`Pasted effects onto ${targets.length} clip${targets.length > 1 ? "s" : ""}`);
}
function removeEffects() {
  M.edit("Remove effects", () => { for (const c of M.editTargets()) for (const f of [...(c.effects || [])]) M.removeEffect(c.id, f.id); });
}

function copyGrade() { app.colour.copy(); }
function pasteGrade() { app.colour.paste(); }

function linkToggle() {
  const clips = M.selectedClips();
  if (!clips.length) return;
  if (clips.some(c => c.linkId)) M.edit("Unlink", () => M.unlinkClips(clips.map(c => c.id)));
  else if (clips.length > 1) M.edit("Link", () => M.linkClips(clips.map(c => c.id)));
}

// ------------------------------------------------------------------ menus
const isMac = navigator.platform.toUpperCase().includes("MAC");
const K = (s) => isMac ? s.replace("Ctrl", "⌘") : s;

function menuItems(name) {
  if (name === "file") return [
    { label: "New project…", action: newProject },
    { label: "Open project…", action: openProjectDialog },
    { label: "Open collected project (.zip)…", action: async () => { await saveNow(); openCollected(loadProject); } },
    { label: "Save now", kbd: K("Ctrl+S"), action: saveNow },
    { label: "Save as…", action: saveAs },
    { label: "Rename project…", action: renameProject },
    "-",
    { label: "Import media files…", kbd: K("Ctrl+I"), action: () => app.bin.fileInput.click() },
    { label: "Browse WanGP outputs…", action: () => app.bin.browse() },
    "-",
    { label: "Project settings", action: () => { M.clearSelection(); state.selectedMedia = null; app.docks.show("inspector"); bus.emit("selection"); } },
    { label: "Render final…", action: () => openRenderDialog(app) },
    { label: "Export…", kbd: K("Ctrl+E"), action: () => openExportDialog(app) },
    { label: "Compress the timeline…", title: "Send the timeline (or its in to out part) to the Compress page", action: () => sendToCompress(app, "timeline") },
    "-",
    { label: "Export timeline for Premiere / Resolve (XML)…", action: () => exportInterchange("xml") },
    { label: "Export EDL (main track)…", action: () => exportInterchange("edl") },
    { label: "Export OpenTimelineIO (.otio)…", title: "For Resolve 18.5 or later, and other editors through OpenTimelineIO", action: () => exportInterchange("otio") },
    { label: "Import OpenTimelineIO (.otio)…", title: "Opens it as a new timeline in this project, its files used where they are", action: importOtio },
    { label: "Import Showrunner production…", title: "Opens a Showrunner production as a new timeline: its shots, takes, transitions, song, sound, overlays and subtitles", action: openShowrunnerImport },
    { label: "Refresh from Showrunner", title: "Bring in the production's new takes and shots (your edit here is kept)", disabled: !P().showrunner, action: refreshFromShowrunner },
    { label: "Collect project (ZIP with all media)…", action: async () => { await saveNow(); collectProject(); } },
  ];
  if (name === "edit") return [
    { label: "Undo", kbd: K("Ctrl+Z"), action: M.undo, disabled: !M.canUndo() },
    { label: "Redo", kbd: K("Ctrl+Shift+Z"), action: M.redo, disabled: !M.canRedo() },
    "-",
    { label: "Cut", kbd: K("Ctrl+X"), action: () => copy(true) },
    { label: "Copy", kbd: K("Ctrl+C"), action: () => copy() },
    { label: "Paste at playhead", kbd: K("Ctrl+V"), action: paste },
    { label: "Delete", kbd: "Del", action: () => deleteSelection(false) },
    { label: "Ripple delete", kbd: "Shift+Del", action: () => deleteSelection(true) },
    "-",
    { label: "Split at playhead", kbd: K("Ctrl+B"), action: splitAtPlayhead },
    { label: "Select all", kbd: K("Ctrl+A"), action: () => M.select(P().clips.map(c => c.id)) },
    { label: "Deselect all", kbd: "Esc", action: () => { M.clearSelection(); state.range = null; bus.emit("range"); } },
    { label: "Link / unlink clips", kbd: K("Ctrl+L"), action: linkToggle },
    "-",
    { label: "Add transitions at playhead", kbd: K("Ctrl+T"), action: () => app.transitions.applyAtPlayhead() },
    { label: "Copy grade", kbd: K("Ctrl+Alt+C"), action: copyGrade },
    { label: "Paste grade", kbd: K("Ctrl+Alt+V"), action: pasteGrade },
    "-",
    { label: "Add marker", kbd: "Shift+M", action: addMarker },
    { label: "Freeze frame at playhead", kbd: "Shift+F", action: freezeFrame },
    { label: "Send the frame at the playhead to the Video Generator", submenu: playheadSendItems() },
    { label: "Reverse selected clips", kbd: "Shift+R", action: toggleReverse },
    { label: "Add title at playhead", kbd: "Shift+T", action: () => app.effects.addGenerator(M.TITLE_MEDIA.id) },
    { label: "Detect shots in selected clip…", kbd: "Shift+D", action: detectShots },
    { label: "Generation presets…", title: "Save the Media Generator's settings as presets, and choose which one generations use", action: () => openPresetManager() },
    { label: "Compare clips with current WanGP settings…", title: "Which generated clips were made with different settings (model, steps, LoRAs…) than the Media Generator has now", action: () => openDrift(app) },
    { label: "Insert gap at playhead…", title: "Move everything from the playhead on later (clips running through it are split)", action: async () => {
      const v = await prompt_("Insert gap at playhead", "Seconds of gap", "2");
      const sec = parseFloat(v);
      if (!Number.isFinite(sec) || sec <= 0) return;
      M.edit("Insert gap", () => M.insertGap(state.playhead, sec));
      if (P().magnetic) toast("Magnetic mode closes gaps on V1: turn it off (M) to keep a gap there", "warn", 6000);
    } },
    { label: "Captions…", action: () => app.docks.show("captions") },
    generatingAll() ? { label: "Stop Generate all", action: stopAll } : { label: `Generate all blocks${M.blocks().length ? ` (${M.blocks().length})` : ""}`, disabled: !M.blocks().length, action: () => generateAll(app) },
    { label: "Normalise loudness of selected clips…", action: () => openNormalise(app) },
    { label: "Duck selected clips under dialogue…", action: () => openDuck(app) },
    { label: "Turn selected clips off / on", kbd: "Shift+E", action: toggleEnabled },
    "-",
    { label: "Mark in", kbd: "I", action: setIn },
    { label: "Mark out", kbd: "O", action: setOut },
    { label: "Clear in / out", kbd: "Alt+X", action: clearInOut },
  ];
  if (name === "view") return [
    ...app.docks.menuItems(),
    "-",
    { label: "Layout", submenu: layoutItems() },
    { label: "Interface size, density and help…", action: () => openUiPopover($("btnUi")) },
    { label: app.popout?.open ? "Bring the viewer back" : "Pop out the viewer", action: () => app.popout.toggle() },
    "-",
    { label: clockMode_() === "frames" ? "Clock: show timecode" : "Clock: show frame count", title: "Show times on the timeline and viewer as hh:mm:ss:ff or as a frame count (or click the clock)", action: () => bus.emit("toggle-clock") },
    { label: "Reload the viewer", title: "Start every video and audio player afresh (for a clip that shows black or has gone silent)", action: () => { app.playback.reloadViewer("menu"); toast("Viewer reloaded"); } },
    { label: "Audio scrubbing", check: app.playback.scrubAudio, action: () => { app.playback.scrubAudio = !app.playback.scrubAudio; localStorage.setItem("ve_scrub", app.playback.scrubAudio ? "1" : "0"); } },
    { label: "Crop handles on the viewer", kbd: "C", check: app.overlay.cropMode, action: () => app.overlay.setCropMode(!app.overlay.cropMode) },
    { label: "Show final renders", check: !!P()?.settings?.showFinal, action: () => { showFinals(!P().settings.showFinal); toast(P().settings.showFinal ? "Showing final renders (clips whose final is out of date stay on their draft)" : "Showing drafts"); } },
    { label: "Snap cuts to H3's 17-frame grid", check: state.h3Snap, action: () => { state.h3Snap = !state.h3Snap; localStorage.setItem("ve_h3snap", state.h3Snap ? "1" : "0");
      toast(state.h3Snap ? "Cuts on WanGP clips snap to H3's 17-frame grid, so extends and prepends from them stay latent grade" : "H3 grid snapping off"); } },
    "-",
    { label: "Zoom in", kbd: "+", action: () => app.timeline.setZoom(app.timeline.pps * 1.4) },
    { label: "Zoom out", kbd: "-", action: () => app.timeline.setZoom(app.timeline.pps / 1.4) },
    { label: "Zoom to fit", kbd: "\\", action: () => app.timeline.zoomToFit() },
    "-",
    { label: "Reset this page's layout", action: () => app.docks.reset() },
  ];
  return [
    { label: "Keyboard shortcuts", kbd: "?", action: showShortcuts },
    { label: "About the editor", action: () => modal({ title: "Video Editor", narrow: true, body: el("div", {},
      el("p", {}, "A multi-track editor inside WanGP. Previews use lightweight proxies; exports render from the original files on " + (app.status.device || "the GPU") + "."),
      el("p.dim", {}, `Projects and cache: ${app.status.data_root || "?"}`)), buttons: ["spacer", { label: "Close" }] }) },
  ];
}

// The Layout menu: the built-in layout of each page, the ones saved under a name, and saving, renaming and sharing them.
function layoutItems() {
  const docks = app.docks;
  const page = docks.page;
  const current = (docks.layout.name || "").replace(/ \(changed\)$/, "");
  const keys = { edit: "Shift+4", colour: "Shift+6", audio: "Shift+7" };
  const saved = docks.savedLayouts();
  const apply = (s) => { if (s.page !== docks.page) app.setPage(s.page); docks.applyLayout(s.name); syncLayoutLabel(); toast(`Layout “${s.name}”`); };
  return [
    { head: "Built in" },
    ...Object.entries(PAGE_NAMES).map(([p, label]) => ({ label, kbd: keys[p], check: p === page && !current,
      action: () => { app.setPage(p); if (docks.layout.name) { docks.reset(); syncLayoutLabel(); } } })),
    { head: saved.length ? "Mine" : "Mine · none saved yet" },
    ...saved.map(s => ({ label: `${s.name}${s.page !== page ? `  (${PAGE_NAMES[s.page]})` : ""}`, check: s.page === page && s.name === current, action: () => apply(s) })),
    "-",
    { label: "Save this layout as…", action: async () => {
      const name = await prompt_("Save layout", `A name for this ${PAGE_NAMES[page]} page layout`, current || "My layout");
      if (!name) return;
      docks.saveLayoutAs(name.slice(0, 60)); syncLayoutLabel(); toast(`Saved layout “${name}”`);
    } },
    current ? { label: `Update “${current}”`, action: () => { docks.saveLayoutAs(current); syncLayoutLabel(); toast(`Updated “${current}”`); } } : null,
    saved.length ? { label: "Rename or delete", submenu: saved.map(s => ({ label: s.name, submenu: [
      { label: "Rename…", action: async () => { const n = await prompt_("Rename layout", "New name", s.name); if (n && !docks.renameLayout(s.name, n)) toast("That name is taken", "warn"); syncLayoutLabel(); } },
      { label: "Delete", action: async () => { if (await confirm_("Delete layout", `Delete the layout “${s.name}”?`, "Delete")) { docks.deleteLayout(s.name); syncLayoutLabel(); } } }] })) } : null,
    { label: `Reset the ${PAGE_NAMES[page]} page's layout`, action: () => { docks.reset(); syncLayoutLabel(); } },
    "-",
    { label: "Export layouts…", action: () => {
      const blob = new Blob([JSON.stringify(docks.exportLayouts(), null, 1)], { type: "application/json" });
      const a = el("a", { href: URL.createObjectURL(blob), download: "video-editor-layouts.json" });
      document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } },
    { label: "Import layouts…", action: () => {
      const input = el("input", { type: "file", accept: ".json,application/json" });
      input.onchange = async () => {
        try { const n = docks.importLayouts(JSON.parse(await input.files[0].text())); toast(`Imported ${n} layout${n === 1 ? "" : "s"}`); }
        catch (e) { toast(`Couldn't import: ${e.message}`, "error"); }
      };
      input.click();
    } },
  ];
}
function syncLayoutLabel() { if (app.docks) $("layoutName").textContent = app.docks.layoutLabel(); }
function syncProjectInfo() {
  if (!P()) return;
  const tl = M.timelineList?.().find(t => t.active);
  const s = P().settings;
  $("projectInfo").textContent = `${tl && M.timelineList().length > 1 ? `${tl.name} · ` : ""}${s.width}×${s.height} · ${s.fps} fps`;
}

function openMenu(btn) {
  // clicking the open menu's button again closes it
  if (btn.classList.contains("open") && document.querySelector("#menuLayer .menu")) { closeMenu(); return; }
  const r = btn.getBoundingClientRect();
  showMenu(r.left, r.bottom + 2, menuItems(btn.dataset.menu));
  btn.classList.add("open");
}

function laneItems(clip, row) {
  const kind = row.kind;
  const current = app.timeline.lane(clip, row);
  const items = [];
  for (const [name, def] of Object.entries(M.KEYABLE)) {
    if (!(def.kind === kind || def.kind === "any")) continue;
    if (name === "speed" && M.isStill(clip)) continue;
    const n = M.keysOf(clip, name).length;
    items.push({ label: `${def.label}${n ? `  (${n})` : ""}`, check: current === name,
      action: () => { const c = M.getClip(clip.id); if (c) { c.lane = name; bus.emit("change"); } } });
  }
  const label = M.KEYABLE[current]?.label;
  return [{ label: `Show keyframes for${label ? `: ${label}` : ""}`, submenu: items }];
}

// Compound clips: make one from the selection, open or close one, break one apart.
function compoundItems(clip) {
  const cp = M.compoundOf(clip);
  if (cp) {
    const members = M.compoundMembers(cp.id).map(c => c.id);
    return ["-",
      cp.open ? { label: "Close compound clip", action: () => { M.edit("Close compound clip", () => M.setCompoundOpen(cp.id, false)); M.select(members); } }
              : { label: "Open compound clip", kbd: "Double-click", action: () => { M.edit("Open compound clip", () => M.setCompoundOpen(cp.id, true)); M.select([clip.id]); } },
      { label: "Break apart compound clip", action: () => { M.edit("Break apart compound clip", () => M.breakCompound(cp.id)); M.select(members); } }];
  }
  const ids = [...state.selection];
  const why = M.compoundProblem(ids);
  return ["-", { label: ids.length > 1 ? "Make compound clip from selection" : "Make compound clip", disabled: !!why, title: why || "",
    action: () => { const made = M.edit("Make compound clip", () => M.makeCompound(ids)); if (made) M.select(M.compoundMembers(made.id).map(c => c.id)); } }];
}

function contextMenu(x, y, hit) {
  if (hit.area === "marker") {
    const m = hit.marker;
    showMenu(x, y, [
      { head: m.name || "Marker" },
      { label: "Rename…", action: () => editMarker(m.id) },
      ...M.MARKER_COLORS.map((c, i) => ({ label: ["Blue", "Red", "Yellow", "Green", "Purple", "Orange", "White"][i], check: m.color === c,
        action: () => M.edit("Marker colour", () => { const x = M.getMarker(m.id); if (x) x.color = c; }) })),
      "-",
      { label: "Delete marker", action: () => M.edit("Delete marker", () => M.removeMarker(m.id)) },
    ]);
    return;
  }
  if (hit.area === "auto") {
    const trackId = hit.row.track.id;
    if (hit.zone === "key") {
      const key = M.trackKeys(hit.row.track)[hit.index];
      showMenu(x, y, [
        { head: "Automation keyframe · ease to next" },
        ...CURVES.map(([id, label]) => ({ label, check: (key.ease || "linear") === id, action: () => M.edit("Automation ease", () => M.setTrackKeyEase(trackId, hit.index, id)) })),
        "-",
        { label: "Delete keyframe", action: () => M.edit("Delete automation keyframe", () => M.removeTrackKey(trackId, hit.index)) },
      ]);
    } else {
      showMenu(x, y, [
        { label: "Add automation keyframe here", kbd: "Ctrl+click", action: () => M.edit("Add automation keyframe", () => M.setTrackKeyAt(trackId, Math.max(0, hit.t), M.trackGainDb(hit.row.track, Math.max(0, hit.t)))) },
        { label: "Clear track automation", disabled: !M.trackKeys(hit.row.track).length, action: () => M.edit("Clear automation", () => M.clearTrackKeys(trackId)) },
        { label: "Hide automation", action: () => M.edit("Hide automation", () => { const t = M.getTrack(trackId); if (t) t.showAuto = false; }) },
      ]);
    }
    return;
  }
  if (hit.area === "clip" && hit.zone === "key") {
    const clip = hit.clip, lane = hit.lane, index = hit.keyIndex;
    const key = M.keysOf(clip, lane)[index];
    if (!key) return;
    showMenu(x, y, [
      { head: `${M.KEYABLE[lane].label} keyframe · ease to next` },
      ...CURVES.map(([id, label]) => ({ label, check: (key.ease || "linear") === id, action: () => M.edit("Keyframe ease", () => M.setKeyEase(clip.id, lane, index, id)) })),
      "-",
      { label: "Go to keyframe", action: () => { app.playback.pause(); app.playback.seek(clip.start + key.t); } },
      { label: "Delete keyframe", action: () => M.edit("Delete keyframe", () => M.removeKey(clip.id, lane, index)) },
    ]);
    return;
  }
  if (hit.area === "clip" && (hit.zone === "fadeIn" || hit.zone === "fadeOut")) {
    const clip = hit.clip, a = hit.compoundAudio ? "a" : "";   // a compound clip's sound has fades of its own
    const which = a ? (hit.zone === "fadeIn" ? "aFadeIn" : "aFadeOut") : hit.zone;
    const field = a ? (hit.zone === "fadeIn" ? "aFadeInCurve" : "aFadeOutCurve") : hit.zone === "fadeIn" ? "fadeInCurve" : "fadeOutCurve";
    showMenu(x, y, [
      { head: hit.zone === "fadeIn" ? "Fade in shape" : "Fade out shape" },
      ...FADE_CURVES.map(([id, label]) => ({ label, check: (clip[field] || "linear") === id, action: () => M.edit("Fade shape", () => {
        for (const c of [M.getClip(clip.id), ...(state.linked ? M.partners(clip) : [])]) if (c) c[field] = id;
      }) })),
      "-",
      { label: "Remove fade", action: () => M.edit("Remove fade", () => { const c = M.getClip(clip.id); if (c) c[which] = 0; }) },
    ]);
    return;
  }
  if (hit.area === "clip" && hit.zone === "line") {
    const clip = hit.clip, lane = hit.lane;
    const tau = M.snapFrame(Math.max(0, Math.min(M.clipDur(clip), hit.t - clip.start)));
    showMenu(x, y, [
      { label: "Add keyframe here", kbd: "Ctrl+click", action: () => M.edit("Add keyframe", () => M.setKeyAt(clip.id, lane, tau, M.prop(clip, lane, tau))) },
      { label: `Clear ${M.KEYABLE[lane].label.toLowerCase()} keyframes`, disabled: !M.keysOf(clip, lane).length,
        action: () => M.edit("Clear keyframes", () => M.clearKeys(clip.id, lane, M.prop(clip, lane, Math.max(0, Math.min(M.clipDur(clip), state.playhead - clip.start))))) },
      "-",
      ...laneItems(clip, hit.row),
    ]);
    return;
  }
  if (hit.area === "clip" && hit.clip.block) {
    // a block waiting to be generated
    const clip = hit.clip, plan = planFor(clip);
    showMenu(x, y, [
      { head: plan.mode === "extend" ? `Block: continues out of ${plan.lead.name || "the clip before"}`
        : clip.block.cont !== false && M.clipsOn(clip.trackId).some(c => c.block && Math.abs(M.clipEnd(c) - clip.start) < 1e-3) ? "Block: continues out of the block before, once that's generated"
        : "Block: a new shot" },
      { label: "Generate this block…", action: () => generateBlock(app, clip) },
      { label: "Edit block…", action: () => blockDialog(app, { block: clip }) },
      "-",
      generatingAll() ? { label: "Stop Generate all", action: stopAll } : { label: `Generate all blocks (${M.blocks().length})`, action: () => generateAll(app) },
      "-",
      { label: "Delete block", kbd: "Del", action: () => deleteSelection(false) },
    ]);
    return;
  }
  if (hit.area === "clip") {
    const clip = hit.clip;
    showMenu(x, y, [
      { label: "Split at playhead", kbd: K("Ctrl+B"), action: splitAtPlayhead },
      { label: "Delete", kbd: "Del", action: () => deleteSelection(false) },
      { label: "Ripple delete", kbd: "Shift+Del", action: () => deleteSelection(true) },
      "-",
      { label: "Cut", action: () => copy(true) },
      { label: "Copy", action: () => copy() },
      { label: clip.linkId ? "Unlink (detach the sound)" : "Link selected", kbd: K("Ctrl+L"), action: linkToggle },
      { label: clip.disabled ? "Turn clip on" : "Turn clip off", kbd: "Shift+E", action: toggleEnabled },
      { label: "Clip colour", submenu: [
        ...M.CLIP_COLOURS.map(([name, col]) => ({ label: name[0].toUpperCase() + name.slice(1), swatch: col, check: clip.label === name,
          action: () => M.edit("Clip colour", () => M.setClipLabel(new Set([...state.selection, clip.id]), name)) })),
        "-", { label: "None", disabled: !clip.label, action: () => M.edit("Clip colour", () => M.setClipLabel(new Set([...state.selection, clip.id]), null)) }] },
      replaceItem(clip, hit.row),
      hit.row.kind === "video" && M.mediaOf(clip)?.kind === "video" ? { label: "Stabilise…", action: () => openStabilise(clip) } : null,
      hit.row.kind === "video" && canEnhance(clip) ? { label: "Enhance…", title: "Upscale it or apply DLSS 5 Neural Rendering (or another of WanGP's upscalers), previewed first, and keep the result as a take",
        action: () => openEnhance(app, clip.id) } : null,
      audioClipsOf([...state.selection, clip.id]).length ? { label: "Audio", submenu: [
        { label: "Normalise loudness…", action: () => { if (!state.selection.has(clip.id)) M.select([clip.id]); openNormalise(app); } },
        hit.row.kind === "audio" ? { label: "Duck under dialogue…", title: "Lower this clip while someone speaks on the other audio tracks", action: () => { if (!state.selection.has(clip.id)) M.select([clip.id]); openDuck(app); } } : null] } : null,
      "-",
      { label: "Reset speed to 100%", disabled: M.isStill(clip), action: () => M.edit("Reset speed", () => M.setSpeed([...state.selection], 1)) },
      { label: clip.reverse ? "Play forwards" : "Reverse", kbd: "Shift+R", disabled: M.isStill(clip), action: toggleReverse },
      hit.row.kind === "video" ? { label: "Freeze frame at playhead", kbd: "Shift+F", disabled: M.isStill(clip), action: freezeFrame } : null,
      hit.row.kind === "video" ? { label: "Detect shots…", kbd: "Shift+D", disabled: M.isStill(clip), action: () => openShotDetect(app, clip.id) } : null,
      ...regenItems(clip, hit.row),
      hit.row.kind === "video" ? { label: "Send to the Video Generator", submenu: clipSendItems(clip, M.mediaOf(clip)?.kind === "video" && !M.isStill(clip)) } : null,
      hit.row.kind === "video" && M.mediaOf(clip)?.has_metadata && !M.isStill(clip) ? { label: "Split at sliding windows", action: () => app.regen.splitWindows(clip.id) } : null,
      ...compoundItems(clip),
      hit.row.kind === "video" && hit.row.track.id === M.primaryId() ? { label: state.selection.size > 1 ? "Render final (selected clips)…" : "Render final (this clip)…",
        disabled: M.isStill(clip), action: () => openRenderDialog(app, { clipIds: new Set(state.selection) }) } : null,
      hit.row.kind === "video" ? { label: "Grade & effects", submenu: [
        { label: "Copy grade", kbd: K("Ctrl+Alt+C"), action: copyGrade },
        { label: "Paste grade", kbd: K("Ctrl+Alt+V"), action: pasteGrade },
        "-",
        { label: "Copy effects", disabled: !(clip.effects || []).length, action: copyEffects },
        { label: "Paste effects", disabled: !state.effectsClipboard, action: pasteEffects },
        { label: "Remove all effects", disabled: !(clip.effects || []).length, action: removeEffects }] } : null,
      "-",
      M.isGenerator(clip) ? null : { label: "Show in media bin", action: () => { state.selectedMedia = clip.mediaId; app.docks.show("media"); bus.emit("media"); } },
      { label: "Properties", action: () => app.docks.show("inspector") },
      "-",
      "-",
      { label: state.selection.size > 1 ? "Export selected clips…" : "Export this clip…", title: "Export it on its own (with its sound, effects and grade)",
        action: () => openExportDialog(app, { clips: state.selection.has(clip.id) ? [...state.selection] : [clip.id] }) },
      { label: state.selection.size > 1 ? "Compress selected clips" : "Compress this clip", title: "Send it to the Compress page, to make a small file of it (to a target size)",
        action: () => sendToCompress(app, state.selection.has(clip.id) ? [...state.selection] : [clip.id]) },
      "-",
      ...laneItems(clip, hit.row),
    ].filter(Boolean));
  } else if (hit.area === "transition") {
    showMenu(x, y, [
      { label: "Delete transition", action: () => deleteSelection(false) },
      { label: "Properties", action: () => app.docks.show("inspector") },
    ]);
  } else {
    const gap = hit.row && hit.row.kind === "video" ? M.gapAt(hit.row.track.id, hit.t) : null;
    const fill = gap && (gap.prev || gap.next) ? { label: gap.prev && gap.next ? "Fill gap with a generation, joining both clips…" : "Fill with a generation…",
      action: () => openGenerate(app, "fill", { trackId: hit.row.track.id, t: hit.t }) } : null;
    const fresh = hit.row && hit.row.kind === "video" && gap ? { label: "Generate a new shot here…", action: () => openGenerate(app, "new", { trackId: hit.row.track.id, t: hit.t }) } : null;
    const block = hit.row && hit.row.kind === "video" && gap ? { label: "Add a block to generate here…", title: "Plan a shot here (a prompt and a length) and generate it later, or with all the others", action: () => blockDialog(app, { trackId: hit.row.track.id, t: hit.t }) } : null;
    showMenu(x, y, [
      fresh, fill, block, fresh || fill || block ? "-" : null,
      { label: "Paste at playhead", disabled: !state.clipboard, action: paste },
      state.range ? { label: "Delete range", action: () => deleteSelection(false) } : null,
      state.range ? { label: "Ripple delete range", action: () => deleteSelection(true) } : null,
      state.range ? { label: "Set in/out from range", action: () => M.edit("Set in/out", () => { P().inPoint = state.range.start; P().outPoint = state.range.end; }) } : null,
      "-",
      { label: "Add video track", action: () => M.edit("Add track", () => M.addTrack("video")) },
      { label: "Add audio track", action: () => M.edit("Add track", () => M.addTrack("audio")) },
    ].filter(Boolean));
  }
}

function showShortcuts() {
  const rows = [
    ["Shift+4 / 5 / 6 / 7 / 8", "Edit, Generate, Colour, Audio and Compress pages"], ["Space", "Play / pause"], ["J / K / L", "Shuttle back / stop / forward (press again for 2x, 4x, 8x)"], ["← / →", "Previous / next frame (Shift: 1 second)"],
    ["Shift+D", "Detect shots in the selected clip"], ["Shift+M", "Add a marker"], ["Shift+F", "Freeze frame at the playhead"], ["Shift+R", "Reverse selected clips"], ["Shift+T", "Add a title"], ["C", "Crop handles on the viewer"],
    ["↑ / ↓", "Previous / next edit point"], ["Home / End", "Start / end of timeline"], ["I / O, Alt+X", "Mark in / out, clear"],
    [K("Ctrl+= / Ctrl+− / Ctrl+0"), "Interface size up / down / back to 100%"], ["V / B / T / R", "Select / Blade / Trim / Range tool"], ["Shift+E", "Turn selected clips off / on"], ["Q / W", "Ripple-trim the clip's start / end to the playhead"], [K("Alt+← / →"), "Nudge selected clips a frame (Shift: 10)"], ["S / M", "Snapping / Magnetic timeline"], [K("Ctrl+Shift+L"), "Linked selection"],
    [K("Ctrl+B"), "Split at playhead (selected clips, or all)"], ["Del / Shift+Del", "Delete / ripple delete (clips, range or transition)"],
    [K("Ctrl+C / X / V"), "Copy / cut / paste at playhead"], [K("Ctrl+Z / Ctrl+Shift+Z"), "Undo / redo"], [K("Ctrl+A"), "Select all"],
    [K("Ctrl+L"), "Link / unlink selected clips"], [K("Ctrl+T"), "Transitions at the cut under the playhead"],
    [K("Ctrl+Alt+C / V"), "Copy / paste grade"], ["+ / - / \\", "Zoom in / out / fit"], [K("Ctrl+wheel") + " / pinch", "Zoom the timeline"], ["Two fingers", "Scroll the timeline (trackpad)"],
    ["Middle-drag", "Pan the timeline"], ["Alt+drag clip edge", "Trim one side of a linked clip"], [K("Ctrl+E / Ctrl+I"), "Export / import"], [K("Ctrl+S"), "Save now"],
    ["Shift+click (Blade)", "Cut every track at that point"], ["Shift-drag a wheel", "Fine colour adjustment"],
  ];
  modal({ title: "Keyboard shortcuts", body: el("div.shortcuts", {}, rows.flatMap(([k, v]) => [el("span", {}, el("kbd", {}, k)), el("span", {}, v)])), buttons: ["spacer", { label: "Close" }] });
}

// ------------------------------------------------------------------ keyboard
// Space plays / pauses from anywhere in the editor except text boxes. A focused button, checkbox, slider or dropdown
// would otherwise take the key (a focused Play button would even toggle twice), so it loses focus first.
function isTextEntry(target) {
  return !!target && ((target.tagName === "INPUT" && !["range", "checkbox", "button", "radio", "color"].includes(target.type)) || target.tagName === "TEXTAREA" || target.isContentEditable);
}
function spaceToggles(e) {
  if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || !P()) return false;
  if (e.target?.closest?.(".source-viewer")) return false;   // the media bin's source viewer plays its own clip
  if (isTextEntry(e.target) || document.querySelector(".modal-backdrop")) return false;
  e.preventDefault(); e.stopPropagation();
  if (!e.repeat) {
    const t = e.target;
    if (t && t !== document.body && typeof t.blur === "function" && t.matches?.("button, select, input, [tabindex]")) t.blur();
    app.playback.toggle();
  }
  return true;
}

function onKey(e) {
  if (e.defaultPrevented && e.key === " ") return;   // handled by spaceToggles
  if (isTyping(e) || !P()) return;
  if (document.querySelector(".modal-backdrop")) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key;
  const pb = app.playback;
  const handled = () => { e.preventDefault(); e.stopPropagation(); };
  if (ctrl && key.toLowerCase() === "s") { handled(); saveNow(); return; }
  if (ctrl && !e.altKey && (key === "=" || key === "+")) { handled(); stepSize(1); return; }
  if (ctrl && !e.altKey && (key === "-" || key === "_")) { handled(); stepSize(-1); return; }
  if (ctrl && !e.altKey && key === "0") { handled(); stepSize(0); return; }
  if (state.readOnly) return;
  if (ctrl && !e.altKey && key.toLowerCase() === "z") { handled(); e.shiftKey ? M.redo() : M.undo(); return; }
  if (ctrl && key.toLowerCase() === "y") { handled(); M.redo(); return; }
  if (ctrl && e.altKey && key.toLowerCase() === "c") { handled(); copyGrade(); return; }
  if (ctrl && e.altKey && key.toLowerCase() === "v") { handled(); pasteGrade(); return; }
  if (ctrl && key.toLowerCase() === "c") { handled(); copy(); return; }
  if (ctrl && key.toLowerCase() === "x") { handled(); copy(true); return; }
  if (ctrl && key.toLowerCase() === "v") { handled(); paste(); return; }
  if (ctrl && key.toLowerCase() === "a") { handled(); M.select(P().clips.map(c => c.id)); return; }
  if (ctrl && (key.toLowerCase() === "b" || key.toLowerCase() === "k")) { handled(); splitAtPlayhead(); return; }
  if (ctrl && e.shiftKey && key.toLowerCase() === "l") { handled(); toggleLinked(); return; }
  if (ctrl && key.toLowerCase() === "l") { handled(); linkToggle(); return; }
  if (ctrl && key.toLowerCase() === "t") { handled(); app.transitions.applyAtPlayhead(); return; }
  if (ctrl && key.toLowerCase() === "e") { handled(); openExportDialog(app); return; }
  if (ctrl && key.toLowerCase() === "i") { handled(); app.bin.fileInput.click(); return; }
  if (ctrl) return;
  if (e.shiftKey && !e.altKey && ["Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"].includes(e.code)) { handled(); app.setPage({ Digit4: "edit", Digit5: "generate", Digit6: "colour", Digit7: "audio", Digit8: "compress", Digit9: "cast" }[e.code]); return; }
  if (["compress", "generate", "cast"].includes(document.body.dataset.page)) return;   // the timeline's keys don't reach past the Compress page
  if (e.altKey && key.toLowerCase() === "x") { handled(); clearInOut(); return; }
  switch (key) {
    case " ": handled(); pb.toggle(); break;
    case "k": case "K": handled(); pb.shuttle(0); break;
    case "l": case "L": handled(); pb.shuttle(1); break;
    case "j": case "J": handled(); pb.shuttle(-1); break;
    case "c": case "C": handled(); app.overlay.setCropMode(!app.overlay.cropMode); break;
    case "ArrowLeft": handled(); if (e.altKey) nudge(e.shiftKey ? -10 : -1); else e.shiftKey ? (pb.pause(), pb.seek(state.playhead - 1)) : pb.step(-1); break;
    case "ArrowRight": handled(); if (e.altKey) nudge(e.shiftKey ? 10 : 1); else e.shiftKey ? (pb.pause(), pb.seek(state.playhead + 1)) : pb.step(1); break;
    case "q": case "Q": if (!e.shiftKey) { handled(); trimToPlayhead("start"); } break;
    case "w": case "W": if (!e.shiftKey) { handled(); trimToPlayhead("end"); } break;
    case "ArrowUp": handled(); jumpEdit(-1); break;
    case "ArrowDown": handled(); jumpEdit(1); break;
    case "Home": handled(); pb.pause(); pb.seek(0); break;
    case "End": handled(); pb.pause(); pb.seek(M.timelineEnd()); break;
    case "i": case "I": handled(); setIn(); break;
    case "o": case "O": handled(); setOut(); break;
    case "v": case "V": handled(); setTool("select"); break;
    case "b": case "B": handled(); setTool("blade"); break;
    case "r": case "R": handled(); e.shiftKey ? toggleReverse() : setTool("range"); break;
    case "s": case "S": handled(); toggleSnap(); break;
    case "m": case "M": handled(); e.shiftKey ? addMarker() : toggleMagnetic(); break;
    case "f": case "F": if (e.shiftKey) { handled(); freezeFrame(); } break;
    case "t": case "T": handled(); if (e.shiftKey) app.effects.addGenerator(M.TITLE_MEDIA.id); else setTool("trim"); break;
    case "d": case "D": if (e.shiftKey) { handled(); detectShots(); } break;
    case "Delete": case "Backspace": handled(); deleteSelection(e.shiftKey); break;
    case "e": case "E": if (e.shiftKey) { handled(); toggleEnabled(); } break;
    case "Escape": M.clearSelection(); state.range = null; bus.emit("range"); break;
    case "+": case "=": handled(); app.timeline.setZoom(app.timeline.pps * 1.4); break;
    case "-": case "_": handled(); app.timeline.setZoom(app.timeline.pps / 1.4); break;
    case "\\": handled(); app.timeline.zoomToFit(); break;
    case "?": handled(); showShortcuts(); break;
    default: break;
  }
}

// ------------------------------------------------------------------ status line & viewer message
function updateInfo() {
  if (!P()) return;
  const n = state.selection.size;
  const parts = [];
  if (state.range && state.range.end > state.range.start) parts.push(`Range ${timecode(state.range.start, M.fps())} – ${timecode(state.range.end, M.fps())}  (Del lifts, Shift+Del ripples)`);
  else if (state.selTransition) parts.push("Transition selected");
  else if (n) parts.push(`${n} clip${n > 1 ? "s" : ""} selected`);
  parts.push(`${P().settings.width}×${P().settings.height} · ${P().settings.fps} fps`);
  if (P().magnetic) parts.push("Magnetic");
  $("tlInfo").textContent = parts.join("   ·   ");
  $("tcDuration").textContent = clock(M.timelineEnd(), M.fps());
  $("viewerMsg").textContent = P().clips.length ? "" : (Object.keys(P().media).length ? "Drag media from the bin onto the timeline" : "Import media to get started (File → Import, or Browse outputs)");
}

const ZOOM_MAX = 13.5;
function zoomToSlider(pps) { return Math.round(Math.log2(Math.max(1, pps)) / ZOOM_MAX * 1000); }

// ------------------------------------------------------------------ boot
async function main() {
  applyUi();          // interface size, density and help text first: the panels' sizes depend on them
  app.status = await api("api/status").catch(() => ({}));
  try { app.renderer = new Renderer($("previewCanvas")); }
  catch (e) { $("viewerMsg").textContent = `Preview unavailable: ${e.message}`; throw e; }
  app.playback = new Playback(app.renderer, $("viewerStage"));
  if (app.renderer.software) {
    console.warn("[Video Editor] the viewer is drawn without a GPU:", app.renderer.gpu);
    toast(`This window has no GPU acceleration (drawing with ${app.renderer.gpu || "a software renderer"}), so playback will stutter, go black and drop sound. If it's the WanGP Manager, check its GPU / hardware acceleration setting, or open the editor in a browser.`, "warn", 20000);
  }
  // the viewer's WebGL dropped (a heavy GPU job): it normally comes back by itself; say so if it doesn't
  app.renderer.onLost = () => setTimeout(() => {
    diag("webgl context lost", { restored: !app.renderer.lost });
    if (app.renderer.lost) toast("The viewer lost its GPU context and hasn't got it back (the GPU may be busy with a generation). Reload the editor if it stays black.", "warn", 12000);
  }, 5000);
  app.bin = new MediaBin(app);
  app.inspector = new Inspector(app);
  app.colour = new ColourPanel(app);
  app.scopes = new ScopesPanel(app);
  app.mixer = new MixerPanel(app);
  app.transitions = new TransitionsPanel(app);
  app.effects = new EffectsPanel(app);
  app.regen = new RegenJobs(app);
  app.enhanceJobs = new EnhanceJobs(app);
  state.h3Snap = localStorage.getItem("ve_h3snap") === "1";
  initCollapsible(document.body);
  bus.on("regen-jobs", () => app.timeline && app.timeline.draw());
  app.markers = new MarkersPanel(app);
  app.shots = new ShotStrip(app);
  app.picker = new ColourPicker(app);
  app.scrub = new ScrubBar(app);
  // an eyedropper beside every colour field (titles, solids, borders, dips...): pick the colour from the viewer
  const droppers = (root) => root?.querySelectorAll?.("input[type=color]:not([data-dropper])").forEach(inp => { inp.dataset.dropper = "1"; inp.after(eyedropper(app, inp)); });
  new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches("input[type=color]")) droppers(n.parentElement); else droppers(n); } })
    .observe(document.body, { childList: true, subtree: true });
  droppers(document.body);
  app.spectrum = new SpectrumPanel(app);
  app.captions = new CaptionsPanel(app);
  app.cast = new CastPanel(app);
  bus.on("show-panel", (id) => app.docks?.show(id));
  app.compress = new CompressPage(app);
  $("workspace").after(app.compress.node);
  app.genPage = new GeneratePage(app);
  $("workspace").after(app.genPage.node);
  app.castPage = new CastPage(app);
  $("workspace").after(app.castPage.node);
  bus.on("open-cast-page", () => app.castPage.open());
  app.docks = new Docks([
    { id: "media", title: "Media", node: app.bin.node, dock: "left" },
    { id: "effects", title: "Effects", short: "FX", node: app.effects.node, dock: "left" },
    { id: "transitions", title: "Transitions", short: "Trans", node: app.transitions.node, dock: "left" },
    { id: "inspector", title: "Inspector", node: app.inspector.node, dock: "right" },
    { id: "colour", title: "Colour", node: app.colour.node, dock: "right" },
    { id: "scopes", title: "Scopes", node: app.scopes.node, dock: "right", onShow: () => { app.scopes.visible = true; app.scopes.update(true); }, onHide: () => { app.scopes.visible = false; } },
    { id: "mixer", title: "Mixer", node: app.mixer.node, dock: "bottom", onShow: () => { app.mixer.visible = true; }, onHide: () => { app.mixer.visible = false; } },
    { id: "markers", title: "Markers", short: "Marks", node: app.markers.node, dock: "left" },
    { id: "captions", title: "Captions", short: "Subs", node: app.captions.node, dock: "left", onShow: () => app.captions.render() },
    { id: "cast", title: "Cast", node: app.cast.node, dock: "left", onShow: () => app.cast.render() },
    { id: "shots", title: "Shots", node: app.shots.node, dock: "hidden", onShow: () => app.shots.render() },
    { id: "spectrum", title: "Analyser", node: app.spectrum.node, dock: "hidden", onShow: () => { app.spectrum.visible = true; }, onHide: () => { app.spectrum.visible = false; } },
  ]);
  // pages: Edit / Colour / Audio, each with its own panel layout (Resolve style); the project, viewer and playback stay
  app.setPage = (page) => {
    if (!["edit", "colour", "audio", "compress", "generate", "cast"].includes(page)) page = "edit";
    document.body.dataset.page = page;
    if (page === "compress" || page === "generate" || page === "cast") app.playback.pause();       // its own page: the editor's panels keep their layout
    else app.docks.setPage(page);
    syncLayoutLabel();
    document.querySelectorAll(".page-btn").forEach(b => b.classList.toggle("active", b.dataset.page === page));
    try { localStorage.setItem("ve_page", page); } catch (_) { /* storage blocked */ }
    bus.emit("page", page);
    if (page === "colour") {
      // grade the shot under the playhead when nothing graded is selected
      const sel = M.editTargets().filter(c => M.trackKind(c.trackId) === "video");
      const cur = app.shots.current();
      if (!sel.length && cur) M.select([cur.id]);
      app.shots.render();
    }
    requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  };
  document.querySelectorAll(".page-btn").forEach(b => b.addEventListener("click", () => app.setPage(b.dataset.page)));
  app.docks.onPanelMenu = (x, y, items) => showMenu(x, y, items);
  app.docks.onPanelsMenu = (x, y) => showMenu(x, y, app.docks.menuItems());
  app.docks.onSaved = syncLayoutLabel;
  syncLayoutLabel();
  $("btnLayout").onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, layoutItems()); };
  $("btnUi").onclick = (e) => openUiPopover(e.currentTarget);
  const syncUiLabel = () => { $("uiSize").textContent = `${Math.round(uiSettings().size * 100)}%`; };
  onUiChange(() => { syncUiLabel(); app.playback.layout(); app.timeline?.resize?.(); });
  syncUiLabel();
  app.popout = new ViewerPopout(app);
  $("btnPopout").onclick = () => app.popout.toggle();
  bus.on("popout", (on) => { $("btnPopout").classList.toggle("active", on); $("btnPopout").title = on ? "Bring the viewer back from its window" : "Pop the viewer out into its own window (for a second monitor)"; });
  app.statusbar = new StatusBar(app, $("statusbar"));
  watchHelp(document.body);
  app.timeline = new Timeline({
    canvas: $("tlCanvas"), wrap: $("tlCanvasWrap"), headers: $("trackHeaders"), headersInner: $("trackHeadersInner"),
    scrollbar: $("tlScrollbar"), scrollInner: $("tlScrollInner"), playback: app.playback,
    onImportFiles: (files, place) => app.bin.importFiles(files, place),
    onContextAction: contextMenu,
  });
  bus.on("open-panel", (id) => app.docks.show(id));
  app.overlay = new TransformOverlay(app, $("viewerStage"));
  app.playback.onNeedReverse = prepareReverse;
  try { app.playback.scrubAudio = localStorage.getItem("ve_scrub") !== "0"; } catch (_) { /* storage blocked */ }
  bus.on("edit-marker", editMarker);
  bus.on("crop-mode", (on) => $("tglCrop").classList.toggle("active", on));
  bus.on("rate", (rate) => { $("rateBadge").textContent = rate === 1 ? "" : `${rate > 0 ? "▶" : "◀"} ${Math.abs(rate)}x`; });
  $("tglCrop").onclick = () => app.overlay.setCropMode(!app.overlay.cropMode);

  // toolbar
  document.querySelectorAll(".menu-btn").forEach(b => {
    b.addEventListener("click", () => openMenu(b));
    b.addEventListener("mouseenter", () => { if (document.querySelector(".menu-btn.open") && !b.classList.contains("open")) openMenu(b); });
  });
  document.querySelectorAll(".tool").forEach(b => b.addEventListener("click", () => setTool(b.dataset.tool)));
  $("tlSelect").onchange = (e) => openTimeline(e.target.value);
  $("btnTlMenu").onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); timelineMenu(r.left, r.bottom + 2); };
  for (const ev of ["project", "change"]) bus.on(ev, () => { syncTimelines(); syncProjectInfo(); });
  bus.on("settings", syncProjectInfo);
  bus.on("edit-block", (id) => { const c = M.getClip(id); if (c?.block) blockDialog(app, { block: c }); });
  $("tglSnap").onclick = toggleSnap;
  $("tglMagnetic").onclick = toggleMagnetic;
  $("tglLink").onclick = toggleLinked;
  $("tglLoop").onclick = () => { app.playback.loop = !app.playback.loop; syncToggles(); };
  $("btnUndo").onclick = M.undo;
  $("btnRedo").onclick = M.redo;
  $("btnExport").onclick = () => openExportDialog(app);
  $("projectTitle").onclick = renameProject;
  $("btnAddTrack").onclick = (e) => { const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom + 2, [
    { label: "Video track", action: () => M.edit("Add track", () => M.addTrack("video")) },
    { label: "Audio track", action: () => M.edit("Add track", () => M.addTrack("audio")) }]); };
  $("btnZoomIn").onclick = () => app.timeline.setZoom(app.timeline.pps * 1.4);
  $("btnZoomOut").onclick = () => app.timeline.setZoom(app.timeline.pps / 1.4);
  $("btnZoomFit").onclick = () => app.timeline.zoomToFit();
  $("zoomSlider").addEventListener("input", (e) => app.timeline.setZoom(Math.pow(2, e.target.value / 1000 * ZOOM_MAX)));
  bus.on("zoom", (pps) => { $("zoomSlider").value = zoomToSlider(pps); });
  $("btnTakeBack").onclick = async () => {
    state.readOnly = false;
    $("takeover").hidden = true;
    await loadProject(P().name);
  };

  // transport
  $("btnPlay").onclick = () => app.playback.toggle();
  $("btnStart").onclick = () => { app.playback.pause(); app.playback.seek(0); };
  $("btnEnd").onclick = () => { app.playback.pause(); app.playback.seek(M.timelineEnd()); };
  $("btnPrevFrame").onclick = () => app.playback.step(-1);
  $("btnNextFrame").onclick = () => app.playback.step(1);
  // full screen takes the whole viewer, transport included, so playback and leaving work without the keyboard
  // the whole editor full screen: WanGP's own Full Screen / Back to WanGP button when WanGP offers one (as Showrunner
  // has), otherwise the browser's full screen
  {
    const host = $("hostButtons");
    try { window.parent !== window && window.frameElement && window.parent.WanGPAddonNavigation?.headerButton(window.frameElement, host, "icon host-btn"); } catch (_) { /* opened on its own */ }
    if (!host.children.length) {
      const icon = (on) => on ? '<svg viewBox="0 0 24 24"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
      const btn = el("button.icon.host-btn", { title: "Full screen editor", onclick: () => {
        if (document.fullscreenElement === document.documentElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
      } });
      btn.innerHTML = icon(false);
      document.addEventListener("fullscreenchange", () => { const on = document.fullscreenElement === document.documentElement; btn.innerHTML = icon(on); btn.title = on ? "Leave full screen" : "Full screen editor"; });
      host.append(btn);
    }
  }
  $("btnFullscreen").onclick = () => { const v = $("viewer"); document.fullscreenElement === v ? document.exitFullscreen() : v.requestFullscreen?.(); };
  document.addEventListener("fullscreenchange", () => {
    const on = document.fullscreenElement === $("viewer");   // (the whole editor full screen is the other button)
    document.body.classList.toggle("viewer-fs", on);
    requestAnimationFrame(() => app.scrub.draw());
    $("btnFullscreen").title = on ? "Leave full screen (Esc)" : "Full screen (Esc to leave)";
    $("btnFullscreen").innerHTML = on ? '<svg viewBox="0 0 24 24"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>'
                                      : '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
    app.playback.layout();
  });
  // viewer size: fit, or a percentage of the project's resolution (remembered per browser)
  try { state.viewerZoom = localStorage.getItem("ve_viewer_zoom") || "fit"; } catch (_) { state.viewerZoom = "fit"; }
  $("viewerZoom").value = state.viewerZoom;
  try { state.viewerQuality = localStorage.getItem("ve_viewer_quality") || "proxy"; } catch (_) { state.viewerQuality = "proxy"; }
  $("viewerQuality").value = state.viewerQuality;
  $("viewerQuality").onchange = (e) => {
    state.viewerQuality = e.target.value;
    try { localStorage.setItem("ve_viewer_quality", state.viewerQuality); } catch (_) { /* ignore */ }
    app.playback.dirty = true;   // the pool swaps each video's source as it's next drawn
  };
  $("viewerZoom").onchange = (e) => { state.viewerZoom = e.target.value; try { localStorage.setItem("ve_viewer_zoom", state.viewerZoom); } catch (_) { /* ignore */ } app.playback.layout(); };
  $("viewerStage").addEventListener("scroll", () => bus.emit("viewer-layout"));
  bus.on("playstate", (playing) => { $("playIcon").innerHTML = playing ? '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path d="M7 4v16l13-8z"/>'; });
  // the viewer's clocks (the selected clip's own shows on the clip, in the timeline)
  const clocks = () => { $("tcCurrent").textContent = clock(state.playhead, M.fps()); $("tcDuration").textContent = clock(M.timelineEnd(), M.fps()); };
  bus.on("time", clocks);
  bus.on("toggle-clock", () => {
    setClockMode(clockMode_() === "frames" ? "tc" : "frames");
    clocks();
    bus.emit("clock");
    app.timeline.draw();
    toast(clockMode_() === "frames" ? "Clock: frame count" : "Clock: timecode");
  });
  $("tcCurrent").style.cursor = "pointer";
  $("tcCurrent").addEventListener("click", () => bus.emit("toggle-clock"));
  for (const name of ["change", "selection", "range", "project"]) bus.on(name, updateInfo);
  bus.on("settings", () => app.playback.layout());
  bus.on("change", () => { if (!loading && P()) { setSaveState("Unsaved changes"); save(); } });

  // keyboard & window
  document.addEventListener("keydown", (e) => { spaceToggles(e); }, true);   // before any focused control sees it
  document.addEventListener("keydown", onKey);
  // a button activates on Space when the key comes up: swallow that too
  document.addEventListener("keyup", (e) => { if (e.key === " " && !isTextEntry(e.target)) e.preventDefault(); }, true);
  // Inside WanGP the editor is in a frame: Space pressed while WanGP's own page has focus (after clicking the tab,
  // say) also plays, as long as the editor is the tab on screen.
  try {
    const host = window.frameElement && window.parent && window.parent.document;
    if (host) host.addEventListener("keydown", (e) => {
      const frame = window.frameElement;
      if (!frame || !frame.isConnected || frame.offsetParent === null || frame.getClientRects().length === 0) return;
      if (e.key === " " && !isTextEntry(e.target) && !e.target.closest?.("select, [role=button], button:not([role=tab])")) spaceToggles(e);
    }, true);
  } catch (_) { /* different origin: nothing to listen to */ }
  document.addEventListener("dragover", (e) => e.preventDefault());
  // files dropped anywhere the bin and timeline don't handle still get imported (into the media bin)
  document.addEventListener("drop", (e) => {
    const handled = e.defaultPrevented;
    e.preventDefault();
    if (!handled && !state.readOnly && e.dataTransfer?.files?.length) app.bin.importFiles([...e.dataTransfer.files]);
  });
  window.addEventListener("beforeunload", () => { if (P() && !state.readOnly) { try { navigator.sendBeacon && fetch(`api/projects/${encodeURIComponent(P().name)}`, { method: "PUT", body: JSON.stringify(P()), headers: { "Content-Type": "application/json" }, keepalive: true }); } catch (_) { /* ignore */ } } });
  window.addEventListener("pointerdown", (e) => { if (!e.target.closest(".menu") && !e.target.closest(".menu-btn")) closeMenu(); }, true);

  // project
  const last = localStorage.getItem("ve_last_project");
  let ok = last ? await loadProject(last) : false;
  if (!ok) {
    const list = await api("api/projects").catch(() => []);
    ok = list.length ? await loadProject(list[0].name) : false;
  }
  if (!ok) { setProject(M.newProject("Untitled")); saveNow(); }
  setTool("select");
  syncToggles();
  updateInfo();
  let page = "edit";
  try { page = localStorage.getItem("ve_page") || "edit"; } catch (_) { /* storage blocked */ }
  app.setPage(page);
  startInbox(app);
  window.veReady = true;
}

main().catch((e) => { console.error(e); toast(`Editor failed to start: ${e.message}`, "error", 10000); throw e; });
