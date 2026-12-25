// Blocks: shots planned on the timeline (a prompt and a length) and generated later, one at a time or all in order.
// Generate all runs them left to right: a block that starts where a clip ends continues out of it (an Extend, with the
// usual joins) when it's set to continue, any other starts a new shot. Each one waits for the one before to land, so
// a block can continue out of the shot generated just before it.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { el, modal, toast } from "./util.js";
import { openGenerate, pinProblem } from "./gendialog.js";
import { ImagePick, RefsField, AudioRefsField } from "./imagepick.js";
import { RefModsField } from "./refmodspick.js";
import { CastPicker, castFill, withoutCast } from "./cast.js";
import { EnhanceButton } from "./promptenhance.js";
import { loadSource } from "./genpresets.js";

export function blockDialog(app, { trackId, t, block = null } = {}) {
  const b = block ? M.getClip(block.id) : null;
  const prompt = el("textarea.rgprompt", { rows: 10, spellcheck: false });
  prompt.value = b?.block.prompt || "";
  const secs = el("input", { type: "number", min: 0.5, max: 120, step: 0.1, value: b ? M.clipDur(b).toFixed(2) : "5", style: { width: "80px" } });
  const cont = el("input", { type: "checkbox", checked: b ? b.block.cont !== false : true });
  // the pictures it starts from / ends on (WanGP's image_start / image_end, on the models that take them)
  const endPick = new ImagePick(app, "end");
  const startPick = new ImagePick(app, "start");
  endPick.setRef(b?.block.endImage);
  startPick.setRef(b?.block.startImage);
  const startRow = el("div.field.wide", {}, el("label", {}, "Start image"), el("div", {}, startPick.node, el("div.dim.small", {}, "Only when it's a new shot (an Extend starts from the clip before).")));
  const syncStart = () => { startRow.style.opacity = cont.checked && b && M.blockLead(b) ? "0.5" : ""; };
  cont.addEventListener("change", syncStart); syncStart();
  // its own reference pictures, voice / audio samples and RefMods (empty: the generation's settings decide)
  const refsField = new RefsField(app);
  if (b?.block.refs?.length) { refsField.items = b.block.refs.map(r => ({ ...r })); refsField.edited = true; }
  refsField.render();
  refsField.note.textContent = "";
  const audioField = new AudioRefsField(app);
  if (b?.block.audio?.length) { audioField.items = b.block.audio.map(a => ({ ...a })); audioField.mode = b.block.audioMode || "reference"; audioField.edited = true; }
  audioField.render();
  const refmodsField = new RefModsField(app);
  if (b?.block.refmods) refmodsField.setRows(b.block.refmods, b.block.refmodOptions);
  const refmodsRow = el("div.field.wide", {}, el("label", {}, "RefMods"), el("div", {}, refmodsField.node));
  refmodsField.ready.then(() => { refmodsRow.hidden = !refmodsField.available && !refmodsField.items.length; });
  // (the pickers' "put back the settings'" buttons and notes are about one run; a block has its own wording below)
  for (const x of [refsField.reset, refsField.note, audioField.reset, audioField.note, refmodsField.reset]) x.style.display = "none";
  // who's in it: the cast members' pictures, voices and RefMods go first in the fields below
  const castPick = new CastPicker({ refsField, audioField, refmodsField, prompt,
    offsets: () => ({ pictureOffset: (endPick.ref ? 1 : 0) + (startPick.ref && !(cont.checked && b && M.blockLead(b)) ? 1 : 0) }) });
  if (b?.block.cast?.length) {
    castPick.set(b.block.cast);
    castPick.locked = !!b.block.castLocked;
    // the saved fields hold only what was added by hand: put the cast's back in front (unless they were sent in order)
    if (!castPick.locked) castPick.apply(); else castPick.render();
  }
  const keepNote = (text) => el("div.dim.small", { style: { marginTop: "4px" } }, text);
  modal({ title: b ? "Block to generate" : "Add a block to generate", body: el("div", {},
      el("div.dim.small", { style: { marginBottom: "8px" } }, "A shot planned here and generated later (right-click it → Generate, or Generate all blocks). It shows as a slate in the viewer and isn't exported. The generation's settings (model, steps, preset…) come from the Generate page as usual; references, voice and RefMods given here are used for this block."),
      el("div.field.wide", {}, el("label", {}, "Length"), el("div", { style: { display: "flex", gap: "6px", alignItems: "center" } }, secs, el("span.dim", {}, "seconds of new footage"))),
      el("div.field.wide", {}, el("label", {}, "Continue"), el("label", { style: { display: "flex", gap: "6px", alignItems: "center", color: "inherit" } }, cont,
        "Continue out of the clip before it, when it starts where that clip ends (otherwise a new shot)")),
      el("div.field.wide", {}, el("label", {}, "Cast"), castPick.node),
      el("div.field.wide", {}, el("label", {}, "End image"), el("div", {}, endPick.node, el("div.dim.small", {}, "The picture the shot lands on (its last frame). Needs a model that takes end images (H3 FL2VA or Ref2VA)."))),
      startRow,
      el("div.field.wide", {}, el("label", {}, "References"), el("div", {}, refsField.node,
        keepNote("Pictures for models that take reference images (H3 Ref2VA), named in the prompt as <Picture 1>, <Picture 2>… (after the start and end images). None: the generation's settings decide."))),
      el("div.field.wide", {}, el("label", {}, "Voice / audio"), el("div", {}, audioField.node,
        keepNote("Voice samples named in the prompt as <Audio 1>…, or a soundtrack. None: the generation's settings decide."))),
      refmodsRow,
      el("div.field.wide", {}, el("label", {}, "Prompt"), el("div", {}, prompt,
        new EnhanceButton(prompt, () => ({ preset: loadSource().startsWith("preset:") ? loadSource().slice(7) : null, seconds: +secs.value || 5,
          inline: b?.block.settings || null,
          // what the block will show the model (empty fields: the generation's settings decide, so theirs are read)
          refImages: refsField.items.length ? refsField.items.map(r => r.mediaId ? { mediaId: r.mediaId, t: r.t || 0, name: r.name } : { path: r.path, name: r.name }) : null,
          endImage: endPick.ref || null, startImage: startPick.ref || null,
          refmods: refmodsField.items.length ? refmodsField.items.filter(i => i.on && i.strength > 0).map(i => i.row) : null })).node))),
    buttons: ["spacer", { label: "Cancel" }, { label: b ? "Save" : "Add block", primary: true, action: () => {
      // (the cast's own pictures, voices and RefMods aren't stored on the block: they're taken from the cast when it's
      // generated, so a change to a member reaches every shot they're in)
      const own = (list) => list.filter(x => !x.cast);
      const ownRefs = own(refsField.items), ownAudio = own(audioField.items);
      const ownMods = refmodsField.edited ? own(refmodsField.items).filter(i => i.on && i.strength > 0).map(i => { const r = { ...i.row, strength: i.strength }; delete r.on; return r; }) : null;
      const v = { prompt: prompt.value, seconds: Math.max(0.5, +secs.value || 5), cont: cont.checked, endImage: endPick.ref, startImage: startPick.ref,
        cast: castPick.value, castLocked: !!(castPick.locked && castPick.value.length),
        refs: ownRefs.length ? ownRefs.map(r => r.mediaId ? { mediaId: r.mediaId, t: r.t || 0, name: r.name } : { path: r.path, name: r.name }) : null,
        audio: ownAudio.length ? ownAudio.map(a => a.mediaId ? { mediaId: a.mediaId, name: a.name } : { path: a.path, name: a.name }) : null,
        audioMode: audioField.items.length ? audioField.mode : null,
        refmods: refmodsField.edited ? (ownMods.length || !refmodsField.items.some(x => x.cast) ? ownMods : null) : (b?.block.refmods ?? null),
        refmodOptions: refmodsField.edited ? refmodsField.options : (b?.block.refmodOptions ?? null) };
      if (b) M.edit("Edit block", () => M.updateBlock(b.id, v));
      else {
        const gap = M.gapAt(trackId, t);
        if (gap && Number.isFinite(gap.end) && gap.end - t < v.seconds - 1e-3 && P().magnetic !== true) toast("The block is longer than the gap: clips after it will be pushed along", "warn");
        let made = null;
        M.edit("Add block", () => { made = M.addBlock(trackId, t, v); if (P().magnetic) M.pack?.(); });
        if (made) M.select([made.id]);
      }
    } }] });
}

// How a block will be generated: Extend out of the clip it follows, or a new shot.
export function planFor(block) {
  const lead = block.block.cont !== false ? M.blockLead(block) : null;
  if (lead && !pinProblem(lead) && !M.isStill(lead)) return { mode: "extend", where: { clipId: lead.id }, lead };
  return { mode: "new", where: { trackId: block.trackId, t: block.start + 1e-4 }, lead: null };
}

// Generate one block: the generate dialog, filled in from it (look it over, then queue).
export function generateBlock(app, block) {
  const b = M.getClip(block.id);
  if (!b?.block) return;
  const plan = planFor(b);
  openGenerate(app, plan.mode, plan.where, { prompt: b.block.prompt, seconds: M.clipDur(b), blockId: b.id, ...blockImages(b, plan) });
}

// A block's pictures for its generation: the end image always, the start image only for a new shot.
function blockImages(b, plan) {
  // the cast's pictures, voices and RefMods (as they are now) in front of the block's own
  // (a block whose pictures were sent in their prompt's order keeps them as they are)
  const fill = castFill(b.block.castLocked ? [] : b.block.cast || []);
  const refs = [...fill.refs, ...withoutCast(b.block.refs || [], fill.refs)], audio = [...fill.audio, ...withoutCast(b.block.audio || [], fill.audio)];
  const castRows = fill.rows.map(x => ({ ...x.row, strength: x.strength, cast: x.cast }));
  const refmods = castRows.length ? [...castRows, ...withoutCast(b.block.refmods || [], fill.rows)] : (b.block.refmods ?? null);
  return { endImage: b.block.endImage || null, startImage: plan.mode === "new" ? b.block.startImage || null : null,
           refs: refs.length ? refs : null, audio: audio.length ? audio : null, audioMode: b.block.audioMode || (fill.audio.length ? "reference" : null),
           refmods, refmodOptions: b.block.refmodOptions || null, cast: b.block.cast || null, castLocked: !!b.block.castLocked,
           shotSettings: b.block.settings || null };
}

let running = null;
export const generatingAll = () => !!running;
export function stopAll() { if (running) { running.stop = true; toast("Generate all will stop after the block that's generating"); } }

// Generate every block in order, each after the one before has landed.
export async function generateAll(app) {
  if (running) { toast("Generate all is already running"); return; }
  const list = M.blocks();
  if (!list.length) { toast("There are no blocks to generate. Right-click empty space on a video track → Add a block to generate.", "warn", 6000); return; }
  running = { stop: false };
  bus.emit("blocks-run");
  const ids = list.map(c => c.id);
  let done = 0;
  try {
    for (const [i, id] of ids.entries()) {
      if (running.stop) break;
      const b = M.getClip(id);
      if (!b?.block) continue;           // removed or already generated
      const plan = planFor(b);
      toast(`Generate all: block ${i + 1} of ${ids.length} (${plan.mode === "extend" ? `continuing out of ${plan.lead.name || "the clip before"}` : "a new shot"})`);
      const jobId = await openGenerate(app, plan.mode, plan.where, { prompt: b.block.prompt, seconds: M.clipDur(b), blockId: b.id, auto: true, ...blockImages(b, plan) });
      if (!jobId) { toast(`Generate all stopped at block ${i + 1}: the generate dialog says why`, "warn", 8000); break; }
      // wait for it to land (the block is replaced by the new clip), or to fail
      const ok = await new Promise((resolve) => {
        const check = () => {
          const job = app.regen.jobs.find(j => j.id === jobId);
          if (job && ["error", "failed", "cancelled"].includes(job.status)) return resolve(false);
          // placed: the block has made way and the job has left the list
          if (!job && !M.getClip(id)?.block) return resolve(true);
          // done, but the block is still there (it was added to the Media panel instead): stop here
          if (!job && M.getClip(id)?.block && app.regen.applying.has(jobId)) return resolve(false);
          setTimeout(check, 1500);
        };
        check();
      });
      if (!ok) { toast(`Generate all stopped: block ${i + 1}'s generation failed`, "error", 8000); break; }
      done++;
    }
  } finally {
    running = null;
    bus.emit("blocks-run");
  }
  if (done) toast(`Generate all: ${done} block${done > 1 ? "s" : ""} generated`);
}

// Settings drift: the generated clips on the timeline whose WanGP settings differ from the Media Generator's current
// ones (model, steps, phases, guidance, shift, sampler, sigmas, resolution, LoRAs), to see which shots to redo.
export async function openDrift(app) {
  const clips = P().clips.filter(c => M.trackKind(c.trackId) === "video" && !c.block && M.mediaOf(c)?.has_metadata);
  if (!clips.length) { toast("There are no WanGP generations on this timeline", "warn"); return; }
  const ids = [...new Set(clips.map(c => M.originalOf ? M.originalOf(c).mediaId : c.mediaId))];
  let res;
  try {
    const r = await fetch("api/gen/drift", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mediaIds: ids }) });
    res = await r.json();
    if (!r.ok) throw new Error(res.detail || r.statusText);
  } catch (e) { toast(`Couldn't compare: ${e.message}`, "error", 6000); return; }
  const drifted = clips.filter(c => (res[M.originalOf ? M.originalOf(c).mediaId : c.mediaId] || []).length);
  const same = clips.length - drifted.length;
  const list = el("div.drift-list");
  for (const c of drifted.sort((a, b) => a.start - b.start)) {
    const d = res[M.originalOf ? M.originalOf(c).mediaId : c.mediaId];
    list.append(el("div.drift-item", {},
      el("div.drift-name", { title: "Go to this clip", onclick: () => { app.playback.pause(); app.playback.seek(c.start + 1e-3); M.select([c.id]); } }, c.name || M.mediaOf(c).name),
      el("div.drift-diffs", {}, ...d.map(x => el("div", {}, el("span.dim", {}, `${x.label}: `), `${x.was} → `, el("b", {}, x.now))))));
  }
  modal({ title: "Settings drift", body: el("div", {},
      el("div.dim.small", { style: { marginBottom: "8px" } }, drifted.length
        ? `${drifted.length} of ${clips.length} generated clips were made with settings that differ from the Media Generator's current ones (was → now). ${same ? `${same} match.` : ""}`
        : `All ${clips.length} generated clips match the Media Generator's current settings.`),
      list),
    buttons: ["spacer", { label: "Close" }, ...(drifted.length ? [{ label: "Select these clips", primary: true, action: () => M.select(drifted.map(c => c.id)) }] : [])] });
}
