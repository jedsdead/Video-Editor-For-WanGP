// Panels and layouts. Every panel lives in one place: the left or right side (each can be split into an upper and a
// lower half), beside the timeline, on a page's stage (Colour and Audio pages), in a floating window, or hidden.
// Every area has the same header: its tabs (or, on the left, the panel the rail picked) and a ⋯ menu to float it,
// split it, move it or hide it. Drag a tab, a rail icon, a floating window's title bar or a stage panel's grip to
// move a panel: the place it will go is highlighted, and anywhere else it floats.
// Sizes are kept as shares of the window, so a layout fits a laptop and a 4K monitor alike. The layout is remembered
// per browser and per page, and can be saved under a name (Layout menu), exported and imported.
import { el, clamp, viewW, viewH, uiZoom } from "./util.js";

const KEY = "ve_layout_v2";
const OLD_KEY = "ve_layout_v1";
const SAVED_KEY = "ve_layouts_saved";
const SIDES = ["left", "right", "bottom"];
const GROUPS = ["left", "left2", "right", "right2", "bottom"];
const sideOf = (g) => g.replace(/2$/, "");
export const PAGE_NAMES = { edit: "Edit", colour: "Colour", audio: "Audio" };
export const PLACE_NAMES = { left: "Left", left2: "Left, lower half", right: "Right", right2: "Right, lower half", bottom: "Beside the timeline",
                             stage: "Stage (under the viewer)", float: "Floating window", hidden: "Hidden" };

// sizes: the sides' widths as shares of the window's width, the timeline area's height as a share of its height, and
// each split side's upper half as a share of the side
const REF_W = 1920, REF_H = 1080;
const DEFAULT_SIZES = { left: 300 / REF_W, right: 360 / REF_W, bottom: 430 / REF_W, lower: 340 / REF_H, leftSplit: 0.55, rightSplit: 0.55 };
const MIN = { left: 230, right: 345, bottom: 220, lower: 140, viewer: 300 };   // page pixels: what their panels need

// Each page's starting layout, over the Edit page's: placement, active tabs and sizes.
const PAGE_PRESETS = {
  colour: { placement: { colour: "stage", shots: "stage", scopes: "right", inspector: "hidden", mixer: "hidden", spectrum: "hidden" },
            active: { right: "scopes", left: "media" }, sizes: { lower: 470 / REF_H, right: 420 / REF_W }, stageOrder: ["shots", "colour"] },
  audio: { placement: { mixer: "bottom", spectrum: "right", inspector: "right", effects: "left", colour: "hidden", scopes: "hidden", shots: "hidden" },
           active: { right: "inspector", left: "effects", bottom: "mixer" }, sizes: { lower: 460 / REF_H, bottom: 640 / REF_W, right: 380 / REF_W } },
};

const clone = (o) => JSON.parse(JSON.stringify(o));
const readJSON = (key) => { try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (_) { return null; } };
const writeJSON = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) { /* storage blocked */ } };

const ICONS = {
  media: "M4 6h16v12H4zM10 9l5 3-5 3z", effects: "M12 3l2.5 5.5L20 11l-5.5 2.5L12 19l-2.5-5.5L4 11l5.5-2.5z",
  transitions: "M4 6h7v12H4zM13 6h7v12h-7z", markers: "M6 3v18M6 4h11l-3 4 3 4H6", captions: "M4 6h16v12H4zM7 13h4M13 13h4",
  inspector: "M5 7h14M5 12h14M5 17h9", colour: "M12 3a9 9 0 100 18c1.5 0 2-1 2-2s-1-1.5-1-2.5S14 15 15 15h2a4 4 0 004-4c0-4.4-4-8-9-8zM7.5 11h.01M10 7.5h.01M15 7.5h.01",
  scopes: "M4 19h16M6 16l3-6 3 3 4-8 2 4", mixer: "M7 4v16M12 4v16M17 4v16M5 14h4M10 8h4M15 12h4", shots: "M3 7h5v10H3zM10 7h5v10h-5zM17 7h4v10h-4z",
  spectrum: "M4 18v-3M8 18V9M12 18V5M16 18v-7M20 18v-4", cast: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c.6-3.5 3.3-5.5 6.5-5.5s5.9 2 6.5 5.5M16 4.3a3.5 3.5 0 010 6.4M18.5 14.8c1.7.8 2.7 2.7 3 5.2",
};
export const panelIcon = (id) => ICONS[id] || "M5 5h14v14H5z";
const svg = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.innerHTML = `<path d="${d}"/>`; return s; };

export class Docks {
  constructor(panels) {
    this.panels = panels;              // [{id, title, node, dock, onShow, onHide}]
    this.byId = Object.fromEntries(panels.map(p => [p.id, p]));
    const firstIn = (g) => panels.find(p => p.dock === g)?.id;
    this.defaults = {
      placement: Object.fromEntries(panels.map(p => [p.id, p.dock])),
      active: Object.fromEntries(GROUPS.map(g => [g, firstIn(g)])),
      sizes: { ...DEFAULT_SIZES }, floats: {}, stageOrder: [], collapsed: {}, name: "",
    };
    this.page = "edit";
    this.key = KEY;
    this.layout = this.load();
    this.floatLayer = document.getElementById("floatLayer");
    this.floatEls = {};
    this.z = 10;
    this.rail = document.getElementById("rail");
    this.dockEls = Object.fromEntries(SIDES.map(d => [d, document.getElementById(`dock-${d}`)]));
    this.splitters = Object.fromEntries([...document.querySelectorAll(".splitter[data-split]")].map(s => [s.dataset.split, s]));
    for (const s of Object.values(this.splitters)) s.addEventListener("pointerdown", (e) => this.startResize(e, s.dataset.split, s));
    window.addEventListener("resize", () => { if (!this.resizing) this.applySizes(); this.placeFloats(); });
    this.render();
  }

  // ---------------------------------------------------------------- layouts
  pageDefaults(page = this.page) {
    const d = clone(this.defaults);
    const pr = PAGE_PRESETS[page];
    if (!pr) return d;
    return { ...d, placement: { ...d.placement, ...pr.placement }, active: { ...d.active, ...pr.active }, sizes: { ...d.sizes, ...pr.sizes },
             stageOrder: [...(pr.stageOrder || [])] };
  }
  // a saved layout, of this version or the one before (pixel sizes), over the page's defaults
  normalize(saved, page = this.page) {
    const defaults = this.pageDefaults(page);
    if (!saved) return defaults;
    const W = Math.max(400, viewW()), H = Math.max(300, viewH());
    const sizes = { ...defaults.sizes, ...(saved.sizes || {}) };
    for (const k of ["left", "right", "bottom"]) if (sizes[k] > 1) sizes[k] /= W;
    if (sizes.lower > 1) sizes.lower /= H;
    const floats = {};
    for (const [id, r] of Object.entries(saved.floats || {})) {
      if (!r) continue;
      const px = r.x > 1.5 || r.y > 1.5 || r.w > 1.5 || r.h > 1.5;
      floats[id] = px ? { x: (r.x || 0) / W, y: (r.y || 0) / H, w: (r.w || 380) / W, h: (r.h || 460) / H } : { ...r };
    }
    const out = { ...defaults, ...saved, placement: { ...defaults.placement, ...saved.placement }, active: { ...defaults.active, ...saved.active },
                  sizes, floats, stageOrder: [...(saved.stageOrder || defaults.stageOrder || [])], collapsed: { ...(saved.collapsed || {}) } };
    // a panel only a page's stage can hold goes back to its own place on the Edit page; places that no longer exist too
    for (const [id, place] of Object.entries(out.placement)) {
      if (!this.byId[id]) { delete out.placement[id]; continue; }
      if ((place === "stage" && page === "edit") || ![...GROUPS, "stage", "float", "hidden"].includes(place)) out.placement[id] = defaults.placement[id];
    }
    return out;
  }
  keyFor(page) { return page === "edit" ? KEY : `${KEY}_${page}`; }
  load(page = this.page) {
    const saved = readJSON(this.keyFor(page)) || readJSON(page === "edit" ? OLD_KEY : `${OLD_KEY}_${page}`);
    return this.normalize(saved, page);
  }
  setPage(page) {
    if (page === this.page) return;
    this.save();
    this.page = page;
    this.key = this.keyFor(page);
    this.layout = this.load();
    this.render();
  }
  hasStage() { return this.page !== "edit"; }
  save() { writeJSON(this.key, this.layout); this.onSaved && this.onSaved(); }
  saveSoon() { clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.save(), 300); }
  changed() { this.layout.name = this.layout.name ? this.layout.name.replace(/ \(changed\)$/, "") + " (changed)" : ""; }
  reset() { this.layout = this.pageDefaults(); this.save(); this.render(); }

  // Saved layouts: [{name, page, layout}], named by the user, one list for every page.
  savedLayouts() { return (readJSON(SAVED_KEY) || []).filter(s => s && s.name && s.layout && PAGE_NAMES[s.page]); }
  saveLayoutAs(name) {
    const list = this.savedLayouts().filter(s => s.name !== name);
    this.layout.name = name;
    list.push({ name, page: this.page, layout: clone(this.layout), savedAt: Date.now() });
    writeJSON(SAVED_KEY, list);
    this.save();
  }
  // the page's own layout switches to it (the caller switches the page first when it's another page's)
  applyLayout(name) {
    const entry = this.savedLayouts().find(s => s.name === name);
    if (!entry) return false;
    this.layout = this.normalize(clone(entry.layout), this.page);
    this.layout.name = name;
    this.save();
    this.render();
    return true;
  }
  deleteLayout(name) { writeJSON(SAVED_KEY, this.savedLayouts().filter(s => s.name !== name)); if (this.layout.name?.startsWith(name)) { this.layout.name = ""; this.save(); } }
  renameLayout(from, to) {
    const list = this.savedLayouts();
    const entry = list.find(s => s.name === from);
    if (!entry || !to || list.some(s => s.name === to)) return false;
    entry.name = to;
    writeJSON(SAVED_KEY, list);
    if (this.layout.name?.replace(/ \(changed\)$/, "") === from) { this.layout.name = to; this.save(); }
    return true;
  }
  exportLayouts() {
    const current = Object.fromEntries(Object.keys(PAGE_NAMES).map(p => [p, p === this.page ? this.layout : readJSON(this.keyFor(p))]).filter(([, v]) => v));
    return { app: "video-editor-layouts", version: 2, saved: this.savedLayouts(), current };
  }
  importLayouts(data) {
    if (!data || data.app !== "video-editor-layouts") throw new Error("That isn't a Video Editor layouts file");
    const list = this.savedLayouts();
    let n = 0;
    for (const s of data.saved || []) {
      if (!s?.name || !s.layout || !PAGE_NAMES[s.page]) continue;
      const i = list.findIndex(x => x.name === s.name);
      if (i >= 0) list[i] = s; else list.push(s);
      n++;
    }
    writeJSON(SAVED_KEY, list);
    return n;
  }
  layoutLabel() { return `${PAGE_NAMES[this.page] || ""}${this.layout.name ? ` · ${this.layout.name}` : ""}`; }

  // ---------------------------------------------------------------- what is where
  groupPanels(g) { return this.panels.filter(p => this.layout.placement[p.id] === g); }
  collapsed(side) { return !!this.layout.collapsed?.[side]; }
  visible(id) {
    const place = this.layout.placement[id];
    if (place === "float" || place === "stage") return true;
    if (!place || place === "hidden" || this.collapsed(sideOf(place))) return false;
    return this.layout.active[place] === id;
  }

  // ---------------------------------------------------------------- drawing
  render() {
    for (const side of SIDES) this.renderSide(side);
    this.renderRail();
    this.applySizes();
    this.renderStage();
    this.renderFloats();
    for (const p of this.panels) {
      const vis = this.visible(p.id);
      // (a panel's own refresh failing, e.g. before a project is open, mustn't stop the editor from starting)
      try {
        if (vis && !p._visible) p.onShow && p.onShow();
        if (!vis && p._visible) p.onHide && p.onHide();
      } catch (error) { console.warn(`Video Editor: the ${p.title} panel couldn't refresh`, error); }
      p._visible = vis;
    }
    this.onRender && this.onRender();
    window.dispatchEvent(new Event("resize"));
  }

  renderSide(side) {
    const node = this.dockEls[side];
    const groups = side === "bottom" ? ["bottom"] : [side, `${side}2`];
    const used = groups.filter(g => this.groupPanels(g).length);
    node.innerHTML = "";
    const empty = !used.length || this.collapsed(side);
    node.classList.toggle("empty", empty);
    node.classList.toggle("split", used.length > 1);
    this.splitters[side]?.classList.toggle("hidden", empty);
    if (!used.length) return;
    used.forEach((g, i) => {
      const panels = this.groupPanels(g);
      if (!panels.find(p => p.id === this.layout.active[g])) this.layout.active[g] = panels[0].id;
      if (i > 0) {
        const split = el("div.splitter.hs", { dataset: { split: `${side}Split` } });
        split.addEventListener("pointerdown", (e) => this.startResize(e, `${side}Split`, split));
        node.append(split);
      }
      const body = el("div.dock-body");
      const group = el("div.dock-group", { dataset: { group: g } }, this.areaHead(g, panels), body);
      if (used.length > 1) group.style.flex = i === 0 ? `${this.layout.sizes[`${side}Split`] ?? 0.55} 1 0` : `${1 - (this.layout.sizes[`${side}Split`] ?? 0.55)} 1 0`;
      for (const p of panels) {
        p.node.classList.add("panel");
        p.node.classList.remove("on-stage");
        p.node.classList.toggle("active", this.layout.active[g] === p.id);
        body.append(p.node);
      }
      node.append(group);
    });
  }

  // An area's header: its tabs (the left side's upper half shows the panel its rail picked) and the ⋯ menu.
  areaHead(g, panels) {
    const head = el("div.area-head");
    const active = this.layout.active[g];
    if (g === "left" && this.rail) {
      const p = this.byId[active];
      const title = el("div.area-title", { title: "Drag to move this panel · right-click for more" }, p.title);
      title.addEventListener("pointerdown", (e) => this.startDrag(e, p.id, title));
      title.addEventListener("contextmenu", (e) => { e.preventDefault(); this.openPanelMenu(e.clientX, e.clientY, p.id); });
      head.append(title);
    } else {
      const tabs = el("div.area-tabs");
      for (const p of panels) {
        const tab = el(`button.dock-tab${active === p.id ? ".active" : ""}`, { onclick: () => { if (!this.justDragged) this.activate(p.id); }, title: "Drag to move this panel · right-click for more",
          oncontextmenu: (e) => { e.preventDefault(); this.openPanelMenu(e.clientX, e.clientY, p.id); } }, p.title);
        tab.addEventListener("pointerdown", (e) => this.startDrag(e, p.id, tab));
        tabs.append(tab);
      }
      head.append(tabs);
    }
    head.append(el("div.spacer"), el("button.icon.area-menu", { title: "Float, split, move or hide this panel", "aria-label": "Panel menu",
      onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); this.openPanelMenu(r.left, r.bottom + 2, this.layout.active[g]); } }, "⋯"));
    return head;
  }

  // The rail: one icon per panel on the left side's upper half. Click to show it, click the one showing to fold the
  // side away; drag an icon to move the panel. ⋯ at the bottom lists every panel.
  renderRail() {
    if (!this.rail) return;
    this.rail.innerHTML = "";
    const collapsed = this.collapsed("left");
    for (const p of this.groupPanels("left")) {
      const on = !collapsed && this.layout.active.left === p.id;
      const b = el(`button.rail-btn${on ? ".active" : ""}`, { title: `${p.title}${on ? " (click to fold the side away)" : ""}`, "aria-label": p.title,
        onclick: () => {
          if (this.justDragged) return;
          if (on) this.layout.collapsed = { ...this.layout.collapsed, left: true };
          else { this.layout.collapsed = { ...this.layout.collapsed, left: false }; this.layout.active.left = p.id; }
          this.save(); this.render();
        },
        oncontextmenu: (e) => { e.preventDefault(); this.openPanelMenu(e.clientX, e.clientY, p.id); } },
        svg(panelIcon(p.id)), el("span", {}, p.short || p.title));
      b.addEventListener("pointerdown", (e) => this.startDrag(e, p.id, b));
      this.rail.append(b);
    }
    this.rail.append(el("div.spacer"), el("button.rail-btn.more", { title: "Every panel: show one, or choose where it goes", "aria-label": "All panels",
      onclick: (e) => { const r = e.currentTarget.getBoundingClientRect(); this.onPanelsMenu && this.onPanelsMenu(r.right + 4, r.top); } }, svg("M5 12h.01M12 12h.01M19 12h.01"), el("span", {}, "Panels")));
  }

  renderStage() {
    const stage = document.getElementById("stage");
    if (!stage) return;
    const onStage = this.stagePanels();
    stage.innerHTML = "";
    for (const p of onStage) {
      p.node.classList.add("panel", "active", "on-stage");
      const grip = el("div.area-head.stage-head", { title: "Drag to move this panel · right-click for more",
        oncontextmenu: (e) => { e.preventDefault(); this.openPanelMenu(e.clientX, e.clientY, p.id); } },
        el("span.grip", {}, "⠿"), el("span.area-title", {}, p.title), el("div.spacer"),
        el("button.icon.area-menu", { title: "Float, move or hide this panel", "aria-label": "Panel menu",
          onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); this.openPanelMenu(r.left, r.bottom + 2, p.id); } }, "⋯"));
      grip.addEventListener("pointerdown", (e) => { if (!e.target.closest("button")) this.startDrag(e, p.id, grip); });
      stage.append(el(`div.stage-item${p.id === "shots" ? ".fixed" : ""}`, { dataset: { panel: p.id } }, grip, p.node));
    }
    stage.hidden = !onStage.length;
  }
  stagePanels() {
    const on = this.panels.filter(p => this.layout.placement[p.id] === "stage");
    const order = this.layout.stageOrder || [];
    const rank = (p) => { const i = order.indexOf(p.id); return i < 0 ? order.length + this.panels.indexOf(p) : i; };
    return on.sort((a, b) => rank(a) - rank(b));
  }

  // the sides' widths and the timeline area's height, in page pixels, from their shares of the window
  px(which) {
    const s = this.layout.sizes, W = viewW(), H = viewH();
    if (which === "lower") return clamp(Math.round((s.lower ?? DEFAULT_SIZES.lower) * H), MIN.lower, Math.max(MIN.lower, H - 220));
    const v = Math.round((s[which] ?? DEFAULT_SIZES[which]) * W);
    return clamp(v, MIN[which], Math.max(MIN[which], W * (which === "bottom" ? 0.6 : 0.5)));
  }
  applySizes() {
    for (const side of SIDES) this.dockEls[side].style.width = `${this.px(side)}px`;
    const lower = document.getElementById("lower");
    if (lower) lower.style.height = `${this.px("lower")}px`;
  }

  // ---------------------------------------------------------------- floating windows
  // Drag the title bar to move, the corner to resize; positions and sizes are shares of the window.
  floatRect(id, i = 0) {
    const r = this.layout.floats[id] ||= { x: (120 + i * 30) / REF_W, y: (90 + i * 30) / REF_H, w: 380 / REF_W, h: 460 / REF_H };
    const W = viewW(), H = viewH();
    const w = clamp(r.w * W, 200, W), h = clamp(r.h * H, 120, H);
    return { x: clamp(r.x * W, 0, Math.max(0, W - 80)), y: clamp(r.y * H, 0, Math.max(0, H - 40)), w, h };
  }
  placeFloats() {
    for (const [id, win] of Object.entries(this.floatEls)) {
      const r = this.floatRect(id);
      Object.assign(win.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    }
  }
  renderFloats() {
    const floating = this.panels.filter(p => this.layout.placement[p.id] === "float");
    for (const id of Object.keys(this.floatEls)) if (!floating.find(p => p.id === id)) { this.floatEls[id].remove(); delete this.floatEls[id]; }
    floating.forEach((p, i) => {
      this.floatRect(p.id, i);
      let win = this.floatEls[p.id];
      if (!win) {
        const head = el("div.area-head.float-head", {}, el("span.area-title", {}, p.title), el("div.spacer"),
          el("button.icon.area-menu", { title: "Dock, split, move or hide this panel", "aria-label": "Panel menu",
            onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); this.openPanelMenu(r.left, r.bottom + 2, p.id); } }, "⋯"),
          el("button.icon", { title: "Hide", "aria-label": "Hide", onclick: (e) => { e.stopPropagation(); this.place(p.id, "hidden"); } }, "✕"));
        const body = el("div.float-body");
        win = el("div.float-win", {}, head, body);
        win.addEventListener("pointerdown", () => { win.style.zIndex = ++this.z; });
        head.addEventListener("pointerdown", (e) => {
          if (e.target.closest("button")) return;
          e.preventDefault();
          head.setPointerCapture(e.pointerId);
          const z = uiZoom(), sx = e.clientX, sy = e.clientY, start = this.floatRect(p.id);
          // a floating window snaps into a side or the stage when let go over one (highlighted while over it)
          const zones = this.dropZones(p.id);
          let target = null;
          const move = (ev) => {
            const W = viewW(), H = viewH();
            const x = clamp(start.x + (ev.clientX - sx) / z, 0, W - 80), y = clamp(start.y + (ev.clientY - sy) / z, 0, H - 40);
            Object.assign(this.layout.floats[p.id], { x: x / W, y: y / H });
            win.style.left = `${x}px`; win.style.top = `${y}px`;
            target = this.zoneAt(zones, ev.clientX, ev.clientY);
            this.showHint(target);
          };
          const up = () => {
            head.removeEventListener("pointermove", move); head.removeEventListener("pointerup", up);
            this.showHint(null);
            if (target) { this.drop(p.id, target); this.onLayoutChange && this.onLayoutChange(); } else this.save();
          };
          head.addEventListener("pointermove", move);
          head.addEventListener("pointerup", up);
        });
        new ResizeObserver(() => {
          if (!win.isConnected || this.layout.placement[p.id] !== "float") return;
          const W = viewW(), H = viewH(), r = this.layout.floats[p.id];
          const w = win.offsetWidth / W, h = win.offsetHeight / H;
          if (win.offsetWidth && (Math.abs(w - r.w) * W > 1 || Math.abs(h - r.h) * H > 1)) { r.w = w; r.h = h; this.saveSoon(); window.dispatchEvent(new Event("resize")); }
        }).observe(win);
        this.floatLayer.append(win);
        this.floatEls[p.id] = win;
        win.style.zIndex = ++this.z;
      }
      const body = win.querySelector(".float-body");
      p.node.classList.add("panel", "active");
      p.node.classList.remove("on-stage");
      if (p.node.parentElement !== body) body.append(p.node);
    });
    this.placeFloats();
  }

  // ---------------------------------------------------------------- moving panels
  activate(id) {
    const place = this.layout.placement[id];
    if (place === "float") { const w = this.floatEls[id]; if (w) w.style.zIndex = ++this.z; return; }
    if (!place || place === "hidden") { this.place(id, this.byId[id].dock); return; }
    if (place === "stage") return;
    this.layout.active[place] = id;
    if (this.collapsed(sideOf(place))) this.layout.collapsed = { ...this.layout.collapsed, [sideOf(place)]: false };
    this.save();
    this.render();
  }
  show(id) { this.activate(id); }
  place(id, place) {
    if (place === "stage" && !this.hasStage()) place = this.byId[id].dock;
    if (place === "stage" && this.layout.placement[id] !== "stage") {
      this.layout.stageOrder = (this.layout.stageOrder || []).filter(x => x !== id);
      // the shot strip goes back on top, under the viewer; anything else below what's there
      if (id === "shots") this.layout.stageOrder.unshift(id); else this.layout.stageOrder.push(id);
    }
    this.layout.placement[id] = place;
    if (GROUPS.includes(place)) {
      this.layout.active[place] = id;
      if (this.collapsed(sideOf(place))) this.layout.collapsed = { ...this.layout.collapsed, [sideOf(place)]: false };
    }
    this.changed();
    this.save();
    this.render();
  }

  // where a panel can be sent from its menu on this page
  places() {
    return [["left", "Left"], ["left2", "Left, lower half"], ["right", "Right"], ["right2", "Right, lower half"],
            ...(this.page === "colour" ? [] : [["bottom", "Beside the timeline"]]),
            ...(this.hasStage() ? [["stage", "Stage"]] : []), ["float", "Float"], ["hidden", "Hide"]];
  }
  // the ⋯ menu of a panel: float it, split its side, move it, hide it
  panelMenuItems(id) {
    const p = this.byId[id];
    const cur = this.layout.placement[id];
    const items = [{ head: p.title }];
    if (cur !== "float") items.push({ label: "Float", action: () => this.place(id, "float") });
    if (cur === "left" || cur === "right") items.push({ label: "Split: move to the lower half", action: () => this.place(id, `${cur}2`) });
    if (cur === "left2" || cur === "right2") items.push({ label: "Move to the upper half", action: () => this.place(id, sideOf(cur)) });
    items.push({ label: "Move to", submenu: this.places().filter(([d]) => d !== cur && d !== "hidden" && d !== "float")
      .map(([d, label]) => ({ label, action: () => { this.place(id, d); this.onLayoutChange && this.onLayoutChange(); } })) });
    items.push({ label: "Hide", action: () => this.place(id, "hidden") });
    items.push("-", { label: "Reset this page's layout", action: () => this.reset() });
    return items;
  }
  openPanelMenu(x, y, id) { this.onPanelMenu && this.onPanelMenu(x, y, this.panelMenuItems(id)); }

  // Where a panel can go, as screen rectangles: each side's halves (or, while a side is empty, a strip where it would
  // open), beside the timeline, the stage (Colour and Audio pages) with the slot between its panels, and floating anywhere else.
  dropZones(id) {
    const rect = (n) => n && n.offsetParent !== null ? n.getBoundingClientRect() : null;
    const upper = document.getElementById("upper").getBoundingClientRect();
    const lower = document.getElementById("lower");
    const lr = rect(lower);
    const z = uiZoom();
    const zones = [];
    const strip = (x, y, w, h) => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h });
    const add = (place, r, extra = {}) => { if (r && r.width > 4 && r.height > 4) zones.push({ place, r, ...extra }); };
    const others = (g) => this.panels.some(p => p.id !== id && this.layout.placement[p.id] === g);
    for (const side of ["left", "right"]) {
      const node = this.dockEls[side];
      const shown = getComputedStyle(node).display !== "none";
      const groupEl = (g) => node.querySelector(`.dock-group[data-group="${g}"]`);
      const sideW = Math.min(this.px(side) * z, upper.width * 0.3);
      const x = side === "left" ? upper.left : upper.right - sideW;
      if (shown && others(side) && others(`${side}2`)) { add(side, rect(groupEl(side))); add(`${side}2`, rect(groupEl(`${side}2`))); continue; }
      if (shown && (others(side) || others(`${side}2`))) {
        // one half in use: its upper part, and a strip along its foot for the lower half
        const r = node.getBoundingClientRect();
        const foot = Math.max(60, r.height * 0.3);
        const g = others(side) ? side : `${side}2`;
        add(g, strip(r.left, r.top, r.width, r.height - foot));
        add(g === side ? `${side}2` : side, g === side ? strip(r.left, r.bottom - foot, r.width, foot) : strip(r.left, r.top, r.width, foot), { ghost: true });
        continue;
      }
      add(side, strip(x, upper.top, sideW, upper.height), { ghost: true });
    }
    {
      const n = this.dockEls.bottom;
      if (getComputedStyle(n).display !== "none" && others("bottom")) add("bottom", rect(n));
      else if (lr && this.page !== "colour") { const w = Math.min(this.px("bottom") * z, lr.width * 0.4); add("bottom", strip(lr.right - w, lr.top, w, lr.height), { ghost: true }); }
    }
    if (this.hasStage() && lr) {
      const stage = document.getElementById("stage");
      const items = [...stage.querySelectorAll(":scope > .stage-item")].filter(n => n.dataset.panel !== id);
      if (!stage.hidden && items.length) add("stage", rect(stage), { slots: items.map(n => ({ id: n.dataset.panel, r: n.getBoundingClientRect() })) });
      else {
        const tl = document.getElementById("timelineArea");
        const over = tl && tl.offsetParent !== null ? tl.getBoundingClientRect() : lr;
        // where the stage would open: the whole lower area on the Colour page, beside the timeline on the Audio page
        add("stage", this.page === "colour" ? strip(lr.left, lr.top, lr.width, lr.height) : strip(over.left, over.top, over.width * 0.5, over.height), { ghost: true, slots: [] });
      }
    }
    return zones;
  }
  zoneAt(zones, x, y) {
    const inside = (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    // real areas before the strips where an empty one would open
    const hit = zones.filter(z => inside(z.r)).sort((a, b) => (a.ghost ? 1 : 0) - (b.ghost ? 1 : 0))[0];
    if (!hit) return null;
    if (hit.place !== "stage") return { place: hit.place, r: hit.r };
    // the stage: before the first panel whose middle is below the pointer
    const slots = hit.slots || [];
    let index = slots.length;
    for (let i = 0; i < slots.length; i++) if (y < slots[i].r.top + slots[i].r.height / 2) { index = i; break; }
    const before = slots[index]?.id ?? null;
    let line = null;
    if (slots.length) {
      const yy = index < slots.length ? slots[index].r.top : slots[slots.length - 1].r.bottom;
      line = { left: hit.r.left, right: hit.r.right, y: yy };
    }
    return { place: "stage", r: hit.r, before, line };
  }
  // t.r and t.line are screen rectangles: placed in page pixels
  showHint(t) {
    if (!this.hint) {
      this.hint = el("div.dock-drop-hint", { hidden: true }, el("span"));
      this.hintLine = el("div.dock-drop-line", { hidden: true });
      document.body.append(this.hint, this.hintLine);
    }
    this.hint.hidden = !t;
    this.hintLine.hidden = !(t && t.line);
    if (!t) return;
    const z = uiZoom();
    const w = t.r.width ?? t.r.right - t.r.left, h = t.r.height ?? t.r.bottom - t.r.top;
    Object.assign(this.hint.style, { left: `${t.r.left / z}px`, top: `${t.r.top / z}px`, width: `${w / z}px`, height: `${h / z}px` });
    this.hint.firstChild.textContent = PLACE_NAMES[t.place];
    if (t.line) Object.assign(this.hintLine.style, { left: `${t.line.left / z}px`, top: `${t.line.y / z - 2}px`, width: `${(t.line.right - t.line.left) / z}px` });
  }
  drop(id, t, at = null) {
    if (t.place === "stage") {
      this.layout.placement[id] = "stage";
      const order = this.stagePanels().map(p => p.id).filter(x => x !== id);
      const i = t.before ? order.indexOf(t.before) : -1;
      if (i < 0) order.push(id); else order.splice(i, 0, id);
      this.layout.stageOrder = order;
      this.changed(); this.save(); this.render();
      return;
    }
    if (t.place === "float" && at) {
      const z = uiZoom(), W = viewW(), H = viewH();
      const r = this.layout.floats[id] ||= { w: 380 / REF_W, h: 460 / REF_H };
      r.x = Math.max(0, at.x / z - 60) / W; r.y = Math.max(0, at.y / z - 14) / H;
    }
    this.place(id, t.place);
  }
  // Drag from a tab, a rail icon or a stage grip: once it moves a few pixels, a label follows the pointer and the place
  // under it is highlighted; let go to put the panel there, or anywhere else to float it. Esc cancels.
  startDrag(e, id, handle) {
    if (e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY;
    let zones = null, target = null, label = null;
    handle.setPointerCapture(e.pointerId);
    const finish = (commit, ev) => {
      handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", cancel); window.removeEventListener("keydown", key, true);
      this.showHint(null);
      label?.remove();
      document.body.classList.remove("dock-dragging");
      if (!zones) return;
      this.justDragged = true; setTimeout(() => { this.justDragged = false; }, 0);
      if (!commit) return;
      const t = target || { place: "float" };
      if (t.place === this.layout.placement[id] && t.place !== "stage") { this.activate(id); return; }
      this.drop(id, t, { x: ev.clientX, y: ev.clientY });
      this.onLayoutChange && this.onLayoutChange();
    };
    const move = (ev) => {
      if (!zones) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        zones = this.dropZones(id);
        label = el("div.dock-drag-label", {}, this.byId[id].title);
        document.body.append(label);
        document.body.classList.add("dock-dragging");
      }
      const z = uiZoom();
      target = this.zoneAt(zones, ev.clientX, ev.clientY);
      this.showHint(target || { place: "float", r: { left: ev.clientX - 60 * z, top: ev.clientY - 14 * z, width: 260 * z, height: 180 * z } });
      label.style.left = `${ev.clientX / z + 12}px`; label.style.top = `${ev.clientY / z + 10}px`;
    };
    const up = (ev) => finish(true, ev);
    const cancel = () => finish(false);
    const key = (ev) => { if (ev.key === "Escape" && zones) { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  }

  // Splitters: a side's width, the timeline area's height, or the line between a side's two halves.
  startResize(e, which, splitter) {
    e.preventDefault();
    splitter.classList.add("dragging");
    splitter.setPointerCapture(e.pointerId);
    this.resizing = true;
    const z = uiZoom(), start = { x: e.clientX, y: e.clientY, px: Object.fromEntries([...SIDES, "lower"].map(k => [k, this.px(k)])) };
    const s = this.layout.sizes;
    const node = which.endsWith("Split") ? this.dockEls[which.replace("Split", "")] : null;
    const startSplit = s[which] ?? 0.55;
    const move = (ev) => {
      const dx = (ev.clientX - start.x) / z, dy = (ev.clientY - start.y) / z;
      const W = viewW(), H = viewH();
      // the sides can't squeeze the viewer below a usable width
      const upperW = document.getElementById("upper").clientWidth;
      const other = (d) => (this.dockEls[d].offsetParent !== null ? this.px(d) : 0);
      if (which === "left") s.left = clamp(start.px.left + dx, MIN.left, Math.max(MIN.left, Math.min(W * 0.5, upperW - other("right") - MIN.viewer))) / W;
      else if (which === "right") s.right = clamp(start.px.right - dx, MIN.right, Math.max(MIN.right, Math.min(W * 0.55, upperW - other("left") - MIN.viewer))) / W;
      else if (which === "bottom") s.bottom = clamp(start.px.bottom - dx, MIN.bottom, W * 0.6) / W;
      else if (which === "timeline") s.lower = clamp(start.px.lower - dy, MIN.lower, H - 220) / H;
      else if (node) {
        const h = node.clientHeight || 1;
        s[which] = clamp(startSplit + dy / h, 0.15, 0.85);
        const groups = node.querySelectorAll(":scope > .dock-group");
        if (groups.length === 2) { groups[0].style.flex = `${s[which]} 1 0`; groups[1].style.flex = `${1 - s[which]} 1 0`; }
      }
      this.applySizes();
    };
    const up = () => {
      splitter.classList.remove("dragging");
      splitter.removeEventListener("pointermove", move);
      splitter.removeEventListener("pointerup", up);
      this.resizing = false;
      this.save();
      window.dispatchEvent(new Event("resize"));
    };
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", up);
  }

  // Rows for the View menu and the rail's Panels menu: one per panel, with the places it can go.
  menuItems() {
    const items = [{ head: `Panels${this.page === "edit" ? "" : ` (${PAGE_NAMES[this.page]} page)`} · or drag a tab` }];
    const short = { left: "L", left2: "L↓", right: "R", right2: "R↓", bottom: "Bottom", stage: "Stage", float: "Float", hidden: "Hide" };
    for (const p of this.panels) {
      const current = this.layout.placement[p.id];
      const opts = el("span.opts");
      for (const [place, label] of this.places()) {
        opts.append(el(`span${current === place ? ".on" : ""}`, { title: label, onclick: (e) => { e.stopPropagation(); this.place(p.id, place); this.onLayoutChange && this.onLayoutChange(); } }, short[place] || label));
      }
      items.push({ custom: el("div.mi.plain", {}, el("span.check"), el("span.ptitle", { onclick: () => this.activate(p.id), title: "Show it" }, p.title), opts) });
    }
    return items;
  }
}
