// RefMods for a generation: existing mods from Refmods Studio's library, each with a strength and an on / off switch.
// Making mods stays in Studio. Until you change anything the run keeps the RefMods its settings have (the ones armed in
// the Media Generator, say); a choice made here, or sent from Studio (Send to Video Editor), replaces them.
import { api, el, modal } from "./util.js";

let libCache = null;
export async function refmodLibrary(force = false) {
  if (!libCache || force) {
    try { libCache = await api("api/refmods"); } catch (_) { libCache = { available: false, mods: [] }; }
  }
  return libCache;
}

const thumbUrl = (id, big = false) => `api/refmods/thumb?id=${encodeURIComponent(id)}${big ? "&big=1" : ""}`;
const leaf = (mod) => String(mod || "").replace(/\\/g, "/").split("/").pop();

export class RefModsField {
  constructor(app, { onChange = () => {} } = {}) {
    this.app = app;
    this.onChange = onChange;
    this.items = [];          // [{row, strength, on}]
    this.source = [];
    this.edited = false;
    this.options = null;      // panel-wide options sent from Refmods Studio with the rows
    this.defaults = null;     // Studio's defaults for picks made here
    this.list = el("div.rm-list");
    this.addBtn = el("button.small", { onclick: () => this.browse() }, "Add a RefMod…");
    this.reset = el("button.small", { hidden: true, title: "Use the RefMods the settings have again", onclick: () => { this.edited = false; this.items = this.source.map(x => ({ ...x })); this.render(); this.onChange(); } }, "Put back the settings' RefMods");
    this.clear = el("button.small", { hidden: true, onclick: () => { this.items = []; this.edited = true; this.render(); this.onChange(); } }, "Remove all");
    this.note = el("div.dim.small");
    this.node = el("div.rm", {}, this.list, el("div.refs-row", {}, this.addBtn, this.clear, this.reset), this.note);
    this.ready = refmodLibrary().then(lib => { this.lib = lib; this.render(); return lib; });
    this.render();
  }

  get available() { return !!this.lib?.available; }

  // rows: Refmods Studio's rows the settings carry (shown until you change the list)
  setSource(rows) {
    this.source = (rows || []).map(r => ({ row: r, strength: +r.strength || 1, on: r.on !== false }));
    if (!this.edited) this.items = this.source.map(x => ({ ...x }));
    this.render();
  }

  // a choice from elsewhere (a block, or Studio's Send to Video Editor): it replaces the settings' own
  setRows(rows, options = null) {
    this.options = options || null;
    this.items = (rows || []).map(r => ({ row: r, strength: +r.strength || 1, on: r.on !== false }));
    this.edited = true;
    this.render();
  }

  get value() {
    if (!this.edited) return null;
    return this.items.filter(i => i.on && i.strength > 0).map(i => { const r = { ...i.row, strength: i.strength }; delete r.on; return r; });
  }
  get names() { return this.items.filter(i => i.on && i.strength > 0).map(i => leaf(i.row.mod)); }

  async add(mod) {
    let rows = [];
    try {
      const res = await api("api/refmods/rows", { method: "POST", body: { picks: [{ id: mod.id, strength: 1, on: true }] } });
      rows = res.rows || [];
      if (res.defaults && Object.keys(res.defaults).length) this.defaults = res.defaults;
    }
    catch (e) { this.note.textContent = e.message; return; }
    if (!rows.length) { this.note.textContent = `${mod.name} can't be used here (only MiniMax H3 RefMods)`; return; }
    this.items.push({ row: rows[0], strength: +rows[0].strength || 1, on: true });
    this.edited = true;
    this.render();
    this.onChange();
  }

  render() {
    this.list.innerHTML = "";
    this.items.forEach((it, n) => {
      const id = `h3:${it.row.mod}`;
      const str = el("input", { type: "number", min: 0, max: 3, step: 0.05, value: it.strength, title: "Strength", style: { width: "64px" } });
      str.addEventListener("change", () => { it.strength = Math.max(0, +str.value || 0); this.edited = true; this.onChange(); });
      const on = el("input", { type: "checkbox", checked: it.on, title: "On" });
      on.addEventListener("change", () => { it.on = on.checked; this.edited = true; row.classList.toggle("off", !it.on); this.onChange(); });
      const row = el("div.rm-item" + (it.on ? "" : ".off"), { title: it.row.mod },
        el("img", { src: thumbUrl(id), onerror: (e) => { e.target.style.visibility = "hidden"; } }),
        el("div.rm-name", {}, leaf(it.row.mod)), on, str,
        el("button.refs-x", { title: "Remove", onclick: () => { this.items.splice(n, 1); this.edited = true; this.render(); this.onChange(); } }, "✕"));
      this.list.append(row);
    });
    if (!this.items.length) this.list.append(el("span.dim.small", {}, "None"));
    this.reset.hidden = !this.edited || !this.source.length;
    this.clear.hidden = !this.items.length;
    this.addBtn.disabled = !this.available;
    this.note.textContent = !this.lib ? "" : !this.available ? "Refmods Studio isn't installed: make and manage RefMods there."
      : this.edited ? "Chosen here: they replace the RefMods in the settings." : this.source.length ? "From the settings (armed in the Media Generator)." : "";
  }

  async browse() {
    const lib = await refmodLibrary(true);
    const mods = (lib.mods || []).filter(m => m.model === "h3" && m.usable !== false);
    const search = el("input", { type: "search", placeholder: "Search RefMods", style: { width: "100%", marginBottom: "8px" } });
    const kinds = el("select", {}, el("option", { value: "" }, "All kinds"), ...[...new Set(mods.map(m => m.kind))].map(k => el("option", { value: k }, k)));
    const grid = el("div.rm-grid");
    const fill = () => {
      const q = search.value.trim().toLowerCase();
      grid.innerHTML = "";
      const shown = mods.filter(m => (!kinds.value || m.kind === kinds.value) && (!q || `${m.name} ${m.description} ${m.concept} ${(m.packs || []).join(" ")}`.toLowerCase().includes(q)));
      for (const m of shown) {
        const taken = this.items.some(i => i.row.mod === m.name);
        grid.append(el("button.rm-card" + (taken ? ".taken" : ""), { disabled: taken, title: m.description || m.name, onclick: () => { this.add(m); dlg.close(); } },
          el("img", { src: thumbUrl(m.id), onerror: (e) => { e.target.style.visibility = "hidden"; } }),
          el("div.rm-card-name", {}, m.leaf || leaf(m.name)),
          el("div.dim.small", {}, [m.kind, m.length, m.has_audio ? "audio" : null, m.folder || null].filter(Boolean).join(" · "))));
      }
      if (!shown.length) grid.append(el("div.dim", {}, mods.length ? "No RefMods match." : "No MiniMax H3 RefMods yet: make them in Refmods Studio."));
    };
    search.addEventListener("input", fill);
    kinds.addEventListener("change", fill);
    const dlg = modal({ title: "Add a RefMod", body: el("div", {}, el("div", { style: { display: "flex", gap: "8px" } }, search, kinds), grid,
      el("div.dim.small", { style: { marginTop: "8px" } }, "Your RefMods library from Refmods Studio. Make new ones, edit them or build packs there.")),
      buttons: ["spacer", { label: "Close" }] });
    dlg.box.classList.add("wide");
    fill();
    setTimeout(() => search.focus(), 30);
  }
}
