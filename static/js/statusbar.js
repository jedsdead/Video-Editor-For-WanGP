// The status bar: every background job in one place (WanGP generations, exports, Compress, Enhance, Stabilise,
// transcription, Collect), with the GPU's memory. Click it for the list, where jobs can be stopped and a generation's
// clip found on the timeline.
import * as M from "./model.js";
import { bus } from "./model.js";
import { api, el, toast, uiZoom, viewH } from "./util.js";

const KIND = { regen: "WanGP", picture: "Picture", export: "Export", compress: "Compress", enhance: "Enhance", stabilise: "Stabilise", transcribe: "Transcribe", collect: "Collect" };
const ACTIVE = new Set(["queued", "running", "waiting"]);
const gb = (n) => `${(n / 2 ** 30).toFixed(1)} GB`;

export class StatusBar {
  constructor(app, node) {
    this.app = app;
    this.node = node;
    this.jobs = [];
    this.gpu = null;
    this.open = false;
    this.timer = null;
    node.addEventListener("click", (e) => { if (!e.target.closest("button")) this.toggleList(); });
    bus.on("jobs-changed", () => this.poll(300));
    this.poll(0);
  }

  poll(ms = 2000) {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try {
        const data = await api("api/activity");
        this.jobs = data.jobs || [];
        this.gpu = data.gpu;
        this.failed = false;
      } catch (_) { this.failed = true; }
      this.render();
      this.poll(this.jobs.some(j => ACTIVE.has(j.status)) ? 1000 : 3000);
    }, ms);
  }

  render() {
    const active = this.jobs.filter(j => ACTIVE.has(j.status));
    const running = active.filter(j => j.status === "running");
    const lead = running[0] || active[0];
    const done = this.jobs.filter(j => !ACTIVE.has(j.status));
    const parts = [el(`span.sb-dot${active.length ? ".busy" : ""}${this.failed ? ".off" : ""}`)];
    if (this.failed) parts.push(el("span", {}, "The editor's server isn't answering"));
    else if (!lead) parts.push(el("span.dim", {}, done.length ? this.summary(done[done.length - 1]) : "No jobs running"));
    else {
      parts.push(el("span.sb-kind", {}, KIND[lead.kind] || lead.kind), el("span.sb-label", {}, lead.label),
        el("div.sb-bar", {}, el("i", { style: { width: `${Math.round((lead.progress || 0) * 100)}%` } })),
        el("span.sb-pct", {}, lead.status === "running" ? `${Math.round((lead.progress || 0) * 100)}%` : "waiting"));
      const rest = active.length - 1;
      if (rest > 0) parts.push(el("span.dim", {}, `+ ${rest} more`));
    }
    const errors = done.filter(j => j.status === "error").length;
    parts.push(el("div.spacer"));
    if (errors) parts.push(el("span.sb-err", {}, `${errors} failed`));
    if (this.gpu) parts.push(el("span.dim", { title: this.gpu.name }, `GPU ${gb(this.gpu.used)} / ${gb(this.gpu.total)}`));
    parts.push(el("button.sb-toggle", { title: "All jobs", "aria-expanded": String(this.open), onclick: () => this.toggleList() }, `Jobs${this.jobs.length ? ` · ${this.jobs.length}` : ""} ${this.open ? "▾" : "▴"}`));
    this.node.replaceChildren(...parts);
    if (this.open) this.renderList();
  }

  summary(j) {
    const what = j.status === "done" ? "finished" : j.status === "error" ? "failed" : j.status;
    return `${KIND[j.kind] || j.kind} · ${j.label} ${what}`;
  }

  toggleList() { this.open = !this.open; if (!this.open) this.list?.remove(); this.render(); }

  renderList() {
    if (!this.list || !this.list.isConnected) {
      this.list = el("div.sb-list", { role: "dialog", "aria-label": "Jobs" });
      document.getElementById("menuLayer").append(this.list);
      const away = (e) => { if (!this.list?.contains(e.target) && !this.node.contains(e.target)) { this.open = false; this.list?.remove(); window.removeEventListener("pointerdown", away, true); this.render(); } };
      setTimeout(() => window.addEventListener("pointerdown", away, true), 0);
    }
    const z = uiZoom(), r = this.node.getBoundingClientRect();
    this.list.style.bottom = `${viewH() - r.top / z + 6}px`;
    const rows = this.jobs.length ? this.jobs.slice().reverse().map(j => {
      const pct = Math.round((j.progress || 0) * 100);
      const clip = j.clipId && M.getClip(j.clipId);
      return el(`div.sb-row.${j.status}`, {},
        el("span.sb-kind", {}, KIND[j.kind] || j.kind),
        el("div.sb-main", {},
          el("div.sb-title", {}, j.label, clip ? el("button.small.link", { title: "Select its clip on the timeline", onclick: () => { M.select([clip.id]); this.app.playback.seek(clip.start); bus.emit("selection"); } }, "Show clip") : null),
          el("div.sb-msg", {}, j.status === "running" ? `${pct}% · ${j.message || ""}` : j.status === "done" ? "Done" : j.message || j.status),
          ACTIVE.has(j.status) ? el("div.sb-bar", {}, el("i", { style: { width: `${pct}%` } })) : null),
        j.cancel ? el("button.small", { onclick: async () => {
          try { await api(`api/activity/${j.kind}/${j.id}/cancel`, { method: "POST" }); this.poll(200); } catch (e) { toast(e.message, "error"); }
        } }, "Stop") : null);
    }) : [el("div.empty-note", {}, "Nothing is running. Generations, exports, Compress, Enhance, Stabilise and transcription show here.")];
    this.list.replaceChildren(el("div.sb-head", {}, "Jobs"), ...rows);
  }
}
