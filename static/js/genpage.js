// Generate page: the generate window as a full page. What's generated runs across the top (the clips it joins, the
// pinned frames, the new footage), references and voice samples on the left, the prompt with its checks in the middle,
// and settings, presets and what gets sent on the right. With nothing open it offers what can be generated from the
// selected clip or the playhead.
import * as M from "./model.js";
import { state, P, bus } from "./model.js";
import { el, toast, debounce } from "./util.js";
import { RefsField } from "./imagepick.js";
import { EnhanceButton } from "./promptenhance.js";
import { openGenerate, sides, MODE_LABEL } from "./gendialog.js";
import { genSizeNode } from "./finalrender.js";
import { SettingsSource } from "./genpresets.js";
import { api } from "./util.js";

export class GeneratePage {
  constructor(app) {
    this.app = app;
    this.node = el("section#genPage");
    this.returnTo = "edit";
    this.mounted = null;
    bus.on("selection", () => { if (!this.mounted && document.body.dataset.page === "generate") this.renderEmpty(); });
    bus.on("page", (p) => { if (p === "generate" && !this.mounted) this.renderEmpty(); });
    this.renderEmpty();
    this.pictureJobs = new Set();
    this.pollPictures();
  }

  // ---------------------------------------------------------------- make a picture
  async openPicture() {
    const page = document.body.dataset.page;
    if (page !== "generate") this.returnTo = page || "edit";
    this.mounted = { mode: "picture" };
    this.app.setPage("generate");
    let status = null;
    try { status = await api("api/regen/status"); } catch (_) { /* no WanGP */ }
    let info = null, edited = false;
    const error = el("div.warn");
    const modelNote = el("div.dim.small");
    const prompt = el("textarea.rgprompt", { rows: 10, spellcheck: false, placeholder: "Describe the picture" });
    prompt.addEventListener("input", () => { edited = true; checks(); });
    const refs = new RefsField(this.app, { onChange: () => checks() });
    const refsSec = el("div.gp-sec", {}, el("div.gp-sech", {}, "Reference pictures"), refs.node);
    const checksRow = el("div.gp-checks");
    const s = P().settings;
    const size = el("select", {}, el("option", { value: "" }, "The settings' own size"), el("option", { value: `${s.width}x${s.height}` }, `Project size (${s.width} × ${s.height})`),
      el("option", { value: "1024x1024" }, "Square (1024 × 1024)"), el("option", { value: "832x1216" }, "Portrait (832 × 1216)"), el("option", { value: "1216x832" }, "Landscape (1216 × 832)"));
    const count = el("select", {}, [1, 2, 3, 4].map(n => el("option", { value: n }, `${n} picture${n > 1 ? "s" : ""}`)));
    const seedSel = el("select", {}, el("option", { value: "new" }, "New random seed"), el("option", { value: "custom" }, "Custom seed…"));
    const seedIn = el("input", { type: "number", min: 0, step: 1, style: { width: "130px" }, hidden: true });
    seedSel.addEventListener("change", () => { seedIn.hidden = seedSel.value !== "custom"; });
    const place = el("input", { type: "checkbox" });
    const go = el("button.primary.gp-go", { onclick: () => submit() }, "Queue in WanGP");
    const source = new SettingsSource({ status, onChange: () => prepare() });
    const sec = (title, ...c) => el("div.gp-sec", {}, el("div.gp-sech", {}, title), ...c);
    const checks = () => {
      checksRow.innerHTML = "";
      if (!info) return;
      const used = new Set([...prompt.value.matchAll(/<Picture\s+(\d+)>/gi)].map(x => +x[1]));
      const n = refs.count;
      const over = [...used].filter(k => k > n);
      if (over.length && !(info.refmodsArmed || []).length) checksRow.append(el("span.gp-bad", {}, `! <Picture ${over[0]}> is in the prompt, but ${n ? `only ${n} picture${n > 1 ? "s are" : " is"}` : "no pictures are"} sent`));
      else if (n) checksRow.append(el("span.gp-ok", {}, `✓ ${n} reference picture${n > 1 ? "s" : ""}`));
    };
    const prepare = debounce(async () => {
      error.textContent = "";
      try {
        info = await api("api/picture/prepare", { method: "POST", body: { useCurrent: source.value.useCurrent, preset: source.value.preset } });
        modelNote.textContent = `Model: ${info.model.name}`;
        refs.setSource(info.refs, source.value.preset ? "the preset" : "the Media Generator");
        refsSec.hidden = !info.takesRefs;
        if (!edited) prompt.value = info.prompt || "";
        go.disabled = !status?.available;
      } catch (e) { info = null; error.textContent = e.message; modelNote.textContent = ""; go.disabled = true; }
      checks();
    }, 150);
    const submit = async () => {
      if (!info) return;
      const seed = seedSel.value === "custom" ? parseInt(seedIn.value, 10) : -1;
      go.disabled = true;
      try {
        const job = await api("api/picture/submit", { method: "POST", body: { useCurrent: source.value.useCurrent, preset: source.value.preset, prompt: prompt.value,
          resolution: size.value || null, count: +count.value, seed: Number.isFinite(seed) ? seed : -1, refImages: refs.value, project: P().name,
          use: place.checked ? { at: state.playhead } : null } });
        this.pictureJobs.add(job.id);
        toast(`Picture queued in WanGP (${job.model}): it goes to the media bin when it's ready`);
        this.pollPictures(true);
        this.close();
      } catch (e) { error.textContent = e.message; go.disabled = false; }
    };
    this.mount({ label: "Make a picture", what: "A still from one of WanGP's image models (Flux, Qwen Image, Z-Image…), for start and end images, references or the timeline.",
      strip: el("div"), left: [refsSec, el("div.dim.small.gp-hint", {}, "Models that edit or compose pictures (Qwen Image Edit, Flux Kontext…) take reference pictures: name them in the prompt as <Picture 1>, <Picture 2>…")],
      center: [prompt, new EnhanceButton(prompt, () => ({ modelType: info?.model?.type, preset: source.value.preset,
        refImages: info?.takesRefs === false ? [] : refs.items.filter(r => !r.missing).map(r => r.mediaId ? { mediaId: r.mediaId, t: r.t || 0, name: r.name } : { path: r.path, name: r.name }) })).node, checksRow, error],
      right: [sec("Settings", source.node, modelNote, el("div.dim.small", { style: { marginTop: "4px" } }, "Needs an image model: pick one in the Video Generator tab, or a preset saved with one.")),
        sec("Size", size), sec("How many", count), sec("Seed", el("div", { style: { display: "flex", gap: "6px" } }, seedSel, seedIn)),
        sec("When it's ready", el("label.rrow", {}, place, el("span", {}, "Also put it on the timeline at the playhead"))),
        el("div.dim.small", {}, "Pictures go to the media bin, where the start / end image and reference pickers can use them.")],
      go });
    await source.ready;
    prepare();
  }

  // Finished pictures go to the project's media bin (and the timeline when asked).
  async pollPictures(soon = false) {
    clearTimeout(this.picTimer);
    const run = async () => {
      if (this.pictureJobs.size && P()) {
        try {
          const { jobs } = await api("api/picture/jobs");
          for (const j of jobs) {
            if (!this.pictureJobs.has(j.id) || ["queued", "running"].includes(j.status)) continue;
            this.pictureJobs.delete(j.id);
            api(`api/picture/jobs/${j.id}/dismiss`, { method: "POST" }).catch(() => {});
            if (j.status === "done" && j.media?.length) {
              M.edit("Picture from WanGP", () => { for (const m of j.media) M.registerMedia(m); });
              if (j.use && Number.isFinite(j.use.at)) {
                const track = P().tracks.find(t => t.kind === "video" && !t.captions && t.id !== M.primaryId()) || P().tracks.find(t => t.kind === "video");
                M.edit("Add picture", () => { M.placeMedia(j.media[0], track.id, j.use.at); });
              }
              bus.emit("media");
              toast(`${j.media.length > 1 ? `${j.media.length} pictures` : "Picture"} ready in the media bin`);
            } else if (j.status === "error") toast(`The picture failed: ${j.error}`, "error", 8000);
          }
        } catch (_) { /* the server is restarting */ }
      }
      this.picTimer = setTimeout(run, this.pictureJobs.size ? 2000 : 8000);
    };
    this.picTimer = setTimeout(run, soon ? 1500 : 8000);
  }

  // From a clip's menu, the Inspector's chips, a block: open the page on that generation.
  async open(mode, where, preset = {}) {
    const page = document.body.dataset.page;
    if (page !== "generate") this.returnTo = page || "edit";
    this.mounted = { mode };
    this.app.setPage("generate");
    this.node.innerHTML = "";
    this.node.append(el("div.gp-loading.dim", {}, "Preparing…"));
    return openGenerate(this.app, mode, where, preset, { page: this });
  }

  mount({ label, what, strip, left, center, right, go }) {
    this.node.innerHTML = "";
    const cancel = el("button", { onclick: () => this.close() }, "Cancel");
    const col = (cls, title, items, extra = null) => el(`div.gp-col.${cls}`, {}, title ? el("div.gp-colh", {}, title, extra) : null, el("div.gp-colb", {}, ...items.filter(Boolean)));
    this.node.append(
      el("div.gp-head", {}, el("div.gp-title", {}, el("div.gp-mode", {}, label), el("div.gp-what", {}, what)), strip),
      el("div.gp-body", {},
        col("gp-left", "References", left),
        col("gp-center", "Prompt", center),
        el("div.gp-col.gp-right", {}, el("div.gp-colb", {}, ...right.filter(Boolean)), el("div.gp-foot", {}, go, cancel))));
    this.mounted = { label };
    return { close: () => this.close(), box: this.node };
  }

  close() {
    this.mounted = null;
    this.renderEmpty();
    if (document.body.dataset.page === "generate") this.app.setPage(this.returnTo && this.returnTo !== "generate" ? this.returnTo : "edit");
  }

  // Nothing open: what can be generated from here.
  async renderEmpty() {
    if (this.mounted || !P()) return;
    this.node.innerHTML = "";
    const clip = M.selectedClips().find(c => M.trackKind(c.trackId) === "video" && !M.isStill(c));
    const btn = (mode, where, label, title) => {
      const sd = sides(mode, where);
      return el("button.gp-action", { disabled: !!sd.reason, title: sd.reason || title || "", onclick: () => this.open(mode, where) }, label);
    };
    const actions = [];
    if (clip) {
      actions.push(el("div.gp-acth", {}, `From “${clip.name || "the selected clip"}”`),
        el("div.gp-actrow", {},
          btn("extend", { clipId: clip.id }, "Extend", "Continue it from its last frames"),
          btn("prepend", { clipId: clip.id }, "Prepend", "What happens before it, running into its first frames"),
          btn("bridge", { clipId: clip.id }, "Bridge", "A new piece joining it to the next clip"),
          btn("replace", { clipId: clip.id }, "Replace", "Regenerate it so it joins its neighbours, as a new take"),
          this.app.regenerateRange ? el("button.gp-action", { title: "Mark part of the clip with the Range tool (R) or in / out points (I / O) first", onclick: () => { if (!this.app.regenerateRange(clip)) toast("Mark a range on the clip first (Range tool, or I / O)", "warn"); } }, "Regenerate the marked range") : null));
    } else actions.push(el("div.gp-acth.dim", {}, "Select a clip on the Edit page to extend, prepend, bridge or replace it."));
    // a new shot: at the playhead when it's over a gap on V1, else at the end of V1
    const v1 = M.primaryId();
    const gap = M.gapAt(v1, state.playhead);
    const at = gap ? state.playhead : M.timelineEnd();
    actions.push(el("div.gp-acth", {}, "New shot"), el("div.gp-actrow", {},
      btn("new", { trackId: v1, t: at }, gap ? "New shot at the playhead" : "New shot at the end of V1", "Generated from scratch with no pinned frames")));
    actions.push(el("div.gp-acth", {}, "Picture"), el("div.gp-actrow", {},
      el("button.gp-action", { title: "A still from an image model (Flux, Qwen Image, Z-Image…): for start and end images, references or the timeline", onclick: () => this.openPicture() }, "Make a picture…")));
    let status = null;
    try { status = await api("api/regen/status"); } catch (_) { /* no WanGP */ }
    if (this.mounted) return;
    const source = new SettingsSource({ status, onChange: () => {} });
    this.node.innerHTML = "";
    this.node.append(el("div.gp-empty", {},
      el("h2", {}, "Generate"),
      el("div.dim", { style: { marginBottom: "16px" } }, "Generate new footage in WanGP: continue a clip, run into one, join two, replace one between its neighbours, or make a new shot. Right-click a clip or empty track space on the Edit page for the same choices."),
      ...actions,
      this.app.armedRefmods ? el("div", {}, el("div.gp-acth", { style: { marginTop: "22px" } }, "RefMods from Refmods Studio"),
        el("div.gp-actrow", {}, el("span", {}, this.app.armedRefmods.length ? this.app.armedRefmods.map(r => `${String(r.mod).split("/").pop()} ×${(+r.strength || 1).toFixed(2)}`).join(", ") : "None (cleared)"),
          el("button.small", { title: "Generations use the RefMods their settings have again", onclick: () => { this.app.armedRefmods = null; this.app.armedRefmodOptions = null; this.renderEmpty(); } }, "Clear"))) : null,
      el("div.gp-acth", { style: { marginTop: "22px" } }, "Settings for generations"),
      el("div.dim.small", { style: { marginBottom: "6px" } }, "Pick a preset to have every generation use it, whatever the Video Generator tab shows (you can still choose per generation)."),
      source.node,
      el("div.gp-acth", { style: { marginTop: "22px" } }, "Generation size"),
      el("div.gp-gensize", {}, genSizeNode({ app: this.app }))));
  }
}
