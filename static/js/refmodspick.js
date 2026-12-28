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
// a row's options in a few words: "contact sheet · 80% · no audio"
function summary(r, info) {
  const bits = [];
  const sendAs = r.send_as || (r.as_video ? "video" : null);
  if (sendAs === "sheet") bits.push("contact sheet"); else if (sendAs === "group") bits.push("group"); else if (sendAs === "video" && info?.kind !== "video") bits.push("as video");
  if (r.influence_pct != null && r.influence_pct < 100) bits.push(`${r.influence_pct}%`);
  if (r.label) bits.push(`<${sendAs === "video" || info?.kind === "video" ? "Video" : "Picture"} ${r.label}>`);
  if ((info?.has_audio ?? true) && r.use_audio === false) bits.push("no audio");
  if (r.clean && r.use_audio !== false) bits.push("clean sound");
  return bits.length ? `· ${bits.join(" · ")}` : "";
}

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
  // from: where they come from, for the note ("the shot", "the preset", "the Media Generator"…)
  setSource(rows, from = null) {
    this.from = from;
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
      const res = await api("api/refmods/rows", { method: "POST", body: { picks: [{ id: mod.id, on: true }] } });   // (the mod's saved settings fill the rest: Studio 1.9+)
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
      const info = (this.lib?.mods || []).find(m => m.name === it.row.mod) || null;
      const str = el("input", { type: "number", min: 0, max: 3, step: 0.05, value: it.strength, title: "Strength", style: { width: "64px" } });
      str.addEventListener("change", () => { it.strength = Math.max(0, +str.value || 0); this.edited = true; this.onChange(); });
      const on = el("input", { type: "checkbox", checked: it.on, title: "On" });
      on.addEventListener("change", () => { it.on = on.checked; this.edited = true; row.classList.toggle("off", !it.on); this.onChange(); });
      const more = el("button.small.rm-more", { title: "How this mod is sent", onclick: () => { it.open = !it.open; opts.hidden = !it.open; more.classList.toggle("on", !!it.open); } }, "Options");
      const opts = this.options_(it, info);
      opts.hidden = !it.open;
      const row = el("div.rm-item" + (it.on ? "" : ".off"), { title: it.row.mod },
        el("div.rm-top", {},
          el("img", { src: thumbUrl(id), alt: "", onerror: (e) => { e.target.replaceWith(el("span.rm-noimg", {}, "RefMod")); } }),
          el("div.rm-name", {}, leaf(it.row.mod), el("span.dim.small", {}, " " + summary(it.row, info))), on, str, more,
          el("button.refs-x", { title: "Remove", onclick: () => { this.items.splice(n, 1); this.edited = true; this.render(); this.onChange(); } }, "✕")),
        opts);
      this.list.append(row);
    });
    if (!this.items.length) this.list.append(el("span.dim.small", {}, "None"));
    this.reset.hidden = !this.edited || !this.source.length;
    this.clear.hidden = !this.items.length;
    this.addBtn.disabled = !this.available;
    this.note.textContent = !this.lib ? "" : !this.available ? "No RefMods found: make them with Refmods Studio or a RefMod plugin."
      : this.edited ? "Chosen here: they replace the RefMods in the settings." : this.source.length ? `From ${this.from || "the settings"}.` : "";
  }

  // The per-mod options (Refmods Studio's Arm page): how a pictures mod is sent, its soundtrack, how strongly it's held,
  // and the <Picture N> / <Audio N> it takes. Kept in the row whichever RefMod plugin runs it; each uses what it knows.
  options_(it, info) {
    const r = it.row;
    const changed = () => { this.edited = true; this.onChange(); this.render(); };
    const sendAs = r.send_as || (r.as_video ? "video" : "pictures");
    const picturesMod = !info || info.kind === "image";
    const send = el("select", { title: "How the mod's pictures are sent" },
      ...[["pictures", "Separate pictures"], ["sheet", "One contact sheet"], ["video", "As a video"], ["group", "As a group"]].map(([v, l]) => el("option", { value: v }, l)));
    send.value = sendAs;
    send.addEventListener("change", () => {
      r.as_video = send.value === "video";
      if (send.value === "sheet" || send.value === "group") r.send_as = send.value; else delete r.send_as;
      changed();
    });
    const audioOk = !info || info.has_audio;
    const useAudio = el("input", { type: "checkbox", checked: r.use_audio !== false });
    useAudio.addEventListener("change", () => { r.use_audio = useAudio.checked; if (!r.use_audio) delete r.audio_label; changed(); });
    const clean = el("input", { type: "checkbox", checked: !!r.clean });
    clean.addEventListener("change", () => { if (clean.checked) r.clean = true; else delete r.clean; changed(); });
    const infl = el("input", { type: "number", min: 0, max: 100, step: 5, value: r.influence_pct ?? 100, style: { width: "64px" } });
    infl.addEventListener("change", () => { const v = Math.max(0, Math.min(100, Math.round(+infl.value || 0))); if (v < 100) r.influence_pct = v; else delete r.influence_pct; changed(); });
    const labelSel = (key, kind, max) => {
      const sel = el("select", { title: `The <${kind} N> this mod takes in the prompt` }, el("option", { value: "" }, "Auto"),
        ...Array.from({ length: max }, (_, i) => el("option", { value: String(i + 1) }, `<${kind} ${i + 1}>`)));
      sel.value = r[key] ? String(r[key]) : "";
      sel.addEventListener("change", () => { if (sel.value) r[key] = +sel.value; else delete r[key]; changed(); });
      return sel;
    };
    const kindLabel = info?.kind === "video" || sendAs === "video" ? "Video" : "Picture";
    const studio = !!this.lib?.studio;
    return el("div.rm-opts", {},
      picturesMod ? el("label", {}, el("span", {}, "Send as"), send) : null,
      el("label", {}, el("span", {}, "Influence"), infl, el("span.dim", {}, "%")),
      el("label", {}, el("span", {}, "Label"), labelSel("label", kindLabel, 20)),
      audioOk ? el("label.rm-check", {}, useAudio, el("span", {}, "Use its audio")) : null,
      audioOk && r.use_audio !== false ? el("label", {}, el("span", {}, "Audio label"), labelSel("audio_label", "Audio", 9)) : null,
      audioOk && r.use_audio !== false ? el("label.rm-check", {}, clean, el("span", {}, "Clean the sound")) : null,
      studio ? null : el("div.dim.small.rm-optnote", {}, "Refmods Studio isn't loaded: your RefMod plugin uses the options it supports (groups and influence are Studio's)."));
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
          el("img", { src: thumbUrl(m.id), alt: "", onerror: (e) => { e.target.replaceWith(el("span.rm-noimg", {}, "RefMod")); } }),
          el("div.rm-card-name", {}, m.leaf || leaf(m.name)),
          el("div.dim.small", {}, [m.kind, m.length, m.has_audio ? "audio" : null, m.folder || null].filter(Boolean).join(" · ")),
          m.cast ? el("div.small.rm-cast", { title: "Its cast, written into the prompt by Add definitions" }, `${m.cast.kind && m.cast.kind !== "Character" ? m.cast.kind + ": " : ""}${m.cast.name || "cast set"}`) : null,
          m.defaults ? el("div.dim.small", { title: "Added with the settings saved for it in Refmods Studio" }, `saved: ${[m.defaults.send_as, m.defaults.strength != null ? `strength ${m.defaults.strength}` : null, m.defaults.influence_pct != null ? `${m.defaults.influence_pct}%` : null].filter(Boolean).join(" · ")}`) : null));
      }
      if (!shown.length) grid.append(el("div.dim", {}, mods.length ? "No RefMods match." : "No MiniMax H3 RefMods yet: make them in Refmods Studio or your RefMod plugin."));
    };
    search.addEventListener("input", fill);
    kinds.addEventListener("change", fill);
    const dlg = modal({ title: "Add a RefMod", body: el("div", {}, el("div", { style: { display: "flex", gap: "8px" } }, search, kinds), grid,
      el("div.dim.small", { style: { marginTop: "8px" } }, lib.studio ? "Your RefMods library from Refmods Studio. Make new ones, edit them or build packs there." : "The mods in your RefMod plugin's folder (loras/refmods_plugin/minimax_h3). Make new ones there.")),
      buttons: ["spacer", { label: "Close" }] });
    dlg.box.classList.add("wide");
    fill();
    setTimeout(() => search.focus(), 30);
  }
}
