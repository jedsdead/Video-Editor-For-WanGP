// Interface settings: size (the whole editor scaled together, 80–130%), density (Compact or Comfortable spacing) and
// help text (explanations shown in the panels, or behind an (i) on their section headings). Remembered per browser.
import { el, setUiZoom, clamp, uiZoom, viewW } from "./util.js";

const KEY = "ve_ui";
export const SIZES = [0.8, 0.9, 1, 1.1, 1.2, 1.3];
let settings = { size: 1, density: "comfortable", help: "hover" };
try { settings = { ...settings, ...(JSON.parse(localStorage.getItem(KEY) || "{}") || {}) }; } catch (_) { /* storage blocked */ }
const listeners = new Set();

export const uiSettings = () => ({ ...settings });
export function onUiChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function applyUi() {
  settings.size = clamp(Number(settings.size) || 1, 0.8, 1.3);
  setUiZoom(settings.size);
  document.body.classList.toggle("density-compact", settings.density === "compact");
  document.body.classList.toggle("help-hover", settings.help === "hover");
  for (const fn of listeners) { try { fn(uiSettings()); } catch (error) { console.warn(error); } }
  window.dispatchEvent(new Event("resize"));
}

export function setUi(changes) {
  settings = { ...settings, ...changes };
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (_) { /* storage blocked */ }
  applyUi();
}

// Ctrl + = / Ctrl + - / Ctrl + 0 inside the editor: a size step up or down, or back to 100%
export function stepSize(dir) {
  if (!dir) { setUi({ size: 1 }); return; }
  const i = SIZES.findIndex(s => Math.abs(s - settings.size) < 0.001);
  const next = SIZES[clamp((i < 0 ? 2 : i) + dir, 0, SIZES.length - 1)];
  setUi({ size: next });
}

// The popover under the top bar's size button.
export function openUiPopover(anchor) {
  document.querySelector(".ui-pop")?.remove();
  const z = uiZoom();
  const r = anchor.getBoundingClientRect();
  const seg = (key, options) => el("div.seg", {}, ...options.map(([value, label, title]) =>
    el(`button${settings[key] === value ? ".on" : ""}`, { title: title || "", onclick: () => { setUi({ [key]: value }); render(); } }, label)));
  const box = el("div.ui-pop", { role: "dialog", "aria-label": "Interface" });
  const render = () => {
    const range = el("input", { type: "range", min: 80, max: 130, step: 5, value: Math.round(settings.size * 100), "aria-label": "Interface size" });
    const val = el("span.val", {}, `${Math.round(settings.size * 100)}%`);
    range.addEventListener("input", () => { val.textContent = `${range.value}%`; });
    range.addEventListener("change", () => { setUi({ size: range.value / 100 }); render(); });
    box.replaceChildren(
      el("div.ui-row", {}, el("label", {}, "Size"), range, val),
      el("div.ui-row", {}, el("label", {}, "Density"), seg("density", [["compact", "Compact", "Tighter rows and spacing: more fits on screen"], ["comfortable", "Comfortable"]])),
      el("div.ui-row", {}, el("label", {}, "Help text"), seg("help", [["shown", "Shown", "Explanations written out in the panels"], ["hover", "On hover (i)", "Explanations behind an (i) on each section's heading"]])),
      el("div.ui-note", {}, "Everything scales together, panels, timeline and text. Ctrl + = and Ctrl + − change the size, Ctrl + 0 goes back to 100%."));
    // under the button, kept inside the window (positions are in page pixels: the page is zoomed)
    const zz = uiZoom();
    box.style.top = `${r.bottom / zz + 6}px`;
    box.style.left = `${Math.max(8, Math.min(r.right / zz - 330, viewW() - 340))}px`;
  };
  render();
  document.getElementById("menuLayer").append(box);
  const away = (e) => { if (!box.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
  const key = (e) => { if (e.key === "Escape") close(); };
  const close = () => { box.remove(); window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key, true); };
  setTimeout(() => { window.addEventListener("pointerdown", away, true); window.addEventListener("keydown", key, true); }, 0);
  void z;
}

// Help text: explanations carry the class "help". With "On hover", they're hidden and their section's heading gets an
// (i) that shows them on hover (and as a tooltip).
function decorate(section) {
  const h = section.querySelector(":scope > h4");
  if (!h) return;
  const text = [...section.querySelectorAll(".help")].filter(n => n.closest(".insp-section") === section).map(n => n.textContent.trim()).filter(Boolean).join("\n\n");
  let icon = h.querySelector(":scope > .helpi");
  if (!text) { icon?.remove(); return; }
  if (!icon) { icon = el("span.helpi", { "aria-label": "About this section" }, "i"); h.append(icon); }
  icon.title = text;
}
export function watchHelp(root = document.body) {
  let pending = new Set();
  const flush = () => { for (const s of pending) if (s.isConnected) decorate(s); pending = new Set(); };
  new MutationObserver((muts) => {
    for (const m of muts) {
      const sec = m.target.closest?.(".insp-section");
      if (sec) pending.add(sec);
      for (const n of m.addedNodes) if (n.nodeType === 1) {
        if (n.matches(".insp-section")) pending.add(n);
        n.querySelectorAll?.(".insp-section").forEach(s => pending.add(s));
      }
    }
    if (pending.size) queueMicrotask(flush);
  }).observe(root, { childList: true, subtree: true });
  root.querySelectorAll(".insp-section").forEach(decorate);
}
