// An Enhance button for a prompt box: WanGP's own Prompt Enhancer rewrites the text in the format of the run's model
// (an H3 prompt for MiniMax H3...). Undo puts back what was there.
import { api, el, toast } from "./util.js";

let statusCache = null;
async function enhancerStatus() {
  if (!statusCache) { try { statusCache = await api("api/promptenhance/status"); } catch (_) { statusCache = { available: false, reason: "The editor's server isn't reachable" }; } }
  return statusCache;
}

// context(): { modelType, preset, inline, seconds, refImages, startImage, endImage, refmods } for the request, read when
// the button is pressed. refImages / refmods null: the settings' own (the Media Generator's, a preset's) are used.
export class EnhanceButton {
  constructor(box, context = () => ({})) {
    this.box = box;
    this.context = context;
    this.undoText = null;
    this.job = null;
    this.go = el("button.small", { title: "Rewrite the prompt with WanGP's Prompt Enhancer, in the format of the run's model", onclick: () => this.run() }, "✦ Enhance");
    this.think = el("input", { type: "checkbox", title: "Let the enhancer reason first: slower, often better for long or complicated prompts" });
    this.stopBtn = el("button.small", { hidden: true, onclick: () => this.stop() }, "Stop");
    this.undo = el("button.small", { hidden: true, title: "Put back the prompt from before the enhancer", onclick: () => this.restore() }, "Undo");
    this.state = el("span.dim.small");
    this.node = el("div.pe-row", {}, this.go, el("label.pe-think", {}, this.think, "Think first"), this.stopBtn, this.undo, this.state);
    enhancerStatus().then(s => { if (!s.available) { this.go.disabled = true; this.go.title = s.reason; this.state.textContent = ""; } });
  }

  async run() {
    const text = this.box.value.trim();
    if (!text) { toast("Write something first: the enhancer expands it", "warn"); return; }
    this.go.disabled = true; this.stopBtn.hidden = false; this.undo.hidden = true;
    this.state.textContent = "Starting the enhancer…";
    let id;
    try { id = (await api("api/promptenhance", { method: "POST", body: { prompt: text, think: this.think.checked, ...this.context() } })).id; }
    catch (e) { this.finish(); this.state.textContent = e.message; return; }
    this.job = id;
    while (this.job === id) {
      await new Promise(r => setTimeout(r, 500));
      let s;
      try { s = await api(`api/promptenhance/${id}`); } catch (_) { continue; }
      if (!s.done) {
        const p = s.progress || {};
        this.state.textContent = (p.desc || "Enhancing") + (p.total ? ` · ${p.done} / ${p.total}` : "");
        continue;
      }
      this.finish();
      if (s.error) { this.state.textContent = s.error === "Stopped" ? "Stopped: the prompt is unchanged." : s.error; return; }
      this.undoText = this.box.value;
      this.box.value = s.text;
      this.box.dispatchEvent(new Event("input", { bubbles: true }));
      this.undo.hidden = false;
      const n = (s.pictures || []).length;
      this.state.textContent = `Enhanced${n ? ` (it saw ${n} picture${n > 1 ? "s" : ""}: the references and RefMods)` : ""}. Read it through; Undo puts back what was there.`;
      this.state.title = (s.pictures || []).join("\n");
      return;
    }
  }

  stop() { if (this.job) api(`api/promptenhance/${this.job}/stop`, { method: "POST" }).catch(() => {}); this.state.textContent = "Stopping…"; }

  finish() { this.job = null; this.go.disabled = false; this.stopBtn.hidden = true; }

  restore() {
    if (this.undoText == null) return;
    this.box.value = this.undoText;
    this.undoText = null;
    this.box.dispatchEvent(new Event("input", { bubbles: true }));
    this.undo.hidden = true;
    this.state.textContent = "";
  }
}
