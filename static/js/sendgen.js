// Hand frames and clips to WanGP's Media Generator (start image, end image, an injected frame, a source video), and pick
// up files sent to the editor from outside it (other plugins, the right-click menu on WanGP's pages).
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { api, toast, prompt_, timecode } from "./util.js";

// The hidden box in WanGP's page that refills the Media Generator's form and opens its tab (plugin.py _bridge_ui).
function bridge() {
  try { return window.parent !== window ? window.parent.document.querySelector("#video_editor_bridge textarea, #video_editor_bridge input") : null; }
  catch (_) { return null; }
}

function openGenerator() {
  const box = bridge();
  if (!box) return false;
  box.value = String(Date.now());
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

export async function generatorCaps() {
  try { return await api("api/send/caps"); } catch (e) { return { available: false, reason: e.message }; }
}

async function waitJob(job, onProgress) {
  while (job.status === "queued" || job.status === "running") {
    await new Promise(r => setTimeout(r, 400));
    job = await api(`api/jobs/${job.id}`);
    onProgress && onProgress(job);
  }
  if (job.status !== "done") throw new Error(job.error || job.message || "The render didn't finish");
  return job.output;
}

// what: {target, at} for a frame of the edit at a timeline time, or {target: "source", clipId} for a clip as it plays.
// clipId with a frame: that clip on its own (its grade and effects, nothing on the tracks above or below).
export async function sendToGenerator(what) {
  const target = what.target;
  if (!bridge()) { toast("Open the editor from its tab in WanGP to send to the Video Generator", "warn", 5000); return; }
  const caps = await generatorCaps();
  if (!caps.available) { toast(caps.reason || "WanGP's Media Generator isn't reachable", "warn", 5000); return; }
  if (!caps.can?.[target]) { toast(`${caps.model} doesn't take ${{ start: "a start image", end: "an end image", inject: "injected frames", source: "a source video" }[target]}: pick another model in the Media Generator first`, "warn", 6000); return; }
  let position = null;
  if (target === "inject") {
    // its frame number in the new video: counted from the in point when the playhead is past it, else the first frame
    const inP = P().inPoint;
    const guess = inP != null && what.at >= inP ? Math.round((what.at - inP) * caps.fps) + 1 : 1;
    const answer = await prompt_("Injected frame", `Which frame of the new video should it be? (1 is the first; at ${caps.fps} fps for ${caps.model}. "L" is a sliding window's last frame.)`, String(guess));
    if (answer == null) return;
    if (!/^(\d+|L)$/i.test(answer)) { toast("A frame number (1 or more), or L", "warn"); return; }
    position = answer.toUpperCase();
  }
  const s = P().settings;
  const stem = (P().name || "project").replace(/[\\/:*?"<>|]+/g, "_");
  let options;
  if (target === "source") {
    const clip = M.getClip(what.clipId);
    if (!clip) return;
    options = { purpose: "send", codec: "h264", quality: 16, onlyClips: [clip.id], start: clip.start, end: M.clipEnd(clip),
                width: s.width, height: s.height, fps: s.fps, loudness: "off", filename: `${stem}_${(clip.name || "clip").replace(/\.[A-Za-z0-9]{1,5}$/, "")}` };
  } else {
    options = { purpose: "send", codec: "png", at: what.at, width: s.width, height: s.height, onlyClips: what.clipId ? [what.clipId] : undefined,
                filename: `${stem}_${timecode(what.at, s.fps).replace(/[:;]/g, "-")}` };
  }
  try {
    toast(target === "source" ? "Rendering the clip for the Video Generator…" : "Sending the frame…");
    const job = await api("api/export", { method: "POST", body: { project: P(), options } });
    const path = await waitJob(job);
    const res = await api("api/send/apply", { method: "POST", body: { target, path, position } });
    if (!openGenerator()) { toast("The settings are set, but WanGP's form couldn't be refreshed", "warn", 6000); return; }
    toast(`Sent to the Video Generator: ${res.message}`);
  } catch (e) { toast(`Couldn't send it: ${e.message}`, "error", 6000); }
}

// Menu items for a video clip (frames of that clip on its own) and for the frame at the playhead (the whole edit).
export function clipSendItems(clip, video = true) {
  const first = clip.start, last = Math.max(clip.start, M.clipEnd(clip) - M.frameDur());
  return [
    { label: "Start image: this clip's first frame", action: () => sendToGenerator({ target: "start", at: first, clipId: clip.id }) },
    { label: "Start image: this clip's last frame", title: "Generate on from where this clip ends", action: () => sendToGenerator({ target: "start", at: last, clipId: clip.id }) },
    { label: "End image: this clip's first frame", title: "Generate a shot that arrives on this clip", action: () => sendToGenerator({ target: "end", at: first, clipId: clip.id }) },
    { label: "End image: this clip's last frame", action: () => sendToGenerator({ target: "end", at: last, clipId: clip.id }) },
    video ? "-" : null,
    video ? { label: "Source video: this clip (WanGP continues it)", title: "The clip as it plays here (trimmed, graded, with its sound) becomes the Media Generator's Source Video", action: () => sendToGenerator({ target: "source", clipId: clip.id }) } : null,
    "-",
    ...playheadSendItems(),
  ];
}

export function playheadSendItems() {
  const at = state.playhead;
  return [
    { label: "Start image: the frame at the playhead", title: "As it looks in the viewer: every track, graded", action: () => sendToGenerator({ target: "start", at }) },
    { label: "End image: the frame at the playhead", action: () => sendToGenerator({ target: "end", at }) },
    { label: "Injected frame: the frame at the playhead…", title: "Added to the Media Generator's injected frames (Inject Frames), at a frame number you choose", action: () => sendToGenerator({ target: "inject", at }) },
  ];
}

// ------------------------------------------------------------------ inbox
// A planned shot sent from Refmods Studio's Prompt Builder (or another plugin): a block at the playhead when it's over
// empty space on V1, else at the end of V1, with its pictures and samples added to the media bin.
async function addSentBlock(app, b) {
  let media = [];
  const paths = [...(b.references || []), ...(b.audio || [])];
  if (paths.length) {
    try {
      const res = await api("api/import", { method: "POST", body: { paths } });
      media = res.media || [];
      M.edit("Import media", () => { for (const m of media) M.registerMedia(m); });
    } catch (_) { /* the block still comes in without them */ }
  }
  const byPath = (p) => media.find(m => m.path === p || (m.path || "").replace(/\\/g, "/") === String(p).replace(/\\/g, "/"));
  const refs = (b.references || []).map(byPath).filter(Boolean).map(m => ({ mediaId: m.id, t: 0, name: m.name }));
  const audio = (b.audio || []).map(byPath).filter(Boolean).map(m => ({ mediaId: m.id, name: m.name }));
  const v1 = M.primaryId();
  const gap = M.gapAt(v1, state.playhead);
  const at = gap ? state.playhead : M.timelineEnd();
  let made = null, castNote = "";
  M.edit("Block from Refmods Studio", () => {
    const castIds = b.cast?.length ? (() => { const r = mergeSentCast(b.cast, refs, audio, b.refmods || []); castNote = r.note; return r.ids; })() : null;
    made = M.addBlock(v1, at, { prompt: b.prompt, seconds: b.seconds || 5, refs, audio, refmods: b.refmods, refmodOptions: b.refmodOptions, name: b.name, cast: castIds });
    // the prompt's labels follow the order the pictures were sent in: keep that order (picking cast again unlocks it)
    if (made && castIds?.length) made.block.castLocked = true;
    if (P().magnetic) M.pack?.();
  });
  if (castNote) bus.emit("cast");
  if (made) M.select([made.id]);
  bus.emit("media");
  toast(`Block from Refmods Studio${b.name ? ` (“${b.name}”)` : ""} added at ${timecode(made?.start ?? at, M.fps())}${castNote ? ` · ${castNote}` : ""}: right-click it → Generate when you're ready`, "info", 7000);
}

// The cast Prompt Builder sent with a block, into the project's: a member of the same name that came from Prompt
// Builder is updated (unless it was changed here); one of the same name from elsewhere is used as it is; others are
// added. Returns {ids (in <Subject N> order), note}.
function mergeSentCast(cast, refs, audio, rows) {
  const ids = [], added = [], updated = [];
  for (const c of cast) {
    // an unnamed subject (Prompt Builder sends it as "Subject N") isn't a character to keep: matching it by name would
    // make every prompt's first unnamed subject the same member. Its pictures stay in the block all the same.
    if (/^subject\s*\d+$/i.test(String(c.name || "").trim())) continue;
    const fields = { name: c.name, desc: c.description || "", kind: c.kind || "Character",
      pictures: (c.pictures || []).map(i => refs[i]).filter(Boolean).map(r => ({ ...r })),
      voice: (c.voice || []).map(i => audio[i]).filter(Boolean).map(r => ({ ...r })),
      refmods: (c.refmods || []).map(i => rows[i]).filter(Boolean).map(r => ({ ...r })) };
    if (!fields.refmods.length) fields.refmods = null;
    if (c.definition) fields.definition = c.definition;
    if (c.subject) fields.pb = c.subject;
    const same = M.castList().find(m => M.memberName(m).toLowerCase() === c.name.toLowerCase());
    if (!same) {
      const m = M.addMember({ ...fields, source: { kind: "promptbuilder", title: c.name } });
      ids.push(m.id); added.push(c.name);
      continue;
    }
    ids.push(same.id);
    if (same.source?.kind === "promptbuilder" && !same.edited) {
      const before = JSON.stringify(same);
      Object.assign(same, fields);
      if (JSON.stringify(same) !== before) updated.push(c.name);
    }
  }
  const note = [added.length ? `cast added: ${added.join(", ")}` : "", updated.length ? `cast updated: ${updated.join(", ")}` : ""].filter(Boolean).join(" · ");
  return { ids, note };
}

export function startInbox(app) {
  let busy = false;
  const tick = async () => {
    if (busy || !P() || state.readOnly) return;
    busy = true;
    try {
      const { items } = await api("api/inbox");
      for (const b of (items || []).filter(i => i.kind === "block")) await addSentBlock(app, b);
      const armed = (items || []).filter(i => i.kind === "refmods").pop();
      if (armed) {
        app.armedRefmods = armed.refmods;
        app.armedRefmodOptions = armed.refmodOptions || null;
        toast(armed.refmods.length ? `RefMods from Refmods Studio, used by the next generations: ${armed.refmods.map(r => String(r.mod).split("/").pop()).join(", ")}` : "Refmods Studio cleared the RefMods");
      }
      const files = (items || []).filter(i => !i.kind);
      if (files.length) {
        const bin = files.filter(i => i.place !== "timeline").map(i => i.path);
        const tl = files.filter(i => i.place === "timeline").map(i => i.path);
        if (bin.length) await app.bin.importPaths(bin);
        if (tl.length) {
          const track = P().tracks.find(t => t.kind === "video" && !t.captions) || P().tracks[0];
          await app.bin.importPaths(tl, { trackId: track.id, time: undefined });
        }
      }
    } catch (_) { /* the server is restarting */ }
    busy = false;
  };
  setInterval(tick, 2000);
  tick();
}
