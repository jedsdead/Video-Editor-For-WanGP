// Cast: the project's characters. Each member has a name, a description, reference pictures, voice samples and
// (with a RefMod plugin) RefMods. A shot picks members with the Cast picker: their pictures, voices and RefMods fill
// its References, Voice / audio and RefMods, in the order they're picked, and "Add definitions" writes a
// subject_definitions line per member into the prompt (<Subject 1> is Mara, … from <Picture 1>. Voice reference:
// <Audio 1>.). Members can be saved to a shared library and loaded into other projects.
import * as M from "./model.js";
import { P, bus } from "./model.js";
import { el, modal, toast, api, confirm_ } from "./util.js";
import { RefsField, AudioRefsField } from "./imagepick.js";
import { RefModsField } from "./refmodspick.js";

const thumb = (r) => r?.mediaId ? `api/media/${r.mediaId}/frame?t=${(r.t || 0).toFixed(3)}` : "";
const SOURCE = { showrunner: "Showrunner", promptbuilder: "Prompt Builder", studio: "Refmods Studio", library: "Library", project: "" };

// ---------------------------------------------------------------- what a set of members gives a shot
// ids: member ids in pick order. Pictures, voices and RefMods of each, each tagged with the member it came from.
export function castFill(ids) {
  const refs = [], audio = [], rows = [];
  for (const id of ids || []) {
    const m = M.getMember(id);
    if (!m) continue;
    for (const r of m.pictures || []) refs.push({ ...r, cast: id });
    for (const a of m.voice || []) audio.push({ ...a, cast: id });
    for (const row of m.refmods || []) rows.push({ row: { ...row }, strength: +row.strength || 1, on: row.on !== false, cast: id });
  }
  return { refs, audio, rows };
}

// Items added by hand that a member already gives (the same picture, voice or mod) are left out after the cast's.
const itemKey = (x) => x.row ? `mod:${x.row.mod}` : x.mod ? `mod:${x.mod}` : x.mediaId ? `${x.mediaId}@${(+x.t || 0).toFixed(2)}` : `path:${x.path}`;
export function withoutCast(own, castItems) {
  const have = new Set(castItems.map(itemKey));
  return own.filter(x => !have.has(itemKey(x)));
}

// The subject_definitions lines for these members. pictureOffset: pictures counted before the references (a start /
// end image); audioOffset likewise. Numbers follow castFill's order.
export function definitionLines(ids, { pictureOffset = 0, audioOffset = 0, subjectOffset = 0 } = {}) {
  const lines = [];
  let pic = pictureOffset, aud = audioOffset, subject = subjectOffset;
  for (const id of ids || []) {
    const m = M.getMember(id);
    if (!m) continue;
    subject++;
    const pics = (m.pictures || []).map(() => `<Picture ${++pic}>`);
    const voices = (m.voice || []).map(() => `<Audio ${++aud}>`);
    const desc = String(m.desc || "").trim().replace(/\.+$/, "");
    let text = `<Subject ${subject}> is ${M.memberName(m)}${desc ? `, ${desc}` : ""}`;
    if (pics.length) text += `${desc ? "," : ""} from ${pics.length > 1 ? pics.slice(0, -1).join(", ") + " and " + pics[pics.length - 1] : pics[0]}`;
    text += ".";
    if (voices.length) text += ` Voice reference: ${voices.join(", ")}.`;
    lines.push(text);
  }
  return lines;
}

// The prompt with these sections ({name: text}): each replaces the section of that name, else goes in (summary only
// when the prompt has none: it's the user's). subject_definitions goes first, retention_analysis after it.
export function withSections(prompt, sections) {
  const text = String(prompt || "");
  // the prompt as [preamble, {name, raw}…]: a section runs from its "name:" line to the next one
  const head = /^([a-z_][a-z0-9_ ]*):[ \t]*$/i;
  const lines = text.split("\n");
  const parts = [];
  let pre = [], cur = null;
  for (const line of lines) {
    const m = head.exec(line.trim());
    if (m) { cur = { name: m[1].toLowerCase(), raw: [line] }; parts.push(cur); }
    else if (cur) cur.raw.push(line);
    else pre.push(line);
  }
  const block = (name, body) => ({ name, raw: [`${name}:`, ...String(body).trim().split("\n")] });
  const has = (name) => parts.findIndex(p => p.name === name);
  for (const [name, body] of Object.entries(sections)) {
    if (!String(body || "").trim()) continue;
    const at = has(name);
    if (at >= 0) { if (name !== "summary") parts[at] = block(name, body); continue; }   // (a summary there is the user's)
    // where it goes: subject_definitions first, then summary, then retention_analysis
    const after = { subject_definitions: [], summary: ["subject_definitions"], retention_analysis: ["subject_definitions", "summary"] }[name] || [];
    const prev = Math.max(-1, ...after.map(has));
    parts.splice(prev + 1, 0, block(name, body));
  }
  const tidy = (raw) => { const r = raw.slice(); while (r.length > 1 && !r[r.length - 1].trim()) r.pop(); return r.join("\n"); };
  const body = parts.map(p => tidy(p.raw));
  const preText = pre.join("\n").trim();
  if (!parts.length) return text;
  // plain text with no sections: the new ones go first, the text after them
  return preText ? (parts.every(p => Object.keys(sections).includes(p.name)) ? `${body.join("\n")}\n\n${preText}` : `${preText}\n${body.join("\n")}`) : body.join("\n");
}

// The prompt with these definitions: they replace a subject_definitions section it has, else go first.
export function withDefinitions(prompt, lines) {
  const text = String(prompt || "");
  if (!lines.length) return text;
  const block = `subject_definitions:\n${lines.join("\n")}`;
  const m = /(^|\n)subject_definitions:[ \t]*\n([\s\S]*?)(?=\n[a-z_][a-z0-9_ ]*:[ \t]*(\n|$)|$)/i.exec(text);
  if (m) {
    const start = m.index + m[1].length;
    return text.slice(0, start) + block + text.slice(m.index + m[0].length);
  }
  return text.trim() ? `${block}\n\n${text}` : `${block}\n`;
}

// ---------------------------------------------------------------- the picker on a shot
// Chips for the project's members; picking fills the given fields (RefsField, AudioRefsField, RefModsField), keeping
// anything added to them by hand. onChange(ids) after a change.
export class CastPicker {
  constructor({ refsField = null, audioField = null, refmodsField = null, prompt = null, offsets = () => ({}), onChange = () => {} } = {}) {
    Object.assign(this, { refsField, audioField, refmodsField, prompt, offsets, onChange });
    this.ids = [];
    this.chips = el("div.cast-chips");
    this.defBtn = el("button.small", { title: "Write a subject_definitions line for each picked member into the prompt (replacing the ones it has)", onclick: () => this.addDefinitions() }, "Add definitions");
    this.note = el("div.dim.small");
    this.node = el("div.cast-pick", {}, this.chips, el("div.refs-row", {}, this.defBtn, el("button.small", { title: "Open the Cast page", onclick: () => bus.emit("open-cast-page") }, "Edit cast…")), this.note);
    this.render();
  }

  set(ids, apply = false) {
    this.ids = (ids || []).filter(id => M.getMember(id));
    if (apply) this.apply(); else this.render();
  }
  get value() { return this.ids.slice(); }

  toggle(id) {
    this.locked = false;          // picked here now: the cast's pictures go first, in pick order
    this.ids = this.ids.includes(id) ? this.ids.filter(x => x !== id) : [...this.ids, id];
    this.apply();
    this.onChange(this.value);
  }

  // the cast's items first (in pick order), then whatever was added by hand
  apply() {
    const fill = castFill(this.ids);
    const merge = (field, items) => {
      if (!field) return;
      field.items = [...items, ...withoutCast(field.items.filter(x => !x.cast), items)];
      field.edited = true;
      field.render();
      field.onChange?.();
    };
    merge(this.refsField, fill.refs);
    if (this.audioField) { if (fill.audio.length && !this.audioField.items.some(x => !x.cast)) this.audioField.mode = "reference"; }
    merge(this.audioField, fill.audio);
    if (this.refmodsField && (fill.rows.length || this.refmodsField.items.some(x => x.cast))) merge(this.refmodsField, fill.rows);
    this.render();
  }

  // The cast's lines, and with Refmods Studio 1.9+ the RefMods' own cast (its subject_definitions, summary and
  // retention_analysis, numbered as the run numbers them); members without RefMods follow Studio's subjects.
  async addDefinitions() {
    if (!this.prompt) return;
    const off = this.offsets() || {};
    const rows = (this.refmodsField?.items || []).filter(i => i.on && i.strength > 0).map(i => ({ ...i.row, strength: i.strength }));
    let studio = null;
    if (rows.length) {
      try {
        const refs = (this.refsField?.items || []).filter(r => !r.missing).length;
        const r = await api("api/refmods/cast", { method: "POST", body: { rows, refs, start: (off.pictureOffset || 0) >= 1, end: (off.pictureOffset || 0) >= 2 } });
        studio = r.cast || null;
      } catch (e) { studio = null; }
    }
    // members whose RefMods Studio described aren't described twice
    const ids = studio ? this.ids.filter(id => !(M.getMember(id)?.refmods || []).length) : this.ids;
    const lines = definitionLines(ids, { ...off, subjectOffset: studio?.subjects || 0 });
    if (!lines.length && !studio) { toast(rows.length ? "Pick cast members first (or give the RefMods a cast in Refmods Studio)" : "Pick cast members first", "warn"); return; }
    const defs = [studio?.subject_definitions, lines.join("\n")].filter(x => x && x.trim()).join("\n");
    this.prompt.value = withSections(this.prompt.value, { subject_definitions: defs, summary: studio?.summary || "", retention_analysis: studio?.retention_analysis || "" });
    this.prompt.dispatchEvent(new Event("input", { bubbles: true }));
  }

  render() {
    const list = M.castList();
    this.chips.innerHTML = "";
    if (!list.length) {
      this.chips.append(el("span.dim.small", {}, "No cast in this project yet: add members in the Cast panel."));
      this.defBtn.disabled = true;
      return;
    }
    for (const m of list) {
      const n = this.ids.indexOf(m.id);
      const pic = thumb((m.pictures || [])[0]);
      this.chips.append(el("button.cast-chip" + (n >= 0 ? ".on" : ""), { title: n >= 0 ? `Remove ${M.memberName(m)} from this shot` : `Add ${M.memberName(m)} to this shot`, onclick: (e) => { e.preventDefault(); this.toggle(m.id); } },
        pic ? el("img", { src: pic, alt: "" }) : el("span.cast-dot", { style: { background: m.color || "#666" } }),
        el("span", {}, M.memberName(m)), n >= 0 ? el("span.cast-num", {}, String(n + 1)) : null));
    }
    this.defBtn.disabled = !this.prompt || !(this.ids.length || (this.refmodsField?.items || []).some(i => i.on));
    const picked = this.ids.map(M.getMember).filter(Boolean);
    this.note.textContent = !picked.length ? "" : picked.map((m, i) => `<Subject ${i + 1}> ${M.memberName(m)}`).join(" · ") +
      (this.locked ? ". Their pictures, voices and RefMods stay in the order the prompt was written for (as Prompt Builder sent them, or as the clip was made), so its labels stay right; picking cast here re-orders them."
                   : ". Their pictures, voices and RefMods are added below (you can still add more by hand).");
  }
}

// ---------------------------------------------------------------- a member's window
export function openMemberEditor(app, member = null, onDone = () => {}) {
  const m = member ? M.getMember(member.id) : null;
  const name = el("input", { type: "text", value: m?.name || "", placeholder: "Mara", style: { width: "100%" } });
  const desc = el("textarea", { rows: 3, placeholder: "a woman in her thirties, cropped silver hair, long oilskin coat", style: { width: "100%" } });
  desc.value = m?.desc || "";
  const pics = new RefsField(app);
  pics.items = (m?.pictures || []).map(r => ({ ...r })); pics.edited = true; pics.render();
  const voice = new AudioRefsField(app);
  voice.items = (m?.voice || []).map(r => ({ ...r })); voice.edited = true; voice.soundtrackOk = false; voice.render();
  const mods = new RefModsField(app);
  if (m?.refmods?.length) mods.setRows(m.refmods, m.refmodOptions);
  const modsRow = el("div.field.wide", {}, el("label", {}, "RefMods"), el("div", {}, mods.node, el("div.dim.small", {}, "Added to every shot this member is in, with the options set here (Options on each mod).")));
  mods.ready.then(() => { modsRow.hidden = !mods.available && !mods.items.length; });
  for (const x of [pics.reset, pics.note, voice.reset, voice.note, voice.modeSel, mods.reset, mods.note]) if (x) x.style.display = "none";
  const preview = el("div.cast-def");
  const showDef = () => {
    const tmp = { id: "__preview", name: name.value, desc: desc.value, pictures: pics.items, voice: voice.items };
    P().cast.push(tmp);
    try { preview.textContent = definitionLines(["__preview"])[0] || ""; } finally { P().cast = P().cast.filter(x => x !== tmp); }
  };
  for (const x of [name, desc]) x.addEventListener("input", showDef);
  pics.onChange = showDef; voice.onChange = showDef;
  showDef();
  const src = m?.source && SOURCE[m.source.kind] ? el("div.dim.small", { style: { marginBottom: "8px" } }, `From ${SOURCE[m.source.kind]}${m.source.title ? ` · ${m.source.title}` : ""}.`) : null;
  modal({ title: m ? `Cast member · ${M.memberName(m)}` : "New cast member", body: el("div.cast-editor", {}, src,
      el("div.field.wide", {}, el("label", {}, "Name"), name),
      el("div.field.wide", {}, el("label", {}, "Description"), el("div", {}, desc, el("div.dim.small", {}, "How the prompt describes them. Written into the definition line."))),
      el("div.field.wide", {}, el("label", {}, "Pictures"), el("div", {}, pics.node, el("div.dim.small", {}, "Reference pictures (the first one leads). A frame at the playhead works too."))),
      el("div.field.wide", {}, el("label", {}, "Voice"), el("div", {}, voice.node, el("div.dim.small", {}, "A voice sample for models that take audio references (H3 Ref2VA)."))),
      modsRow,
      el("div.field.wide", {}, el("label", {}, "Definition"), preview)),
    buttons: [
      m ? { label: "Save to library", title: "Keep this member in your cast library, for other projects", action: () => { save(); saveToLibrary(M.getMember(m.id)); } } : null,
      "spacer", { label: "Cancel" },
      { label: m ? "Save" : "Add", primary: true, action: () => { save(); } }].filter(Boolean) });
  function save() {
    const v = { name: name.value.trim(), desc: desc.value.trim(),
      pictures: pics.items.filter(r => r.mediaId).map(r => ({ mediaId: r.mediaId, t: r.t || 0, name: r.name })),
      voice: voice.items.filter(r => r.mediaId).map(r => ({ mediaId: r.mediaId, name: r.name })),
      refmods: mods.edited ? (mods.value || []) : (m?.refmods ?? null), refmodOptions: mods.edited ? mods.options : (m?.refmodOptions ?? null) };
    if (!v.name) v.name = "Unnamed";
    let id = m?.id;
    M.edit(m ? "Edit cast member" : "Add cast member", () => { if (m) M.updateMember(m.id, v); else id = M.addMember(v).id; });
    bus.emit("cast");
    onDone(id);
  }
}

export async function saveToLibrary(member) {
  if (!member) return;
  try {
    const r = await api("api/cast/library", { method: "POST", body: { member } });
    toast(`${r.name} saved to your cast library`);
  } catch (e) { toast(`Couldn't save to the library: ${e.message}`, "error", 6000); }
}

export async function openLibrary(app) {
  let list = [];
  const box = el("div.cast-lib");
  const render = async () => {
    try { list = (await api("api/cast/library")).members || []; } catch (e) { toast(`Couldn't read the cast library: ${e.message}`, "error"); return; }
    box.innerHTML = "";
    if (!list.length) { box.append(el("div.empty-note", {}, "Your cast library is empty. Open a member and choose Save to library to keep them for other projects.")); return; }
    for (const x of list) {
      const inProject = M.castList().some(m => m.source?.kind === "library" && m.source.id === x.id || M.memberName(m).toLowerCase() === x.name.toLowerCase());
      box.append(el("div.cast-row", {},
        x.thumb ? el("img.cast-face", { src: `api/cast/library/${x.id}/file?name=${encodeURIComponent(x.thumb)}`, alt: "" }) : el("span.cast-face"),
        el("div.cast-info", {}, el("b", {}, x.name), el("span.dim.small", {}, [x.desc ? x.desc.slice(0, 80) : null, `${x.pictures} picture${x.pictures === 1 ? "" : "s"}`, x.voice ? "voice" : null, x.refmods ? `${x.refmods} RefMod${x.refmods === 1 ? "" : "s"}` : null].filter(Boolean).join(" · "))),
        el("button.small", { disabled: inProject, title: inProject ? "Already in this project" : "Add to this project's cast", onclick: async () => { await loadFromLibrary(x.id); render(); } }, inProject ? "In project" : "Add"),
        el("button.icon", { title: "Delete from the library", onclick: async () => { if (!await confirm_("Delete from the library", `Delete ${x.name} from your cast library? Projects that use them keep their copy.`, "Delete")) return; await api(`api/cast/library/${x.id}`, { method: "DELETE" }); render(); } }, "✕")));
    }
  };
  modal({ title: "Cast library", body: el("div", {}, el("div.dim.small", { style: { marginBottom: "8px" } }, "Members saved from your projects, with copies of their pictures and voices. Adding one puts a copy in this project's cast."), box),
    buttons: ["spacer", { label: "Close", primary: true }] });
  render();
}

export async function loadFromLibrary(id) {
  try {
    const r = await api(`api/cast/library/${id}/load`, { method: "POST" });
    M.edit("Add cast member", () => { for (const it of r.media || []) M.registerMedia(it); M.addMember(r.member); });
    bus.emit("cast");
    toast(`${r.member.name} added to the cast`);
  } catch (e) { toast(`Couldn't load the member: ${e.message}`, "error", 6000); }
}

// ---------------------------------------------------------------- members from elsewhere
// A Showrunner production's cast into this project's: matched by production and Showrunner id, so importing or
// refreshing again updates them. A member changed here keeps your version (and is reported). Call inside M.edit.
// Returns {ids: {showrunnerId: memberId}, added: [names], updated: [names], kept: [names]}.
export function mergeShowrunnerCast(res) {
  const out = { ids: {}, added: [], updated: [], kept: [] };
  for (const c of res.cast || []) {
    const fields = { name: c.name, desc: c.desc || "",
      pictures: (c.pictures || []).map(m => ({ mediaId: m.id, t: 0, name: m.name })),
      voice: (c.voice || []).map(m => ({ mediaId: m.id, name: m.name })),
      refmods: c.refmods?.length ? c.refmods.map(r => ({ ...r })) : null };
    const same = M.castList().find(m => m.source?.kind === "showrunner" && m.source.production === res.id && m.source.id === c.id);
    if (!same) {
      const m = M.addMember({ ...fields, source: { kind: "showrunner", production: res.id, id: c.id, title: res.title, role: c.role || "" } });
      m.sr = JSON.stringify(fields);
      out.ids[c.id] = m.id; out.added.push(c.name);
      continue;
    }
    out.ids[c.id] = same.id;
    const now = JSON.stringify(fields);
    if (now === same.sr) continue;                    // nothing changed in Showrunner
    if (same.edited) { out.kept.push(M.memberName(same)); same.sr = now; continue; }
    Object.assign(same, fields);
    same.sr = now;
    out.updated.push(c.name);
  }
  return out;
}

export async function openImport(app) {
  const pbBox = el("div.cast-lib"), srBox = el("div.cast-lib"), rsBox = el("div.cast-lib");
  modal({ title: "Import cast", body: el("div", {},
      el("div.gp-sech", {}, "Refmods Studio: packs and mods with a cast"), el("div.dim.small", { style: { margin: "2px 0 6px" } }, "A pack (one subject) or a mod with a cast of its own (set on Studio's Cast tab): the description, and its mods with their saved settings as the member's RefMods."), rsBox,
      el("div", { style: { height: "14px" } }),
      el("div.gp-sech", {}, "Prompt Builder's saved subjects"), el("div.dim.small", { style: { margin: "2px 0 6px" } }, "Their description comes over (Prompt Builder keeps no pictures or voice with a subject: add those here)."), pbBox,
      el("div.gp-sech", { style: { marginTop: "14px" } }, "A Showrunner production's cast"), el("div.dim.small", { style: { margin: "2px 0 6px" } }, "Names, pictures, voice and RefMods, without opening the production as a timeline."), srBox),
    buttons: ["spacer", { label: "Close", primary: true }] });
  try {
    const rs = await api("api/cast/studio");
    if (!rs.available || !rs.mods.length) rsBox.append(el("div.empty-note", {}, rs.available ? "No pack or mod has a cast yet: give one on Refmods Studio's Cast tab." : "Needs Refmods Studio 1.9 or later."));
    for (const x of rs.mods || []) {
      const have = M.castList().some(m => m.source?.kind === "studio" && m.source.id === x.id);
      const btn = el("button.small", { disabled: have, onclick: async () => {
        try {
          const r = await api("api/cast/studio/load", { method: "POST", body: { id: x.id } });
          M.edit("Add cast member", () => M.addMember(r.member)); bus.emit("cast");
          btn.disabled = true; btn.textContent = "In project";
        } catch (e) { toast(`Couldn't add ${x.name}: ${e.message}`, "error"); }
      } }, have ? "In project" : "Add");
      rsBox.append(el("div.cast-row", {}, x.thumb ? el("img.cast-face", { src: `api/refmods/thumb?id=${encodeURIComponent(x.thumb)}`, alt: "", onerror: (e) => { e.target.replaceWith(el("span.cast-face")); } }) : el("span.cast-face"),
        el("div.cast-info", {}, el("b", {}, x.name), el("span.dim.small", {}, [x.kind !== "Character" ? x.kind : null, x.desc,
          x.pack ? `${x.mod} (${x.mods} mod${x.mods === 1 ? "" : "s"})` : `RefMod ${x.mod}`].filter(Boolean).join(" · "))), btn));
    }
  } catch (e) { rsBox.append(el("div.empty-note", {}, `Couldn't read Refmods Studio's mods: ${e.message}`)); }
  try {
    const pb = await api("api/cast/promptbuilder");
    if (!pb.available || !pb.subjects.length) pbBox.append(el("div.empty-note", {}, pb.available ? "No saved subjects in Prompt Builder." : "Prompt Builder (Refmods Studio) isn't installed, or has no saved subjects."));
    for (const x of pb.subjects || []) {
      const have = M.castList().some(m => m.source?.kind === "promptbuilder" && m.source.file === x.file);
      const btn = el("button.small", { disabled: have, onclick: async () => {
        try {
          const r = await api("api/cast/promptbuilder/load", { method: "POST", body: { file: x.file } });
          M.edit("Add cast member", () => M.addMember(r.member)); bus.emit("cast");
          btn.disabled = true; btn.textContent = "In project";
        } catch (e) { toast(`Couldn't add ${x.name}: ${e.message}`, "error"); }
      } }, have ? "In project" : "Add");
      pbBox.append(el("div.cast-row", {}, el("span.cast-face"), el("div.cast-info", {}, el("b", {}, x.name), el("span.dim.small", {}, [x.kind !== "Character" ? x.kind : null, x.desc].filter(Boolean).join(" · "))), btn));
    }
  } catch (e) { pbBox.append(el("div.empty-note", {}, `Couldn't read Prompt Builder's subjects: ${e.message}`)); }
  try {
    const sr = await api("api/showrunner/productions");
    const list = (sr.productions || []);
    if (!list.length) srBox.append(el("div.empty-note", {}, sr.available ? "No Showrunner productions." : "Showrunner isn't installed, or has no productions."));
    for (const p of list) {
      const btn = el("button.small", { onclick: async () => {
        try {
          const r = await api(`api/showrunner/cast/${encodeURIComponent(p.id)}`);
          let got = null;
          M.edit("Import cast", () => { for (const it of Object.values(r.media || {})) M.registerMedia(it); got = mergeShowrunnerCast(r); });
          bus.emit("cast");
          toast(r.cast.length ? `${got.added.length} added, ${got.updated.length} updated${got.kept.length ? `, ${got.kept.length} kept as you changed them` : ""}` : "That production has no cast yet");
        } catch (e) { toast(`Couldn't read the cast: ${e.message}`, "error"); }
      } }, "Add its cast");
      srBox.append(el("div.cast-row", {}, el("span.cast-face"), el("div.cast-info", {}, el("b", {}, p.title), el("span.dim.small", {}, `${p.shots} shot${p.shots === 1 ? "" : "s"}`)), btn));
    }
  } catch (e) { srBox.append(el("div.empty-note", {}, `Couldn't read Showrunner's productions: ${e.message}`)); }
}

// ---------------------------------------------------------------- the panel
export class CastPanel {
  constructor(app) {
    this.app = app;
    this.list = el("div.cast-list");
    this.node = el("div", {},
      el("div.panel-toolbar", {},
        el("button.small", { title: "Add a cast member", onclick: () => app.castPage ? (app.castPage.open(), app.castPage.newMember()) : openMemberEditor(app) }, "+ Member"),
        el("button.small", { title: "The Cast page: every member, edited in full", onclick: () => app.castPage?.open() }, "Cast page"),
        el("button.small", { title: "Members saved from other projects", onclick: () => openLibrary(app) }, "Library…"),
        el("button.small", { title: "From Prompt Builder's saved subjects, or a Showrunner production's cast", onclick: () => openImport(app) }, "Import…"),
        el("div.spacer")),
      el("div.panel-scroll", {}, this.list));
    for (const name of ["change", "project", "cast"]) bus.on(name, () => this.render());
  }

  render() {
    if (!P()) return;
    const cast = M.castList();
    const usage = new Map();
    for (const c of M.allTimelineClips()) for (const id of [...(c.block?.cast || []), ...(c.cast || [])]) usage.set(id, (usage.get(id) || 0) + 1);
    const sig = JSON.stringify([cast, [...usage]]);
    if (sig === this.sig) return;
    this.sig = sig;
    this.list.innerHTML = "";
    if (!cast.length) {
      this.list.append(el("div.empty-note", {}, "No cast yet. Add the characters of this project (a name, pictures, a voice) and pick them per shot in a block or the Generate page."));
      return;
    }
    for (const m of cast) {
      const pic = thumb((m.pictures || [])[0]);
      const bits = [`${(m.pictures || []).length} picture${(m.pictures || []).length === 1 ? "" : "s"}`, (m.voice || []).length ? "voice" : null,
        (m.refmods || []).length ? `${m.refmods.length} RefMod${m.refmods.length === 1 ? "" : "s"}` : null, usage.get(m.id) ? `in ${usage.get(m.id)} shot${usage.get(m.id) === 1 ? "" : "s"}` : null].filter(Boolean);
      const row = el("div.cast-row", { title: "Open on the Cast page", onclick: (e) => { if (e.target.closest("button")) return; if (this.app.castPage) this.app.castPage.open(m.id); else openMemberEditor(this.app, m); } },
        pic ? el("img.cast-face", { src: pic, alt: "" }) : el("span.cast-face", { style: { background: m.color || "#555" } }),
        el("div.cast-info", {}, el("div", {}, el("b", {}, M.memberName(m)), SOURCE[m.source?.kind] ? el("span.cast-src", {}, SOURCE[m.source.kind]) : null),
          el("span.dim.small", {}, bits.join(" · "))),
        el("button.icon", { title: `Delete ${M.memberName(m)} from the cast`, onclick: async () => {
          if (usage.get(m.id) && !await confirm_("Delete cast member", `${M.memberName(m)} is in ${usage.get(m.id)} shot${usage.get(m.id) === 1 ? "" : "s"}. Delete them from the cast? Those shots lose their pictures, voice and RefMods.`, "Delete")) return;
          M.edit("Delete cast member", () => M.removeMember(m.id)); bus.emit("cast");
        } }, "✕"));
      this.list.append(row);
    }
  }
}

// ---------------------------------------------------------------- the Cast page
// The project's cast on a page of its own: the members on the left; the one picked in the middle (name, description,
// pictures, voice), edited in place; its RefMods, its definition line and the shots it's in on the right.
export class CastPage {
  constructor(app) {
    this.app = app;
    this.current = null;
    this.list = el("div.cast-list");
    this.middle = el("div.cast-mid");
    this.right = el("div.cast-right");
    this.node = el("section#castPage", {},
      el("div.cast-left", {},
        el("div.cast-head", {}, el("h2", {}, "Cast"), el("span.dim.small.cast-count")),
        el("div.cast-add", {},
          el("button.small.primary", { title: "Add a cast member", onclick: () => this.newMember() }, "+ New member"),
          el("button.small", { title: "From Prompt Builder's saved subjects, or a Showrunner production's cast", onclick: () => openImport(app) }, "Import…"),
          el("button.small", { title: "Members saved from your other projects", onclick: () => openLibrary(app) }, "Library…")),
        el("div.cast-scroll", {}, this.list)),
      this.middle, this.right);
    // (a member added elsewhere, the first one included, is shown when nobody is)
    for (const name of ["cast", "change"]) bus.on(name, () => { if (this.visible()) this.render(); });
    bus.on("project", () => { if (this.visible()) this.render(true); });
    bus.on("page", (p) => { if (p === "cast") this.render(true); });
  }

  visible() { return document.body.dataset.page === "cast"; }

  open(id = null) {
    if (id) this.current = id;
    this.app.setPage("cast");
  }

  newMember() {
    let m = null;
    M.edit("Add cast member", () => { m = M.addMember({ name: `Member ${M.castList().length + 1}` }); });
    bus.emit("cast");
    this.current = m.id;
    this.render(true);
    setTimeout(() => { const n = this.middle.querySelector("input.cast-name"); if (n) { n.focus(); n.select(); } }, 30);
  }

  usage() {
    const shots = new Map();
    const timelines = [{ name: null, clips: P().clips }, ...(P().timelines || []).filter(t => t.data).map(t => ({ name: t.name, clips: t.data.clips || [] }))];
    for (const tl of timelines) for (const c of tl.clips) for (const id of [...(c.block?.cast || []), ...(c.cast || [])]) {
      if (!shots.has(id)) shots.set(id, []);
      shots.get(id).push({ clip: c, timeline: tl.name });
    }
    return shots;
  }

  render(full = false) {
    if (!P()) return;
    if (this.current && !M.getMember(this.current)) this.current = null;
    if (!this.current && M.castList().length) this.current = M.castList()[0].id;
    this.renderList();
    if (full || this.shown !== this.current) this.renderMember();
  }

  renderList() {
    const cast = M.castList(), used = this.usage();
    this.node.querySelector(".cast-count").textContent = cast.length ? `${cast.length} member${cast.length === 1 ? "" : "s"}` : "";
    this.list.innerHTML = "";
    if (!cast.length) {
      this.list.append(el("div.empty-note", {}, "No cast yet. Add the characters (and places) of this project: a name, a description, pictures, a voice and RefMods. Then pick who's in each shot in a block or on the Generate page."));
      return;
    }
    for (const m of cast) {
      const pic = thumb((m.pictures || [])[0]);
      const n = (used.get(m.id) || []).length;
      const bits = [`${(m.pictures || []).length} picture${(m.pictures || []).length === 1 ? "" : "s"}`, (m.voice || []).length ? "voice" : null,
        (m.refmods || []).length ? `${m.refmods.length} RefMod${m.refmods.length === 1 ? "" : "s"}` : null, n ? `in ${n} shot${n === 1 ? "" : "s"}` : null].filter(Boolean);
      this.list.append(el("button.cast-row.cast-pick-row" + (m.id === this.current ? ".on" : ""), { onclick: () => { this.current = m.id; this.render(); } },
        pic ? el("img.cast-face", { src: pic, alt: "" }) : el("span.cast-face", { style: { background: m.color || "#555" } }),
        el("div.cast-info", {}, el("div", {}, el("b", {}, M.memberName(m)), SOURCE[m.source?.kind] ? el("span.cast-src", {}, SOURCE[m.source.kind]) : null),
          el("span.dim.small", {}, bits.join(" · ")))));
    }
  }

  renderMember() {
    this.shown = this.current;
    this.middle.innerHTML = ""; this.right.innerHTML = "";
    const m = M.getMember(this.current);
    if (!m) { this.middle.append(el("div.cast-empty", {}, el("div", { style: { fontSize: "15px", marginBottom: "6px" } }, "No member picked"), el("div.dim", {}, "Add a member, import one from Prompt Builder or Showrunner, or bring one in from your library."))); return; }
    const id = m.id;
    const save = (patch, label = "Edit cast member") => {
      M.edit(label, () => M.updateMember(id, patch), { coalesceKey: `cast-${id}-${Object.keys(patch).join()}` });
      bus.emit("cast");
      showDef();
    };
    const name = el("input.cast-name", { type: "text", value: m.name || "", placeholder: "Name" });
    const desc = el("textarea.cast-desc", { rows: 3, placeholder: "How the prompt describes them: a woman in her thirties, cropped silver hair, long oilskin coat" });
    desc.value = m.desc || "";
    let typing = null;
    const heading = el("h2", {}, M.memberName(m));
    const typed = () => { heading.textContent = name.value.trim() || "Unnamed"; clearTimeout(typing); typing = setTimeout(() => save({ name: name.value.trim() || "Unnamed", desc: desc.value.trim() }), 300); };
    name.addEventListener("input", typed); desc.addEventListener("input", typed);
    const pics = new RefsField(this.app);
    pics.items = (m.pictures || []).map(r => ({ ...r })); pics.edited = true;
    pics.onChange = () => save({ pictures: pics.items.filter(r => r.mediaId).map(r => ({ mediaId: r.mediaId, t: r.t || 0, name: r.name })) });
    pics.render();
    const voice = new AudioRefsField(this.app);
    voice.items = (m.voice || []).map(r => ({ ...r })); voice.edited = true; voice.soundtrackOk = false;
    voice.onChange = () => save({ voice: voice.items.filter(r => r.mediaId).map(r => ({ mediaId: r.mediaId, name: r.name })) });
    voice.render();
    const mods = new RefModsField(this.app);
    if (m.refmods?.length) mods.setRows(m.refmods, m.refmodOptions);
    mods.edited = true;
    mods.onChange = () => save({ refmods: mods.value?.length ? mods.value : null, refmodOptions: mods.options || null });
    for (const x of [pics.reset, pics.note, voice.reset, voice.note, voice.modeSel, mods.reset, mods.note]) if (x) x.style.display = "none";
    const src = m.source && SOURCE[m.source.kind] ? `From ${SOURCE[m.source.kind]}${m.source.title && m.source.title !== m.name ? ` · ${m.source.title}` : ""}${m.edited ? " · changed here (a refresh won't overwrite it)" : ""}` : "";
    this.middle.append(
      el("div.cast-mid-head", {}, heading, el("span.dim.small", {}, src), el("div.spacer"),
        el("button.small", { title: "Keep this member in your cast library, for other projects", onclick: () => saveToLibrary(M.getMember(id)) }, "Save to library"),
        el("button.small", { title: "Delete this member from the project's cast", onclick: async () => {
          const n = (this.usage().get(id) || []).length;
          if (!await confirm_("Delete cast member", `Delete ${M.memberName(M.getMember(id))} from the cast?${n ? ` They're in ${n} shot${n === 1 ? "" : "s"}, which lose their pictures, voice and RefMods.` : ""}`, "Delete")) return;
          M.edit("Delete cast member", () => M.removeMember(id)); bus.emit("cast"); this.current = null; this.render(true);
        } }, "Delete")),
      el("div.cast-form", {},
        el("label.cast-field", {}, el("span.lbl", {}, "NAME"), name),
        el("label.cast-field", {}, el("span.lbl", {}, "DESCRIPTION"), desc),
        el("div.cast-field", {}, el("span.lbl", {}, "PICTURES"), el("div.dim.small", {}, "Reference pictures, the first one leading: a picture from the media bin, the frame at the playhead, or a file (drop it here)."), pics.node),
        el("div.cast-field", {}, el("span.lbl", {}, "VOICE"), el("div.dim.small", {}, "A voice sample for models that take audio references (H3 Ref2VA)."), voice.node)));
    // right: RefMods, the definition, the shots
    const def = el("div.cast-def");
    const showDef = () => { def.textContent = definitionLines([id])[0] || ""; };
    showDef();
    const used = this.usage().get(id) || [];
    const shotList = el("div.cast-shots");
    if (!used.length) shotList.append(el("div.dim.small", {}, "Not in any shot yet: pick them in a block or on the Generate page."));
    for (const u of used) {
      const here = !u.timeline;
      shotList.append(el("button.cast-shot", { disabled: !here, title: here ? "Show it on the timeline" : `On the timeline “${u.timeline}”`, onclick: () => {
        this.app.setPage("edit"); M.select([u.clip.id]); this.app.playback?.seek?.(u.clip.start + 0.01);
      } }, el("i", { style: { background: u.clip.block ? "#c084fc" : "var(--video)" } }), el("span", {}, (u.clip.name || "Clip").replace(/^To generate · /, "")),
        el("span.dim.small", {}, u.clip.block ? "block" : here ? "clip" : u.timeline)));
    }
    const modsBox = el("div.cast-box", {}, el("div.cast-box-head", {}, el("span.lbl", {}, "REFMODS")), mods.node,
      el("div.dim.small", {}, "Added to every shot this member is in, with the options set on each mod."));
    mods.ready.then(() => { if (!mods.available && !mods.items.length) modsBox.hidden = true; });
    this.right.append(modsBox,
      el("div.cast-box", {}, el("div.cast-box-head", {}, el("span.lbl", {}, "DEFINITION")), def,
        el("div.dim.small", {}, "Written into a prompt by Add definitions; the numbers follow the order members are picked for a shot.")),
      el("div.cast-box", {}, el("div.cast-box-head", {}, el("span.lbl", {}, "IN SHOTS")), shotList));
  }
}
