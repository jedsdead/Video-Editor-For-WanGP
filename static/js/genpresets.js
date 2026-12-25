// Where a generation's settings come from: the clip's own (the settings saved in its file), the Media Generator's as
// they are now, or a preset saved in the editor (a snapshot of the Media Generator's settings, references and voice
// samples included). The choice is remembered and shared by every generate window, so loading a preset makes every
// generation use it until you pick something else.
import { api, el, modal, toast, prompt_, confirm_ } from "./util.js";

const KEY = "ve_gen_source";
export const loadSource = () => { try { return localStorage.getItem(KEY) || ""; } catch (_) { return ""; } };
export const saveSource = (v) => { try { localStorage.setItem(KEY, v); } catch (_) { /* storage blocked */ } };

let cache = null;
export async function presetList(force = false) {
  if (!cache || force) {
    try { cache = (await api("api/presets")).presets; } catch (_) { cache = cache || []; }
  }
  return cache;
}

const summary = (p) => [p.model, p.summary.steps ? `${p.summary.steps} steps` : null, p.summary.resolution || null,
  p.summary.loras.length ? `${p.summary.loras.length} LoRA${p.summary.loras.length > 1 ? "s" : ""}` : null,
  p.summary.refmods.length ? `RefMods: ${p.summary.refmods.join(", ")}` : null,
  p.summary.refs ? `${p.summary.refs} reference picture${p.summary.refs > 1 ? "s" : ""}` : null,
  p.summary.audio ? `${p.summary.audio} audio sample${p.summary.audio > 1 ? "s" : ""}` : null].filter(Boolean).join(" · ");

export async function savePresetFromGenerator(status) {
  if (!status?.current) { toast("Open the Video Generator tab first, so the editor has its settings, then come back", "warn", 6000); return null; }
  const name = await prompt_("Save as a preset", `The Media Generator's settings (${status.current.name}), with its LoRAs (reference pictures, voice samples and RefMods aren't saved in presets: you choose those per shot). Name:`, status.current.name);
  if (!name) return null;
  try {
    const p = await api("api/presets", { method: "POST", body: { name } });
    await presetList(true);
    toast(`Preset “${p.name}” saved`);
    return p;
  } catch (e) { toast(`Couldn't save the preset: ${e.message}`, "error", 6000); return null; }
}

// The picker: a select (clip / Media Generator / presets) with Save and Manage buttons. onChange(value) after a change.
export class SettingsSource {
  constructor({ status, clipLabel = null, clipDefault = true, clipNote = null, prefer = null, onChange = () => {} }) {
    this.prefer = prefer;
    this.status = status;
    this.clipNote = clipNote;
    this.clipLabel = clipLabel;
    this.onChange = onChange;
    this.select = el("select.gen-source");
    this.note = el("div.dim.small");
    this.node = el("div.gen-source-box", {},
      el("div", { style: { display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" } }, this.select,
        el("button.small", { title: "Save the Media Generator's current settings as a preset", onclick: async () => {
          const p = await savePresetFromGenerator(this.status);
          if (p) { await this.fill(); this.set(`preset:${p.id}`, true); }
        } }, "Save as preset…"),
        el("button.small", { title: "Rename, update or delete presets", onclick: () => openPresetManager(() => this.fill()) }, "Presets…")),
      this.note);
    this.select.addEventListener("change", () => { if (!this.prefer) saveSource(this.select.value); this.describe(); this.onChange(this.value); });
    this.clipDefault = clipDefault;
    this.ready = this.fill();
  }

  async fill() {
    const list = await presetList();
    const prev = this.select.value || this.prefer || loadSource();
    this.select.innerHTML = "";
    if (this.clipLabel) this.select.append(el("option", { value: "clip" }, this.clipLabel));
    this.select.append(el("option", { value: "current", disabled: !this.status?.current },
      this.status?.current ? `Media Generator now: ${this.status.current.name}` : "Media Generator now (open the Video Generator tab first)"));
    if (list.length) this.select.append(el("optgroup", { label: "Presets" }, ...list.map(p => el("option", { value: `preset:${p.id}` }, `${p.name} (${p.model})`))));
    this.presets = list;
    const ok = (v) => [...this.select.options].some(o => o.value === v && !o.disabled);
    // the remembered choice when it's still offered; else the clip's settings when it has them, else the Media Generator
    const want = ok(prev) && (prev !== "clip" || this.clipLabel) ? prev
      : this.clipLabel && this.clipDefault ? "clip" : ok("current") ? "current" : this.clipLabel ? "clip" : (list[0] ? `preset:${list[0].id}` : "current");
    this.select.value = want;
    this.describe();
  }

  set(value, notify = false) {
    this.select.value = value;
    saveSource(value);
    this.describe();
    if (notify) this.onChange(this.value);
  }

  describe() {
    const v = this.select.value;
    const p = v.startsWith("preset:") ? (this.presets || []).find(x => `preset:${x.id}` === v) : null;
    this.note.textContent = p ? `${summary(p)}. Used whatever the Media Generator shows.`
      : v === "current" ? "The model and settings the Video Generator tab had when you last switched to the editor."
      : v === "clip" ? this.clipNote || "The settings saved in the clip's file (its model, steps, LoRAs, references)." : "";
  }

  get value() {
    const v = this.select.value;
    return { useCurrent: v === "current", preset: v.startsWith("preset:") ? v.slice(7) : null, clip: v === "clip" };
  }
  get label() { return this.select.selectedOptions[0]?.textContent || ""; }
}

export async function openPresetManager(onDone = () => {}) {
  let status = null;
  try { status = await api("api/regen/status"); } catch (_) { /* no WanGP */ }
  const list = el("div.preset-list");
  const render = async () => {
    const presets = await presetList(true);
    list.innerHTML = "";
    if (!presets.length) list.append(el("div.dim", {}, "No presets yet. Set up the Video Generator tab the way you like it, come back here and click “Save the Media Generator's settings…”."));
    const def = loadSource();
    for (const p of presets) {
      const isDef = def === `preset:${p.id}`;
      list.append(el("div.preset-row", {},
        el("div.preset-main", {}, el("div.preset-name", {}, p.name, isDef ? el("span.chip.on", { style: { marginLeft: "8px" } }, "in use") : null), el("div.dim.small", {}, summary(p))),
        el("div.preset-btns", {},
          el("button.small", { title: "Every generation uses this preset until you choose otherwise", disabled: isDef, onclick: () => { saveSource(`preset:${p.id}`); toast(`Generations now use “${p.name}”`); render(); } }, "Use"),
          el("button.small", { title: "Replace it with the Media Generator's current settings", disabled: !status?.current, onclick: async () => {
            if (!await confirm_("Update preset", `Replace “${p.name}” with the Media Generator's current settings (${status.current.name})?`)) return;
            try { await api("api/presets", { method: "POST", body: { name: p.name, replace: p.id } }); toast(`“${p.name}” updated`); } catch (e) { toast(e.message, "error"); }
            render();
          } }, "Update"),
          el("button.small", { onclick: async () => {
            const n = await prompt_("Rename preset", "Name", p.name);
            if (!n) return;
            try { await api(`api/presets/${p.id}/rename`, { method: "POST", body: { name: n } }); } catch (e) { toast(e.message, "error"); }
            render();
          } }, "Rename"),
          el("button.small.danger", { onclick: async () => {
            if (!await confirm_("Delete preset", `Delete “${p.name}”? Clips made with it keep their settings.`)) return;
            try { await api(`api/presets/${p.id}`, { method: "DELETE" }); } catch (e) { toast(e.message, "error"); }
            if (loadSource() === `preset:${p.id}`) saveSource("");
            render();
          } }, "Delete"))));
    }
  };
  const useCurrent = el("button.small", { title: "Generations use the Video Generator tab's settings again", onclick: () => { saveSource("current"); toast("Generations use the Media Generator's current settings"); render(); } }, "Use the Media Generator's settings");
  modal({ title: "Generation presets", body: el("div", {},
      el("div.dim.small", { style: { marginBottom: "10px" } }, "A preset is a copy of the Media Generator's settings: model, steps, guidance, LoRAs and size. Reference pictures, voice samples and RefMods aren't part of it: you choose those per shot. Generations from the editor can use one whatever the Video Generator tab shows; pick it in a generate window or click Use here. Presets are shared by all your projects."),
      el("div", { style: { display: "flex", gap: "6px", marginBottom: "10px" } },
        el("button.small.primary", { disabled: !status?.current, onclick: async () => { if (await savePresetFromGenerator(status)) render(); } },
          status?.current ? `Save the Media Generator's settings (${status.current.name})…` : "Save the Media Generator's settings (open the Video Generator tab first)"), useCurrent),
      list),
    buttons: ["spacer", { label: "Close", primary: true }], onClose: onDone });
  render();
}
