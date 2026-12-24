// Hand-off and collect: the open timeline as FCP 7 XML (Premiere, Resolve) or an EDL; the project zipped with every
// file it uses; and opening such a ZIP on any machine.
import * as M from "./model.js";
import { P, bus } from "./model.js";
import { el, modal, toast, api, uid } from "./util.js";

const download = (name) => { const a = el("a", { href: `api/exports/${encodeURIComponent(name)}`, download: name }); document.body.append(a); a.click(); a.remove(); };

export async function exportInterchange(fmt) {
  let res;
  try { res = await api(`api/interchange/${fmt}`, { method: "POST", body: { project: P() } }); }
  catch (e) { toast(`Couldn't export: ${e.message}`, "error", 6000); return; }
  const what = fmt === "xml" ? "FCP 7 XML" : fmt === "otio" ? "OpenTimelineIO" : "EDL";
  modal({ title: `${what} saved`, narrow: true, body: el("div", {},
      el("div", { style: { marginBottom: "6px" } }, "Saved: ", el("span", { style: { userSelect: "text" } }, res.path)),
      el("div.dim.small", { style: { marginBottom: "6px" } }, fmt === "xml"
        ? "Premiere: File → Import. Resolve: File → Import → Timeline. The clips link to the original files where they are."
        : fmt === "otio" ? "Resolve 18.5 or later: File → Import → Timeline. Other editors read it through OpenTimelineIO's adapters. File → Import OpenTimelineIO here brings it back with everything."
        : "Most editors import EDLs; point them at the original files when they ask for media."),
      ...(res.notes.length ? [el("div.dim.small", {}, "Not carried over:"), el("ul.small", { style: { margin: "2px 0 0 18px", padding: 0 } }, ...res.notes.map(n => el("li", {}, n)))] : [])),
    buttons: ["spacer", { label: "Close" }, { label: "Download", primary: true, action: () => download(res.name) }] });
}

export async function collectProject() {
  let job;
  try { job = await api("api/collect", { method: "POST", body: { project: P() } }); }
  catch (e) { toast(`Couldn't collect: ${e.message}`, "error", 8000); return; }
  const bar = el("div.progress", {}, el("div"));
  const msg = el("div.dim.small");
  const result = el("div");
  const m = modal({ title: "Collect project", narrow: true, body: el("div", {},
      el("div.dim.small", { style: { marginBottom: "8px" } }, `One ZIP with this project (every timeline), each file it uses (${(job.bytes_total / 1e9).toFixed(2)} GB) and its LUTs, for archiving or moving to another machine. Open it there with File → Open collected project.`),
      bar, msg, result),
    buttons: ["spacer", { label: "Cancel", action: () => { if (job.status === "running") api(`api/collect/${job.id}/cancel`, { method: "POST" }).catch(() => {}); } }] });
  while (job.status === "running") {
    await new Promise(r => setTimeout(r, 600));
    try { job = await api(`api/collect/${job.id}`); } catch (_) { continue; }
    bar.firstChild.style.width = `${Math.round((job.progress || 0) * 100)}%`;
    msg.textContent = job.message || "";
  }
  if (job.status !== "done") { msg.textContent = job.status === "cancelled" ? "Cancelled." : `Couldn't collect: ${job.error}`; return; }
  msg.textContent = `${job.files} file${job.files === 1 ? "" : "s"}, ${(job.bytes / 1e9).toFixed(2)} GB`;
  result.append(el("div", { style: { margin: "6px 0" } }, "Saved: ", el("span", { style: { userSelect: "text" } }, job.path)),
    ...(job.missing?.length ? [el("div.warn", {}, `Missing, so not in the ZIP: ${job.missing.join(", ")}`)] : []),
    el("button.small.primary", { onclick: () => download(job.name) }, "Download"));
  m.footer.querySelector("button").textContent = "Close";
}

export function openCollected(loadProject) {
  const input = el("input", { type: "file", accept: ".zip,application/zip", style: { display: "none" } });
  input.onchange = async () => {
    const f = input.files[0];
    input.remove();
    if (!f) return;
    toast(`Unpacking ${f.name}…`);
    const form = new FormData();
    form.append("file", f);
    let res;
    try {
      const r = await fetch("api/collect/open", { method: "POST", body: form });
      res = await r.json();
      if (!r.ok) throw new Error(res.detail || r.statusText);
    } catch (e) { toast(`Couldn't open: ${e.message}`, "error", 8000); return; }
    await loadProject(res.name);
    toast(`Opened “${res.name}” (files in ${res.folder})${res.notes.length ? `. ${res.notes.join(" · ")}` : ""}`, res.notes.length ? "warn" : "info", 8000);
  };
  document.body.append(input);
  input.click();
}

// ------------------------------------------------------------------ OpenTimelineIO in
// Reads an .otio file into a new timeline of the open project. Clips this editor exported come back with all their
// settings (kept in the file's metadata); others get their trims, speed, reverse and dissolves.
const KEEP_OUT = new Set(["id", "trackId", "mediaId", "start", "in", "out", "speed", "reverse", "linkId", "compound", "parentId", "takes", "takeIndex"]);

export function importOtio() {
  const input = el("input", { type: "file", accept: ".otio,application/json", style: { display: "none" } });
  input.onchange = async () => {
    const f = input.files[0];
    input.remove();
    if (!f) return;
    const form = new FormData();
    form.append("file", f);
    let res;
    try {
      const r = await fetch("api/interchange/otio/import", { method: "POST", body: form });
      res = await r.json();
      if (!r.ok) throw new Error(res.detail || r.statusText);
    } catch (e) { toast(`Couldn't import: ${e.message}`, "error", 8000); return; }
    const placed = buildTimeline(res);
    const notes = [...res.notes];
    modal({ title: "Timeline imported", narrow: true, body: el("div", {},
        el("div", { style: { marginBottom: "6px" } }, `“${res.name}”: ${placed} clip${placed === 1 ? "" : "s"} on a new timeline (switch with the menu at the left of the timeline toolbar).`),
        ...(notes.length ? [el("ul.small", { style: { margin: "2px 0 0 18px", padding: 0 } }, ...notes.map(n => el("li", {}, n)))] : [])),
      buttons: ["spacer", { label: "Close", primary: true }] });
  };
  document.body.append(input);
  input.click();
}

export function buildTimeline(res) {
  let placed = 0;
  M.edit("Import OpenTimelineIO", () => {
    for (const item of Object.values(res.media || {})) M.registerMedia(item);
    const s = P().settings;
    const empty = !(P().timelines || []).some(t => (t.data?.clips || []).length) && !P().clips.length;
    if (empty && res.settings?.width && res.settings?.height) { s.width = res.settings.width; s.height = res.settings.height; }
    if (empty && res.fps) s.fps = Math.round(res.fps * 1000) / 1000;
    const taken = new Set(M.timelineList().map(t => t.name));
    let name = res.name, k = 1;
    while (taken.has(name)) name = `${res.name} (imported${k > 1 ? ` ${k}` : ""})`, k++;
    M.newTimeline(name);
    const links = new Map();
    P().tracks = [];
    const trackIds = res.tracks.map(t => {
      const tr = M.addTrack(t.kind, false);
      if (t.meta) { for (const [k, v] of Object.entries(t.meta)) if (k !== "kind") tr[k] = JSON.parse(JSON.stringify(v)); }
      else tr.name = t.name || "";
      if (!t.enabled) tr[t.kind === "video" ? "hidden" : "mute"] = true;
      return tr.id;
    });
    if (!P().tracks.some(t => t.kind === "video")) M.addTrack("video", false);
    if (!P().tracks.some(t => t.kind === "audio")) M.addTrack("audio", false);
    const ids = res.tracks.map(() => []);
    res.tracks.forEach((t, ti) => {
      for (const c of t.clips) {
        const genId = c.media?.generator ? c.media.id : c.generator ? `__${c.generator}__` : null;
        const item = c.path ? res.media?.[c.path] : genId ? P().media[genId] : null;
        if (!item) { ids[ti].push(null); continue; }
        const made = M.newClipsForMedia(item, trackIds[ti], trackIds[ti], c.start).filter(x => (t.kind === "video") === (x.volume === undefined));
        const clip = made[0];
        if (!clip) { ids[ti].push(null); continue; }
        clip.linkId = null;
        if (c.meta) { for (const [k, v] of Object.entries(c.meta)) if (!KEEP_OUT.has(k)) clip[k] = JSON.parse(JSON.stringify(v)); }
        else clip.name = c.name || clip.name;
        Object.assign(clip, { trackId: trackIds[ti], start: c.start, in: c.in, out: c.freeze ? c.in + M.frameDur() : c.out,
                              speed: c.freeze ? 1 : c.speed, reverse: !!c.reverse });
        if (c.freeze) clip.dur = c.dur;
        // our own clip, untouched in length: its exact trim and speed (ramps included) rather than OTIO's average
        if (c.meta && Math.abs(M.clipDur({ ...c.meta, start: 0 }) - c.dur) < M.frameDur() / 2 && Math.abs((c.meta.in ?? 0) - c.in) < M.frameDur() / 2)
          Object.assign(clip, { in: c.meta.in, out: c.meta.out, speed: c.meta.speed ?? 1, reverse: !!c.meta.reverse });
        if (!c.enabled) clip.disabled = true;
        if (c.meta?.linkId) { if (!links.has(c.meta.linkId)) links.set(c.meta.linkId, uid("l")); clip.linkId = links.get(c.meta.linkId); }
        P().clips.push(clip);
        ids[ti].push(clip.id);
        placed++;
      }
    });
    // video and its sound on another track: link them when they're the same file, same place and same trim
    const fd = M.frameDur() / 2;
    const videos = P().clips.filter(c => M.trackKind(c.trackId) === "video");
    for (const a of P().clips.filter(c => M.trackKind(c.trackId) === "audio" && !c.linkId)) {
      const v = videos.find(v => !v.linkId && v.mediaId === a.mediaId && Math.abs(v.start - a.start) < fd && Math.abs(v.in - a.in) < fd && Math.abs(v.out - a.out) < fd);
      if (v) { const l = uid("l"); v.linkId = l; a.linkId = l; }
    }
    for (const t of res.transitions) {
      const a = M.getClip(ids[t.track]?.[t.a]), b = M.getClip(ids[t.track]?.[t.b]);
      if (!a || !b) continue;
      const align = t.duration > 0 && t.before >= t.duration - 1e-4 ? "end" : t.before <= 1e-4 ? "start" : "center";
      if (t.meta) P().transitions.push({ ...JSON.parse(JSON.stringify(t.meta)), id: uid("tr"), a: a.id, b: b.id, trackId: a.trackId, duration: t.duration });
      else M.addTransition(a.trackId, a, b, M.trackKind(a.trackId) === "audio" ? "a_power" : "dissolve", t.duration, align);
    }
    for (const m of res.markers) { const mk = M.addMarker(m.t, m.name); mk.color = m.color || mk.color; mk.note = m.note || ""; }
    M.validateTransitions();
  });
  bus.emit("project");
  return placed;
}
