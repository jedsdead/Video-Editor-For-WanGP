// Export dialog: settings, progress and result.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, el, modal, toast, timecode, clamp } from "./util.js";

const HEIGHTS = [["project", "Project size"], [480, "480p"], [720, "720p"], [1080, "1080p"], [1440, "1440p"], [2160, "2160p (4K)"]];

export async function openExportDialog(app, { clips: clipIds = null } = {}) {
  // hardware encoders are found in the background after start-up: pick them up if the status predates that
  if (app.status && !app.status.codecsReady) app.status = await api("api/status").catch(() => app.status);
  const p = P();
  if (!p.clips.length) { toast("The timeline is empty", "warn"); return; }
  const saved = p.exportDefaults || {};
  // clips on their own (Export this clip / selected clips): one linked pair counts once
  const chosen = [];
  for (const id of clipIds || []) {
    const c = M.getClip(id);
    if (!c || (c.linkId && chosen.some(x => x.linkId === c.linkId))) continue;
    const partner = c.linkId ? (clipIds || []).map(i => M.getClip(i)).find(x => x && x.linkId === c.linkId && M.trackKind(x.trackId) === "video") : null;
    chosen.push(partner || c);
  }
  const clipName = (c) => (c.name || M.mediaOf(c)?.name || "clip").replace(/\.(mp4|mkv|mov|webm|avi|m4v|png|jpe?g|webp|wav|mp3|m4a|flac)$/i, "");
  const status = app.status || {};
  const s = p.settings;
  const name = el("input", { type: "text", value: chosen.length === 1 ? clipName(chosen[0]) : saved.filename || p.name || "export", style: { width: "100%" } });
  const size = el("select", {}, HEIGHTS.map(([v, l]) => el("option", { value: v, selected: String(saved.size ?? "project") === String(v) }, l)));
  const sizeNote = el("span.dim");
  const fpsSel = el("select", {}, [["project", `Project (${s.fps} fps)`], [12, "12"], [15, "15"], [24, "24"], [25, "25"], [30, "30"], [48, "48"], [50, "50"], [60, "60"]]
    .map(([v, l]) => el("option", { value: v, selected: String(saved.fps ?? "project") === String(v) }, l)));
  const codecs = status.codecs || [{ id: "h264", label: "H.264 (MP4)", kind: "video" }];
  const group = (kind, label) => el("optgroup", { label }, codecs.filter(c => (c.kind || "video") === kind).map(c => el("option", { value: c.id, selected: (saved.codec || "h264") === c.id }, c.label)));
  const codec = el("select", {}, group("video", "Video"), group("audio", "Audio only"), group("still", "Still frame"));
  const kindOf = () => (codecs.find(c => c.id === codec.value) || {}).kind || "video";
  const loudness = el("select", {}, [["off", "Off (measure only)"], [-14, "-14 LUFS (YouTube, Spotify)"], [-16, "-16 LUFS (podcasts, Apple)"], [-23, "-23 LUFS (EBU R128 broadcast)"], [-24, "-24 LUFS (ATSC A/85)"]]
    .map(([v, l]) => el("option", { value: v, selected: String(saved.loudness ?? "off") === String(v) }, l)));
  const quality = el("input", { type: "range", min: 10, max: 32, step: 1, value: saved.quality || 18 });
  const qualityVal = el("span.dim");
  const hasRange = !!state.range && state.range.end > state.range.start;
  const hasInOut = p.inPoint !== null || p.outPoint !== null;
  const span = (c) => M.clipEnd(c) - c.start;
  const range = el("select", {},
    chosen.length ? el("option", { value: "clips", selected: true }, chosen.length === 1 ? `This clip on its own (${timecode(span(chosen[0]), s.fps)})` : `The ${chosen.length} clips, each as its own file`) : null,
    chosen.length > 1 ? el("option", { value: "clipsTogether" }, "The clips together, on their own (one file)") : null,
    el("option", { value: "all" }, `Whole timeline (${timecode(M.timelineEnd(), s.fps)})`),
    hasInOut ? el("option", { value: "inout", selected: !chosen.length }, "In to out points") : null,
    hasRange ? el("option", { value: "range", selected: !hasInOut && !chosen.length }, "Range selection") : null);
  const interp = el("select", {}, [["blend", "Frame blend"], ["rife", `Optical flow (RIFE)${status.rife ? "" : " – model not downloaded yet"}`], ["nearest", "Nearest frame"]]
    .map(([v, l]) => el("option", { value: v, selected: (saved.interpolation || "blend") === v }, l)));
  const updateNotes = () => {
    qualityVal.textContent = `${quality.value}  (lower = better & bigger)`;
    const [w, h] = outSize();
    sizeNote.textContent = `${w} × ${h}`;
  };
  const outSize = () => {
    if (size.value === "project") return [s.width, s.height];
    const h = parseInt(size.value, 10);
    const portrait = s.height > s.width;
    const short = h;
    const long = Math.round(short * Math.max(s.width, s.height) / Math.min(s.width, s.height) / 2) * 2;
    return portrait ? [short, long] : [long, short];
  };
  quality.addEventListener("input", updateNotes);
  size.addEventListener("change", updateNotes);
  updateNotes();

  const form = el("div.form-grid", {},
    el("label", {}, "File name"), name,
    el("label", {}, "Resolution"), el("div.row", {}, size, sizeNote),
    el("label", {}, "Frame rate"), fpsSel,
    el("label", {}, "Format"), codec,
    el("label", {}, "Quality"), el("div.row", {}, quality, qualityVal),
    el("label", {}, "Range"), range,
    el("label", { title: "How slowed-down or frame-rate converted clips get their in-between frames, unless a clip overrides it in the Inspector" }, "In-between frames"), interp,
    el("label", { title: "Measure the mix with the EBU R128 meter and adjust it to the target, with a -1 dBFS peak limiter" }, "Loudness"), loudness);
  const stillNote = el("div.dim", { style: { fontSize: "12px", marginTop: "6px" } });
  const syncKind = () => {
    const kind = kindOf();
    const show = (node, on) => { const label = node.closest(".row") ? node.closest(".row").previousElementSibling : node.previousElementSibling; node.closest(".row") ? (node.closest(".row").hidden = !on) : (node.hidden = !on); if (label) label.hidden = !on; };
    show(size, kind !== "audio"); const gif = codec.value === "gif";
    show(fpsSel, kind === "video"); show(quality, kind === "video" && !gif); show(range, kind !== "still"); show(interp, kind !== "audio"); show(loudness, kind !== "still" && !gif);
    stillNote.textContent = kind === "still" ? `Saves the frame at the playhead (${timecode(state.playhead, s.fps)}) as an image.`
      : gif ? "GIFs get large quickly: a smaller resolution (480 or 720) and a lower frame rate (12 or 15 fps) keep them manageable. No sound." : "";
  };
  codec.addEventListener("change", syncKind);
  const progress = el("div.progress", {}, el("div"));
  const message = el("div.dim", { style: { marginTop: "6px", fontSize: "12px" } });
  const result = el("div", { style: { marginTop: "8px" } });
  const progressBox = el("div", { hidden: true, style: { marginTop: "14px" } }, progress, message, result);
  syncKind();
  const body = el("div", {}, form, stillNote, el("div.dim", { style: { marginTop: "10px", fontSize: "12px" } }, `Saved to ${status.exports_dir || "the editor's exports folder"}. Rendering uses ${status.device || "the GPU when available"}.`), progressBox);
  let job = null, timer = null;
  const m = modal({ title: "Export", body, buttons: ["spacer",
    { label: "Close", action: () => { if (job && job.status === "running") { toast("Export keeps running in the background"); } } },
    { label: "Export", primary: true, id: "btnDoExport", close: false, action: () => { start(); return false; } }],
    onClose: () => clearInterval(timer) });
  const exportBtn = m.box.querySelector("#btnDoExport");

  const start = async () => {
    const [w, h] = outSize();
    let a = 0, b = 0;
    if (range.value === "inout") { a = p.inPoint ?? 0; b = p.outPoint ?? M.timelineEnd(); }
    if (range.value === "range") { a = state.range.start; b = state.range.end; }
    if (range.value === "clipsTogether") { a = Math.min(...chosen.map(c => c.start)); b = Math.max(...chosen.map(c => M.clipEnd(c))); }
    if (range.value === "clips" && chosen.length > 1) return startEach(w, h);
    if (range.value === "clips") { a = chosen[0].start; b = M.clipEnd(chosen[0]); }
    const only = ["clips", "clipsTogether"].includes(range.value) ? chosen.map(c => c.id) : null;
    const options = { onlyClips: only, filename: name.value.trim() || "export", width: w, height: h, fps: fpsSel.value === "project" ? s.fps : parseFloat(fpsSel.value),
                      codec: codec.value, quality: parseInt(quality.value, 10), start: a, end: b, interpolation: interp.value,
                      loudness: loudness.value === "off" ? null : parseFloat(loudness.value), at: state.playhead };
    if (!only) P().exportDefaults = { filename: options.filename, size: size.value, fps: fpsSel.value, codec: codec.value, quality: options.quality, interpolation: interp.value, loudness: loudness.value };
    bus.emit("change");
    exportBtn.disabled = true;
    progressBox.hidden = false;
    result.innerHTML = "";
    message.textContent = "Starting…";
    try {
      job = await api("api/export", { method: "POST", body: { project: P(), options } });
    } catch (e) { message.textContent = `Could not start: ${e.message}`; exportBtn.disabled = false; return; }
    const cancelBtn = el("button.small", { onclick: () => api(`api/jobs/${job.id}/cancel`, { method: "POST" }).catch(() => {}) }, "Cancel export");
    result.append(cancelBtn);
    poll();
  };
  // several clips, each its own file: queued one after another; the dialog follows them all
  const startEach = async (w, h) => {
    exportBtn.disabled = true;
    progressBox.hidden = false;
    result.innerHTML = "";
    const jobs = [];
    for (const c of chosen) {
      const options = { onlyClips: [c.id], filename: `${name.value.trim() || "clip"}_${clipName(c)}`.replace(/[\\/:*?"<>|]+/g, "_"), width: w, height: h,
        fps: fpsSel.value === "project" ? s.fps : parseFloat(fpsSel.value), codec: codec.value, quality: parseInt(quality.value, 10), start: c.start, end: M.clipEnd(c),
        interpolation: interp.value, loudness: loudness.value === "off" ? null : parseFloat(loudness.value), at: state.playhead };
      try { jobs.push(await api("api/export", { method: "POST", body: { project: P(), options } })); } catch (e) { toast(e.message, "error"); }
    }
    timer = setInterval(async () => {
      const now = await Promise.all(jobs.map(j => api(`api/jobs/${j.id}`).catch(() => j)));
      jobs.splice(0, jobs.length, ...now);
      const total = now.reduce((sum, j) => sum + (["done", "error", "cancelled"].includes(j.status) ? 1 : j.progress || 0), 0);
      progress.firstChild.style.width = `${Math.round(100 * total / Math.max(1, now.length))}%`;
      const done = now.filter(j => ["done", "error", "cancelled"].includes(j.status)).length;
      message.textContent = `${done} of ${now.length} clips exported`;
      result.innerHTML = "";
      for (const j of now) result.append(el("div", { style: { fontSize: "12px", margin: "3px 0" } },
        j.status === "done" ? el("a", { href: `api/exports/${encodeURIComponent(j.name)}`, download: j.name }, j.name) : el("span", {}, j.name),
        el("span.dim", {}, `  ${j.status === "done" ? "saved" : j.status === "error" ? j.error || "failed" : j.status === "cancelled" ? "cancelled" : `${Math.round((j.progress || 0) * 100)}%`}`)));
      if (done === now.length) { clearInterval(timer); exportBtn.disabled = false; toast(`${now.length} clips exported`); }
    }, 700);
  };
  const poll = () => {
    timer = setInterval(async () => {
      try { job = await api(`api/jobs/${job.id}`); } catch (_) { return; }
      progress.firstChild.style.width = `${Math.round(job.progress * 100)}%`;
      message.textContent = `${job.message}  ·  ${job.elapsed}s`;
      if (["done", "error", "cancelled"].includes(job.status)) {
        clearInterval(timer);
        exportBtn.disabled = false;
        result.innerHTML = "";
        if (job.status === "done") {
          result.append(el("div", { style: { marginBottom: "6px" } }, "Saved: ", el("span", { style: { userSelect: "text" } }, job.output)),
            el("div.btnrow", {}, el("a", { href: `api/exports/${encodeURIComponent(job.name)}`, download: job.name }, el("button.small.primary", {}, "Download")),
              el("button.small", { onclick: async () => { try { const item = await api("api/exports/import", { method: "POST", body: { name: job.name } }); M.edit("Import media", () => M.registerMedia(item)); bus.emit("media"); toast("Added to the media bin"); } catch (e) { toast(e.message, "error"); } } }, "Add to media bin")));
          for (const i of job.info || []) result.append(el("div.dim", { style: { fontSize: "12px", marginTop: "4px" } }, i));
          for (const w of job.warnings || []) result.append(el("div.warn", {}, w));
          // the self-check of the finished file
          if (job.checks?.length) {
            const icon = { ok: "✓", warn: "!", error: "✕" };
            result.append(el("div.selfcheck", {}, el("div.dim", { style: { fontSize: "11px", marginBottom: "2px" } }, "Self-check of the file"),
              ...job.checks.map(c => el(`div.sc-${c.level}`, {}, el("span.sc-icon", {}, icon[c.level] || "·"), c.text))));
          }
          const bad = (job.checks || []).filter(c => c.level === "error").length;
          toast(bad ? `Export finished, but the self-check found ${bad} problem${bad > 1 ? "s" : ""}` : "Export finished", bad ? "warn" : "info", bad ? 8000 : 4000);
        } else if (job.status === "error") result.append(el("div.warn", {}, job.error || "Export failed"));
        else result.append(el("div.dim", {}, "Export cancelled."));
      }
    }, 500);
  };
}
