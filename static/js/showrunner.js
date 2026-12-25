// Showrunner (DeepBeepMeep's production app in WanGP): open a production as a timeline, and refresh it later.
// The editor only reads the production. Import lays the chosen takes on V1 where Showrunner's own edit plays them (its
// trims, speed, sound and transitions), keeps every other take as a clip take, turns shots not shot yet into blocks
// (prompt, length, references and the settings Showrunner would generate them with), and brings in the song, sound
// tracks, picture overlays, subtitles, and shot notes as markers. Refresh reads it again: new chosen takes become the
// clip's take (its grade and place kept), blocks whose shot has been shot become clips, new shots go on the end, and
// anything else that changed is reported rather than applied, so the edit made here is kept.
import * as M from "./model.js";
import { P, bus } from "./model.js";
import { el, modal, toast, api, uid } from "./util.js";
import { addCaption } from "./captions.js";
import { mergeShowrunnerCast } from "./cast.js";

const TRANSITION = { crossfade: "dissolve", fade_black: "dip", fade_white: "dip_white" };

export async function openShowrunnerImport() {
  let data;
  try { data = await api("api/showrunner/productions"); } catch (e) { toast(`Couldn't read Showrunner's productions: ${e.message}`, "error", 6000); return; }
  const list = data.productions || [];
  if (!list.length) {
    modal({ title: "Import Showrunner production", narrow: true,
      body: el("div", {}, el("p", {}, data.available ? "There are no productions in Showrunner yet." : "Showrunner's productions folder wasn't found."), el("div.dim.small", {}, data.root || "")),
      buttons: ["spacer", { label: "Close", primary: true }] });
    return;
  }
  let pick = list[0].id;
  const rows = list.map(p => {
    const row = el("label.sr-row", {},
      el("input", { type: "radio", name: "srpick", value: p.id, checked: p.id === pick, onchange: () => { pick = p.id; } }),
      el("div", {}, el("div", {}, p.title), el("div.dim.small", {},
        [`${p.shots} shot${p.shots === 1 ? "" : "s"}`, p.shots ? `${p.shot} shot so far` : null, p.kind ? p.kind.replace(/_/g, " ") : null, p.aspect, p.updated ? String(p.updated).slice(0, 16).replace("T", " ") : null].filter(Boolean).join(" · "))));
    row.addEventListener("dblclick", () => { pick = p.id; go(); m.close(); });
    return row;
  });
  const go = async () => {
    try {
      const res = await api(`api/showrunner/production/${encodeURIComponent(pick)}`);
      const r = buildFromProduction(res);
      const nc = (r.cast?.added.length || 0) + (r.cast?.updated.length || 0);
      toast(`Opened “${res.title}” as a new timeline: ${r.clips} clip${r.clips === 1 ? "" : "s"}${r.blocks ? `, ${r.blocks} block${r.blocks === 1 ? "" : "s"} to generate` : ""}${nc ? `, ${nc} cast member${nc === 1 ? "" : "s"}` : ""}`, "info", 6000);
      if (res.notes?.length) toast(res.notes.join(" · "), "warn", 9000);
      if (r.size && (r.size[0] !== P().settings.width || r.size[1] !== P().settings.height))
        toast(`The shots are ${r.size[0]}×${r.size[1]} and the project is ${P().settings.width}×${P().settings.height}: change it in the Inspector's Project settings if you want them to fill the frame`, "warn", 10000);
    } catch (e) { toast(`Couldn't import the production: ${e.message}`, "error", 8000); }
  };
  const m = modal({ title: "Import Showrunner production",
    body: el("div", {}, el("div.dim.small", { style: { marginBottom: "8px" } }, "Opens as a new timeline. The production itself isn't changed: refresh the timeline later (File → Refresh from Showrunner) to bring in new takes and shots."),
      el("div.sr-list", {}, ...rows)),
    buttons: ["spacer", { label: "Cancel" }, { label: "Import", primary: true, action: () => { go(); } }] });
}

// ---------------------------------------------------------------- building
// Where each shot's picture cuts in the editor: Showrunner overlaps shots by their transition (not on a song); the cut
// goes in the middle of the overlap, so the editor's centred transition shows the same frames.
function cutPlaces(res) {
  return res.shots.map((sh, i) => {
    const prev = res.shots[i - 1], next = res.shots[i + 1];
    const inOv = prev ? Math.max(0, prev.start + prev.dur - sh.start) : 0;
    const outOv = next ? Math.max(0, sh.start + sh.dur - next.start) : 0;
    return { start: sh.start + inOv / 2, end: sh.start + sh.dur - outOv / 2, inOv };
  });
}
function placeShot(sh, vTrack, aTrack, start, end, cutIn, res) {
  const t = sh.take;
  const item = P().media[t.mediaId];
  const made = M.newClipsForMedia(item, vTrack, aTrack, M.snapFrame(start));
  const clip = made[0];
  const speed = t.kind === "image" ? 1 : sh.speed || 1;
  const len = Math.max(M.frameDur(), M.snapFrame(end) - M.snapFrame(start));
  for (const c of made) {
    c.in = t.in + cutIn * speed;
    c.out = c.in + (t.kind === "image" ? len : len * speed);
    c.speed = speed;
  }
  clip.name = sh.title || item.name;
  clip.sr = { production: res.id, shot: sh.id, take: t.id };
  const who = castIds(sh, res);
  if (who.length) clip.cast = who;
  const sound = made[1];
  if (sound && (!sh.sound || res.audioMode === "song")) sound.disabled = true;
  P().clips.push(...made);
  // the shot's other takes, to switch between in the Inspector
  if (sh.takes?.length) {
    clip.takes = [{ id: uid("tk"), mediaId: clip.mediaId, in: clip.in, out: clip.out, label: "Chosen take", sr: t.id,
                    partners: made.slice(1).map(p => ({ id: p.id, mediaId: p.mediaId, in: p.in, out: p.out })), joins: null }];
    clip.takeIndex = 0;
    sh.takes.forEach((o, i) => clip.takes.push(otherTake(clip, o, i + 2)));
  }
  return clip;
}

// the project's members for a shot's Showrunner cast (mergeShowrunnerCast fills res.castIds)
function castIds(sh, res) {
  return (sh.cast || []).map(id => res.castIds?.[id]).filter(Boolean);
}

function otherTake(clip, o, n) {
  const item = P().media[o.mediaId] || {};
  const length = Math.max(M.frameDur(), Math.min(clip.out - clip.in, Math.max(0, (o.length || item.duration || 0) - clip.in) || clip.out - clip.in));
  return { id: uid("tk"), mediaId: o.mediaId, in: clip.in, out: clip.in + length, label: `Showrunner take ${n}`, sr: o.id,
           seed: null, audio: item.has_audio ? "new" : "keep", jobId: null, created: Date.now() };
}

function blockFor(sh, vTrack, start, dur, res) {
  const b = M.addBlock(vTrack, start, { prompt: sh.prompt || "", seconds: dur, cont: false, name: sh.title || null,
    refs: (sh.refs || []).map(m => ({ mediaId: m.id, t: 0, name: m.name })), audio: (sh.audio || []).map(m => ({ mediaId: m.id, name: m.name })), audioMode: sh.audio?.length ? "reference" : null });
  if (sh.settings) b.block.settings = sh.settings;
  const who = castIds(sh, res);
  if (who.length) b.block.cast = who;
  b.sr = { production: res.id, shot: sh.id, take: null, prompt: sh.prompt || "" };
  return b;
}

export function buildFromProduction(res) {
  let clips = 0, blocks = 0, size = null, castReport = null;
  M.edit("Import Showrunner production", () => {
    for (const item of collectMedia(res)) M.registerMedia(item);
    const s = P().settings;
    const empty = !(P().timelines || []).some(t => (t.data?.clips || []).length) && !P().clips.length;
    const first = res.shots.find(x => x.take && P().media[x.take.mediaId]?.width);
    if (first) size = [P().media[first.take.mediaId].width, P().media[first.take.mediaId].height];
    if (empty && first) { const it = P().media[first.take.mediaId]; s.width = Math.round(it.width / 2) * 2; s.height = Math.round(it.height / 2) * 2; s.auto = false; }
    if (empty && res.fps) s.fps = Math.round(res.fps * 1000) / 1000;
    const taken = new Set(M.timelineList().map(t => t.name));
    let name = res.title, k = 1;
    while (taken.has(name)) name = `${res.title} (${++k})`;
    M.newTimeline(name);
    castReport = mergeShowrunnerCast(res);
    res.castIds = castReport.ids;
    P().tracks = [];
    const v1 = M.addTrack("video", false); v1.name = "Shots";
    const a1 = M.addTrack("audio", false); a1.name = "Shot sound";
    P().showrunner = { id: res.id, title: res.title, revision: res.revision, imported: Date.now() };
    const shots = res.shots;
    const placed = [];
    const cuts = cutPlaces(res);
    shots.forEach((sh, i) => {
      const { start, end, inOv } = cuts[i];
      if (sh.take && P().media[sh.take.mediaId]) { placed.push({ sh, clip: placeShot(sh, v1.id, a1.id, start, end, inOv / 2, res), inOv }); clips++; }
      else { placed.push({ sh, clip: blockFor(sh, v1.id, M.snapFrame(start), M.snapFrame(end) - M.snapFrame(start), res), inOv }); blocks++; }
      if (sh.notes) { const mk = M.addMarker(start, sh.title || `Shot ${i + 1}`); mk.note = sh.notes; }
    });
    // transitions between shots
    placed.forEach(({ sh, clip, inOv }, i) => {
      const prev = placed[i - 1];
      const type = TRANSITION[sh.transition?.type];
      if (!prev || !type || prev.clip.block || clip.block) return;
      const d = res.songDriven ? Math.min(+sh.transition.duration_s || 0.5, M.clipDur(clip) / 2) : inOv;
      if (d < M.frameDur()) return;
      const tr = M.addTransition(v1.id, prev.clip, clip, type === "dip_white" ? "dip" : type, d, res.songDriven ? "start" : "center");
      if (type === "dip_white") tr.params = { ...tr.params, color: "#ffffff" };
    });
    // the song, sound tracks and overlays
    if (res.song && P().media[res.song.mediaId]) {
      const a = M.addTrack("audio", false); a.name = "Song";
      const item = P().media[res.song.mediaId];
      const [c] = M.newClipsForMedia(item, null, a.id, 0);
      c.in = res.song.start; c.out = Math.min(item.duration || 1e9, res.song.start + res.song.length);
      if (res.song.mix) c.volume = -6;
      c.name = item.name;
      if (c.out - c.in > M.frameDur()) P().clips.push(c);
    }
    for (const t of res.tracks || []) {
      const item = P().media[t.mediaId];
      if (!item) continue;
      const a = M.addTrack("audio", false); a.name = "Sound";
      const [c] = M.newClipsForMedia(item, null, a.id, M.snapFrame(t.start));
      c.in = t.in; c.out = Math.min(item.duration || 1e9, t.out ?? item.duration ?? t.in + 5);
      c.volume = t.gainDb || 0; c.fadeIn = t.fadeIn || 0; c.fadeOut = t.fadeOut || 0;
      if (c.out - c.in > M.frameDur()) P().clips.push(c);
    }
    if ((res.overlays || []).length) {
      const v2 = M.addTrack("video", false); v2.name = "Overlays";
      for (const o of res.overlays) {
        const item = P().media[o.mediaId];
        if (!item) continue;
        const [c] = M.newClipsForMedia(item, v2.id, null, M.snapFrame(o.start));
        c.in = 0; c.out = Math.max(M.frameDur(), M.snapFrame(o.end) - M.snapFrame(o.start));
        c.fadeIn = c.fadeOut = Math.min(o.fade || 0, c.out / 2);
        c.name = o.text ? `Overlay · ${o.text.slice(0, 40)}` : "Overlay";
        P().clips.push(c);
      }
    }
    for (const cue of res.subtitles || []) addCaption(cue.start, cue.end, cue.text);
    M.validateTransitions();
  });
  bus.emit("project");
  bus.emit("cast");
  return { clips, blocks, size, cast: castReport };
}

function collectMedia(res) {
  const out = new Map();
  const add = (m) => { if (m && m.id) out.set(m.id, m); };
  for (const m of Object.values(res.media || {})) add(m);
  return [...out.values()];
}

// ---------------------------------------------------------------- refresh
export async function refreshFromShowrunner() {
  const link = P().showrunner;
  if (!link) { toast("This timeline wasn't imported from Showrunner (File → Import Showrunner production…)", "warn", 6000); return; }
  let res;
  try { res = await api(`api/showrunner/production/${encodeURIComponent(link.id)}`); }
  catch (e) { toast(`Couldn't read “${link.title}” from Showrunner: ${e.message}`, "error", 8000); return; }
  const report = applyRefresh(res);
  const lines = [
    report.newTakes.length ? `New chosen take: ${report.newTakes.join(", ")}` : null,
    report.extraTakes ? `${report.extraTakes} more take${report.extraTakes === 1 ? "" : "s"} added to the clips' takes` : null,
    report.shot.length ? `Shot since the import (block replaced by the clip): ${report.shot.join(", ")}` : null,
    report.added.length ? `New shots, added at the end: ${report.added.join(", ")}` : null,
    report.blocksUpdated ? `${report.blocksUpdated} block${report.blocksUpdated === 1 ? "" : "s"} got the shot's new prompt or settings` : null,
    report.cast?.added.length ? `New cast: ${report.cast.added.join(", ")}` : null,
    report.cast?.updated.length ? `Cast updated: ${report.cast.updated.join(", ")}` : null,
    report.castShots ? `Who's in ${report.castShots} shot${report.castShots === 1 ? "" : "s"} changed` : null,
  ].filter(Boolean);
  const left = [
    report.removed.length ? `No longer in the production's cut (left on the timeline): ${report.removed.join(", ")}` : null,
    report.cast?.kept.length ? `Changed in Showrunner but edited here, so your version is kept: ${report.cast.kept.join(", ")}` : null,
    report.moved ? `${report.moved} shot${report.moved === 1 ? "" : "s"} moved or changed length in Showrunner: the timeline keeps your edit` : null,
  ].filter(Boolean);
  if (!lines.length && !left.length) { toast(`“${res.title}” is up to date`); return; }
  modal({ title: `Refreshed from Showrunner: ${res.title}`, narrow: true,
    body: el("div", {}, lines.length ? el("ul", {}, ...lines.map(l => el("li", {}, l))) : el("p", {}, "Nothing new to bring in."),
      left.length ? el("div", {}, el("div.dim", { style: { marginTop: "8px" } }, "Not changed here:"), el("ul.dim", {}, ...left.map(l => el("li", {}, l)))) : null,
      res.notes?.length ? el("div.dim.small", {}, res.notes.join(" · ")) : null),
    buttons: ["spacer", { label: "OK", primary: true }] });
}

export function applyRefresh(res) {
  const report = { newTakes: [], extraTakes: 0, shot: [], added: [], removed: [], moved: 0, blocksUpdated: 0, cast: null, castShots: 0 };
  M.edit("Refresh from Showrunner", () => {
    for (const item of collectMedia(res)) M.registerMedia(item);
    report.cast = mergeShowrunnerCast(res);
    res.castIds = report.cast.ids;
    const ofShot = (id) => P().clips.filter(c => c.sr?.shot === id && M.trackKind(c.trackId) === "video");
    const mine = new Set(P().clips.filter(c => c.sr && M.trackKind(c.trackId) === "video").map(c => c.sr.shot));
    const label = (sh, i) => sh.title || `shot ${i + 1}`;
    const cuts = cutPlaces(res);
    res.shots.forEach((sh, i) => {
      const found = ofShot(sh.id);
      const clip = found.find(c => !c.block), block = found.find(c => c.block);
      const t = sh.take && P().media[sh.take.mediaId] ? sh.take : null;
      if (clip && t) {
        const known = (id) => (clip.takes || []).findIndex(x => x.sr === id);
        if (clip.sr.take !== t.id) {
          const at = known(t.id);
          if (at >= 0) M.setTake(clip.id, at);
          else M.addTake(clip.id, { mediaId: t.mediaId, in: t.in, length: M.clipDur(clip) * (clip.speed || 1), label: "Chosen take", audio: P().media[t.mediaId]?.has_audio ? "new" : "keep", sr: t.id });
          clip.sr.take = t.id;
          report.newTakes.push(label(sh, i));
        }
        for (const [n, o] of (sh.takes || []).entries()) {
          if (known(o.id) >= 0 || o.id === t.id) continue;
          if (!clip.takes?.length) { M.addTake(clip.id, { mediaId: o.mediaId, in: clip.in, length: clip.out - clip.in, label: `Showrunner take ${n + 2}`, audio: "new", sr: o.id }, { activate: false }); }
          else clip.takes.push(otherTake(clip, o, clip.takes.length + 1));
          report.extraTakes++;
        }
        const want = cuts[i], tol = 2 * M.frameDur() + 1e-3;
        if (Math.abs(clip.start - want.start) > tol || Math.abs(M.clipEnd(clip) - want.end) > tol) report.moved++;
      } else if (block && t) {
        // shot since: the clip takes the block's place (its room, or the take's length when that's shorter)
        const room = M.clipDur(block), start = block.start, vTrack = block.trackId;
        const nextStart = Math.min(...P().clips.filter(c => c.trackId === vTrack && c !== block && c.start >= M.clipEnd(block) - 1e-4).map(c => c.start), Infinity);
        M.deleteClips([block.id], false);
        const aTrack = M.audioTracks()[0]?.id || M.addTrack("audio", false).id;
        // joined to the shot before by a transition in Showrunner: cut in the middle of its overlap, as on import
        const prevSh = res.shots[i - 1];
        const inOv = prevSh && !res.songDriven ? Math.max(0, prevSh.start + prevSh.dur - sh.start) : 0;
        const before = P().clips.find(c => c.trackId === vTrack && !c.block && Math.abs(M.clipEnd(c) - start) < M.frameDur() / 2);
        const type = TRANSITION[sh.transition?.type];
        const joined = !!(before && type && before.sr?.shot === prevSh?.id);
        const cutIn = joined ? inOv / 2 : 0;
        const speed = t.kind === "image" ? 1 : sh.speed || 1;
        const len = Math.min((t.out - t.in) / speed - cutIn, Number.isFinite(nextStart) ? Math.max(room, nextStart - start) : Infinity);
        const clip = placeShot({ ...sh, take: t }, vTrack, aTrack, start, start + len, cutIn, res);
        if (joined) {
          const d = res.songDriven ? Math.min(+sh.transition.duration_s || 0.5, M.clipDur(clip) / 2) : inOv;
          if (d >= M.frameDur()) {
            const tr = M.addTransition(vTrack, before, clip, type === "dip_white" ? "dip" : type, d, res.songDriven ? "start" : "center");
            if (type === "dip_white") tr.params = { ...tr.params, color: "#ffffff" };
          }
        }
        report.shot.push(label(sh, i));
      } else if (block && !t) {
        // still to shoot: the block follows the shot's prompt (unless it was edited here) and settings
        let changed = false;
        if (sh.settings && JSON.stringify(sh.settings) !== JSON.stringify(block.block.settings || null)) { block.block.settings = sh.settings; changed = true; }
        if (sh.prompt && sh.prompt !== block.sr.prompt && block.block.prompt === block.sr.prompt) { M.updateBlock(block.id, { prompt: sh.prompt }); block.sr.prompt = sh.prompt; changed = true; }
        if (changed) report.blocksUpdated++;
      } else if (!clip && !block && !mine.has(sh.id)) {
        // a new shot: on the end of the shots' track
        const vTrack = (P().clips.find(c => c.sr && M.trackKind(c.trackId) === "video") || {}).trackId || M.videoTracks()[0].id;
        const end = Math.max(0, ...P().clips.filter(c => c.trackId === vTrack).map(M.clipEnd));
        if (t) placeShot({ ...sh, take: t }, vTrack, M.audioTracks()[0]?.id || M.addTrack("audio", false).id, end, end + (t.out - t.in) / (t.kind === "image" ? 1 : sh.speed || 1), 0, res);
        else blockFor(sh, vTrack, end, sh.dur, res);
        report.added.push(label(sh, i));
      }
    });
    // who's in each shot, as Showrunner has it now
    for (const sh of res.shots) {
      const who = castIds(sh, res);
      for (const c of ofShot(sh.id)) {
        const cur = c.block ? c.block.cast || [] : c.cast || [];
        if (JSON.stringify(cur) === JSON.stringify(who)) continue;
        if (c.block) { if (who.length) c.block.cast = who; else delete c.block.cast; } else if (who.length) c.cast = who; else delete c.cast;
        report.castShots++;
      }
    }
    const now = new Set(res.shots.map(s => s.id));
    const gone = P().clips.filter(c => c.sr && M.trackKind(c.trackId) === "video" && !now.has(c.sr.shot));
    report.removed = [...new Set(gone.map(c => c.name.replace(/^To generate · /, "")))];
    P().showrunner = { ...P().showrunner, revision: res.revision, refreshed: Date.now() };
    M.validateTransitions();
  });
  bus.emit("project");
  return report;
}
