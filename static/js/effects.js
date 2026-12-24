// Effect catalogue and shader maths. Effects run in the clip's own image space, in order, on premultiplied colour.
// fx.py implements the same effects for export; parameter units are the ones shown in the Inspector.

// Colour looks (the "look" effect): one-click styles applied on top of the clip's grade. ids are fixed (projects keep them).
export const LOOKS = [
  { id: 1, label: "Teal & orange" },
  { id: 2, label: "Day for night" },
  { id: 3, label: "Matrix" },
  { id: 4, label: "Sepia" },
  { id: 5, label: "Bleach bypass" },
  { id: 6, label: "Noir" },
  { id: 7, label: "Warm" },
  { id: 8, label: "Cool" },
  { id: 9, label: "Faded film" },
  { id: 10, label: "Cross process" },
];

// The same look on one straight RGB colour (0..1), for previews; must match the shader (uType 10) and fx.py.
export function lookRGB(style, s, amount = 1) {
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const sm = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const sat = (c, k) => { const l = luma(c); return c.map(v => l + (v - l) * k); };
  const cl = (c) => c.map(v => Math.min(1, Math.max(0, v)));
  s = cl(s);
  const l = luma(s);
  let r = s;
  if (style === 1) {
    const t = sm(0.15, 0.85, l), tint = [0 + 1 * t, 0.45 + 0.1 * t, 0.55 - 0.3 * t], lt = luma(tint);
    r = sat(cl(s.map((v, i) => v + (tint[i] - lt) * 0.35)), 1.15);
  } else if (style === 2) { r = sat(s.map(v => v * 0.38), 0.35); r = cl(r.map((v, i) => v * [0.75, 0.9, 1.35][i])).map(v => v ** 1.15); }
  else if (style === 3) { const m = [l * 0.65, l * 1.05 + 0.03, l * 0.6]; r = s.map((v, i) => (v + (m[i] - v) * 0.85 - 0.5) * 1.2 + 0.5); }
  else if (style === 4) r = [[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]].map(k => k[0] * s[0] + k[1] * s[1] + k[2] * s[2]);
  else if (style === 5) { const ov = s.map(v => l >= 0.5 ? 1 - 2 * (1 - v) * (1 - l) : 2 * v * l); r = sat(ov, 0.55); }
  else if (style === 6) { const v = sm(0.05, 0.95, l); r = [v, v, v]; }
  else if (style === 7) r = [s[0] * 1.08 + 0.02, s[1] + 0.01, s[2] * 0.86];
  else if (style === 8) r = [s[0] * 0.88, s[1] * 0.98, s[2] * 1.1];
  else if (style === 9) { r = sat(s.map(v => v * 0.82 + 0.1), 0.75); r = r.map((v, i) => v + [0.03, 0.01, -0.02][i] * l); }
  else if (style === 10) r = [sm(0, 1, s[0]), s[1] ** 0.85, s[2] * 0.7 + 0.12];
  r = cl(r);
  return s.map((v, i) => v + (r[i] - v) * amount);
}

export const EFFECTS = {
  blur: { label: "Blur", params: [{ key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 20, unit: "%" }] },
  sharpen: { label: "Sharpen", params: [{ key: "amount", label: "Amount", min: 0, max: 300, step: 1, def: 60, unit: "%" }] },
  denoise: { label: "Denoise", params: [
    { key: "strength", label: "Strength", min: 0, max: 100, step: 0.5, def: 40, unit: "%" },
    { key: "radius", label: "Radius", min: 1, max: 8, step: 0.1, def: 2.5, unit: "px" }] },
  vignette: { label: "Vignette", params: [
    { key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 50, unit: "%" },
    { key: "size", label: "Size", min: 0, max: 100, step: 0.5, def: 50, unit: "%" },
    { key: "softness", label: "Softness", min: 0, max: 100, step: 0.5, def: 50, unit: "%" }] },
  grain: { label: "Film grain", params: [
    { key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 25, unit: "%" },
    { key: "size", label: "Grain size", min: 1, max: 4, step: 0.1, def: 1.5, unit: "px" }] },
  bw: { label: "Black & white", params: [{ key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 100, unit: "%" }] },
  chroma: { label: "Chroma key", params: [
    { key: "color", label: "Key colour", type: "color", def: "#00ff00" },
    { key: "tolerance", label: "Tolerance", min: 0, max: 100, step: 0.5, def: 25, unit: "%" },
    { key: "softness", label: "Softness", min: 0, max: 100, step: 0.5, def: 10, unit: "%" },
    { key: "spill", label: "Spill removal", min: 0, max: 100, step: 0.5, def: 50, unit: "%" }] },
  flip: { label: "Flip", params: [
    { key: "horizontal", label: "Horizontal", type: "check", def: true },
    { key: "vertical", label: "Vertical", type: "check", def: false }] },
  pixelate: { label: "Pixelate", params: [{ key: "size", label: "Block size", min: 1, max: 100, step: 0.5, def: 20, unit: "%" }] },
  aberration: { label: "Chromatic aberration", params: [{ key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 20, unit: "%" }] },
  letterbox: { label: "Letterbox", params: [
    { key: "ratio", label: "Aspect ratio", type: "select", def: 2.39, options: [[2.76, "2.76 : 1 (Ultra Panavision)"], [2.39, "2.39 : 1 (Scope)"], [2.0, "2 : 1"], [1.85, "1.85 : 1 (Flat)"], [1.78, "16 : 9"], [1.33, "4 : 3"], [1.0, "1 : 1"]] },
    { key: "color", label: "Bar colour", type: "color", def: "#000000" }] },
  look: { label: "Colour look", params: [
    { key: "style", label: "Look", type: "select", def: 1, options: LOOKS.map(l => [l.id, l.label]) },
    { key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 100, unit: "%" }] },
  glow: { label: "Glow", params: [
    { key: "amount", label: "Amount", min: 0, max: 200, step: 0.5, def: 60, unit: "%" },
    { key: "threshold", label: "Threshold", min: 0, max: 100, step: 0.5, def: 60, unit: "%" },
    { key: "radius", label: "Radius", min: 1, max: 100, step: 0.5, def: 30, unit: "%" },
    { key: "color", label: "Tint", type: "color", def: "#ffffff" }] },
  posterize: { label: "Posterize", params: [
    { key: "levels", label: "Levels", min: 2, max: 16, step: 1, def: 5, unit: "" },
    { key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 100, unit: "%" }] },
  invert: { label: "Invert", params: [{ key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 100, unit: "%" }] },
  scanlines: { label: "Scanlines", params: [
    { key: "amount", label: "Amount", min: 0, max: 100, step: 0.5, def: 35, unit: "%" },
    { key: "size", label: "Line spacing", min: 2, max: 12, step: 0.1, def: 4, unit: "px" }] },
};
// (glow is drawn in several passes: 11 picks out the bright parts, the blur spreads them, 15 adds them back)
export const EFFECT_ORDER = ["blur", "sharpen", "denoise", "vignette", "grain", "bw", "chroma", "flip", "pixelate", "aberration", "letterbox", "look",
  "glow", "posterize", "invert", "scanlines"];
// Shader type numbers are fixed (15-18 are inner passes of glow, dehaze and clarity), so later effects get their own.
const SHADER_TYPES = ["blur", "sharpen", "vignette", "grain", "bw", "chroma", "flip", "pixelate", "aberration", "letterbox", "look",
  "glow", "posterize", "invert", "scanlines"];
export const EFFECT_TYPE_INDEX = { ...Object.fromEntries(SHADER_TYPES.map((id, i) => [id, i])), denoise: 19 };

export const GENERATORS = [
  { id: "__title__", kind: "title", label: "Title" },
  { id: "__solid__", kind: "solid", label: "Solid colour" },
  { id: "__gradient__", kind: "gradient", label: "Gradient" },
  { id: "__adjust__", kind: "adjust", label: "Adjustment layer" },
];

export function defaultEffectParams(type) {
  return Object.fromEntries(EFFECTS[type].params.map(p => [p.key, p.def]));
}

const hexRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  const v = m ? parseInt(m[1], 16) : 0;
  return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255];
};

// Denoise (shader type 19 and fx.py): taps 2 apart either side cover the radius; the colour sigma sets what counts as an edge.
export const denoiseSpacing = (radius, h) => Math.max(0.5, (Number(radius) || 2.5) * h / 1080) / 2;
export const denoiseSigma = (strength) => 0.02 + 0.13 * Math.max(0, Math.min(100, Number(strength) || 0)) / 100;

// Shader passes for an effect with resolved parameter values. w, h: the layer's pixel size.
// Each pass: {type, a: [4 floats], col: [r,g,b], dir: [x,y]}. Blur is two passes (horizontal, vertical).
export function effectPasses(type, p, w, h, frame = 0) {
  const t = EFFECT_TYPE_INDEX[type];
  const aspect = w / Math.max(1, h);
  switch (type) {
    case "blur": {
      const sigma = (p.amount / 100) * 0.025;   // fraction of the layer height
      if (sigma <= 1e-5) return [];
      return [{ type: t, a: [sigma / aspect, 0, 0, 0], dir: [1, 0] }, { type: t, a: [sigma, 0, 0, 0], dir: [0, 1] }];
    }
    case "sharpen": return p.amount > 0 ? [{ type: t, a: [p.amount / 100, Math.max(1, 0.0015 * h), 0, 0] }] : [];
    // edge-preserving (bilateral) 5x5: tap spacing in pixels (radius scaled to the layer height), colour sigma
    case "denoise": return p.strength > 0 ? [{ type: t, a: [denoiseSpacing(p.radius, h), denoiseSigma(p.strength), 0, 0] }] : [];
    case "vignette": return [{ type: t, a: [p.amount / 100, 0.1 + 0.8 * p.size / 100, 0.05 + 0.9 * p.softness / 100, aspect] }];
    case "grain": return p.amount > 0 ? [{ type: t, a: [p.amount / 100, Math.max(1e-3, p.size * h / 1080), Math.round(frame) % 997, 0] }] : [];
    case "bw": return [{ type: t, a: [p.amount / 100, 0, 0, 0] }];
    case "chroma": return [{ type: t, a: [p.tolerance / 100 * 0.5, p.softness / 100 * 0.5, p.spill / 100, 0], col: hexRgb(p.color) }];
    case "flip": return p.horizontal || p.vertical ? [{ type: t, a: [p.horizontal ? 1 : 0, p.vertical ? 1 : 0, 0, 0] }] : [];
    case "pixelate": return p.size > 0 ? [{ type: t, a: [Math.max(1, p.size / 100 * 0.1 * h), 0, 0, 0] }] : [];
    case "aberration": return p.amount > 0 ? [{ type: t, a: [p.amount / 100 * 0.01, 0, 0, 0] }] : [];
    case "letterbox": return [{ type: t, a: [Number(p.ratio) || 2.39, aspect, 0, 0], col: hexRgb(p.color) }];
    case "look": return p.amount > 0 ? [{ type: t, a: [Math.round(Number(p.style) || 1), p.amount / 100, 0, 0] }] : [];
    case "glow": {
      if (!(p.amount > 0)) return [];
      const sigma = (p.radius / 100) * 0.05;   // fraction of the layer height
      return [{ keep: true }, { type: t, a: [p.threshold / 100, 0, 0, 0] },
        { type: 0, a: [sigma / aspect, 0, 0, 0], dir: [1, 0] }, { type: 0, a: [sigma, 0, 0, 0], dir: [0, 1] },
        { type: 15, a: [p.amount / 100, 0, 0, 0], col: hexRgb(p.color || "#ffffff"), useKept: true }];
    }
    case "posterize": return p.amount > 0 ? [{ type: t, a: [Math.max(2, Math.round(p.levels)), p.amount / 100, 0, 0] }] : [];
    case "invert": return p.amount > 0 ? [{ type: t, a: [p.amount / 100, 0, 0, 0] }] : [];
    case "scanlines": return p.amount > 0 ? [{ type: t, a: [p.amount / 100, Math.max(2, p.size * h / 1080), h, 0] }] : [];
    default: return [];
  }
}

// Dehaze and Clarity from a clip's grade (Colour page): passes run before the clip's own effects, after the grade.
// Must stay in step with fx.py Effects.tone.
export const DEHAZE_SIGMA = 0.02, CLARITY_SIGMA = 0.015;   // fractions of the layer height
export function gradeTone(g) {
  if (!g || g.enabled === false) return null;
  const d = Math.max(-1, Math.min(1, Number(g.dehaze) || 0)), c = Math.max(-1, Math.min(1, Number(g.clarity) || 0));
  return Math.abs(d) > 1e-4 || Math.abs(c) > 1e-4 ? { dehaze: d, clarity: c } : null;
}
export function tonePasses(tone, w, h) {
  if (!tone) return [];
  const aspect = w / Math.max(1, h);
  const blur = (s) => [{ type: 0, a: [s / aspect, 0, 0, 0], dir: [1, 0] }, { type: 0, a: [s, 0, 0, 0], dir: [0, 1] }];
  const out = [];
  if (tone.dehaze > 1e-4) out.push({ keep: true }, { type: 16, a: [0, 0, 0, 0] }, ...blur(DEHAZE_SIGMA), { type: 17, a: [tone.dehaze, 0, 0, 0], useKept: true });
  else if (tone.dehaze < -1e-4) out.push({ type: 17, a: [tone.dehaze, 0, 0, 0] });
  if (Math.abs(tone.clarity) > 1e-4) out.push({ keep: true }, ...blur(CLARITY_SIGMA), { type: 18, a: [tone.clarity, 0, 0, 0], useKept: true });
  return out;
}

// Full-screen effect pass on a premultiplied texture. vUv covers the layer; uTexel is one pixel in uv units.
// Must stay in step with fx.py Effects.one.
export const EFFECT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform sampler2D uKept;                  // the layer as it was before a multi-pass effect (glow)
uniform int uType;
uniform vec4 uA;
uniform vec3 uCol;
uniform vec2 uDir, uTexel;
out vec4 o;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
void main() {
  vec4 c = texture(uSrc, vUv);
  vec2 st = vec2(vUv.x, 1.0 - vUv.y);     // effect buffers are stored bottom-up; st runs from the image's top-left
  if (uType == 0) {                       // gaussian blur along uDir; uA.x = sigma in uv units
    float sigma = uA.x; vec4 acc = vec4(0.0); float wsum = 0.0;
    for (int i = -12; i <= 12; i++) {
      float x = float(i) / 4.0;            // taps cover +-3 sigma
      float w = exp(-0.5 * x * x);
      acc += texture(uSrc, vUv + uDir * x * sigma) * w; wsum += w;
    }
    o = acc / wsum; return;
  }
  if (uType == 1) {                       // sharpen (unsharp mask with a small cross kernel)
    vec2 dx = vec2(uTexel.x * uA.y, 0.0), dy = vec2(0.0, uTexel.y * uA.y);
    vec4 blur = (texture(uSrc, vUv + dx) + texture(uSrc, vUv - dx) + texture(uSrc, vUv + dy) + texture(uSrc, vUv - dy)) * 0.25;
    vec4 s = c + uA.x * (c - blur);
    o = vec4(clamp(s.rgb, 0.0, c.a), c.a); return;
  }
  if (uType == 2) {                       // vignette: amount, start radius, width, aspect
    float d = length(vec2((vUv.x - 0.5) * uA.w, vUv.y - 0.5)) / length(vec2(uA.w * 0.5, 0.5));
    o = vec4(c.rgb * (1.0 - uA.x * smoothstep(uA.y, uA.y + uA.z, d)), c.a); return;
  }
  if (uType == 3) {                       // film grain: amount, grain size in pixels
    vec2 cell = floor(st / (uTexel * uA.y));
    float n = (hash(cell + uA.z) + hash(cell * 1.37 + uA.z + 17.0)) - 1.0;
    o = vec4(clamp(c.rgb + n * uA.x * 0.25 * c.a, 0.0, c.a), c.a); return;
  }
  if (uType == 4) { o = vec4(mix(c.rgb, vec3(luma(c.rgb)), uA.x), c.a); return; }
  if (uType == 5) {                       // chroma key on straight colour: tolerance, softness, spill
    vec3 s = c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
    vec2 cc = vec2(-0.1146 * s.r - 0.3854 * s.g + 0.5 * s.b, 0.5 * s.r - 0.4542 * s.g - 0.0458 * s.b);
    vec2 kc = vec2(-0.1146 * uCol.r - 0.3854 * uCol.g + 0.5 * uCol.b, 0.5 * uCol.r - 0.4542 * uCol.g - 0.0458 * uCol.b);
    float d = distance(cc, kc);
    float mask = smoothstep(uA.x, uA.x + uA.y + 1e-3, d);
    float spill = uA.z * (1.0 - smoothstep(uA.x, uA.x + uA.y + 0.25, d));
    s = mix(s, vec3(luma(s)), spill);
    float a = c.a * mask;
    o = vec4(s * a, a); return;
  }
  if (uType == 6) { o = texture(uSrc, vec2(uA.x > 0.5 ? 1.0 - vUv.x : vUv.x, uA.y > 0.5 ? 1.0 - vUv.y : vUv.y)); return; }
  if (uType == 7) {                       // pixelate: block size in pixels
    vec2 b = uTexel * uA.x;
    vec2 q = (floor(st / b) + 0.5) * b;
    o = texture(uSrc, vec2(q.x, 1.0 - q.y)); return;
  }
  if (uType == 8) {                       // chromatic aberration: radial split of red and blue
    vec2 dir = (vUv - 0.5) * uA.x * 2.0;
    vec4 r = texture(uSrc, vUv + dir), b = texture(uSrc, vUv - dir);
    o = vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a))); return;
  }
  if (uType == 9) {                       // letterbox / pillarbox to an aspect ratio
    float ratio = uA.x, aspect = uA.y;
    bool bar = aspect < ratio ? abs(vUv.y - 0.5) > 0.5 * aspect / ratio : abs(vUv.x - 0.5) > 0.5 * ratio / aspect;
    o = bar ? vec4(uCol, 1.0) : c; return;
  }
  if (uType == 10) {                      // colour look on straight colour: style, amount (fx.py Effects._look)
    vec3 s = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
    float l = luma(s); int st = int(uA.x + 0.5); vec3 r = s;
    if (st == 1) {                        // teal shadows, orange highlights, a little more saturation
      vec3 tint = mix(vec3(0.0, 0.45, 0.55), vec3(1.0, 0.55, 0.25), smoothstep(0.15, 0.85, l));
      r = clamp(s + (tint - luma(tint)) * 0.35, 0.0, 1.0);
      r = mix(vec3(luma(r)), r, 1.15);
    } else if (st == 2) {                 // day for night: much darker, desaturated, blue
      r = s * 0.38; r = mix(vec3(luma(r)), r, 0.35); r *= vec3(0.75, 0.9, 1.35); r = pow(clamp(r, 0.0, 1.0), vec3(1.15));
    } else if (st == 3) {                 // matrix: green monochrome with more contrast
      r = mix(s, vec3(l * 0.65, l * 1.05 + 0.03, l * 0.6), 0.85); r = (r - 0.5) * 1.2 + 0.5;
    } else if (st == 4) {
      r = vec3(dot(s, vec3(0.393, 0.769, 0.189)), dot(s, vec3(0.349, 0.686, 0.168)), dot(s, vec3(0.272, 0.534, 0.131)));
    } else if (st == 5) {                 // bleach bypass: overlaid with its own luminance, half desaturated
      vec3 ov = mix(2.0 * s * l, 1.0 - 2.0 * (1.0 - s) * (1.0 - l), step(0.5, l)); r = mix(ov, vec3(luma(ov)), 0.45);
    } else if (st == 6) {
      r = vec3(smoothstep(0.05, 0.95, l));
    } else if (st == 7) {
      r = s * vec3(1.08, 1.0, 0.86) + vec3(0.02, 0.01, 0.0);
    } else if (st == 8) {
      r = s * vec3(0.88, 0.98, 1.1);
    } else if (st == 9) {                 // faded film: lifted blacks, softer contrast, warm highlights
      r = s * 0.82 + 0.1; r = mix(vec3(luma(r)), r, 0.75); r += vec3(0.03, 0.01, -0.02) * l;
    } else if (st == 10) {                // cross process: per-channel curves
      r = vec3(smoothstep(0.0, 1.0, s.r), pow(s.g, 0.85), s.b * 0.7 + 0.12);
    }
    r = clamp(r, 0.0, 1.0);
    o = vec4(mix(s, r, uA.y) * c.a, c.a); return;
  }
  if (uType == 11) {                      // glow, bright parts: threshold (on straight colour's luma)
    vec3 s = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
    float k = smoothstep(uA.x, min(1.0, uA.x + 0.2) + 1e-3, luma(s));
    o = c * k; return;
  }
  if (uType == 15) {                      // glow, added back: screen the tinted glow over the kept layer
    vec4 b = texture(uKept, vUv); vec4 g = clamp(c * uA.x, 0.0, 1.0); g.rgb *= uCol;
    vec4 r = b + g - b * g;
    o = vec4(min(r.rgb, vec3(r.a)), r.a); return;
  }
  if (uType == 16) {                      // dehaze, dark channel: the smallest of r, g, b
    float m = min(min(c.r, c.g), c.b);
    o = vec4(m, m, m, c.a); return;
  }
  if (uType == 17) {                      // dehaze: amount (> 0 with the blurred dark channel; < 0 adds haze)
    if (uA.x < 0.0) {
      vec3 s = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
      float k = -uA.x * 0.6;
      o = vec4(mix(s, vec3(0.9), k) * c.a, c.a); return;
    }
    vec4 b = texture(uKept, vUv);
    vec3 s = b.a > 0.0 ? clamp(b.rgb / b.a, 0.0, 1.0) : vec3(0.0);
    float dk = c.a > 0.0 ? clamp(c.r / c.a, 0.0, 1.0) : 0.0;
    float t = max(1.0 - 0.75 * uA.x * dk / 0.95, 0.2);
    vec3 r = clamp((s - 0.95) / t + 0.95, 0.0, 1.0);
    o = vec4(r * b.a, b.a); return;
  }
  if (uType == 18) {                      // clarity: amount; midtone detail against the blurred layer
    vec4 b = texture(uKept, vUv);
    vec3 s = b.a > 0.0 ? clamp(b.rgb / b.a, 0.0, 1.0) : vec3(0.0);
    vec3 bl = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
    float l = luma(s); float w = 1.0 - (2.0 * l - 1.0) * (2.0 * l - 1.0);
    float k = uA.x > 0.0 ? uA.x * 1.5 : uA.x;
    vec3 r = clamp(s + (s - bl) * k * w, 0.0, 1.0);
    o = vec4(r * b.a, b.a); return;
  }
  if (uType == 19) {                      // denoise: bilateral 5x5; tap spacing in pixels, colour sigma
    vec4 acc = vec4(0.0); float wsum = 0.0; float k = 0.5 / (uA.y * uA.y);
    for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
      vec2 d = vec2(float(i), float(j));
      vec4 s = texture(uSrc, vUv + d * uTexel * uA.x);
      vec3 e = s.rgb - c.rgb;
      float w = exp(-0.32 * dot(d, d) - dot(e, e) * k);
      acc += s * w; wsum += w;
    }
    o = acc / wsum; return;
  }
  if (uType == 12) {                      // posterize: levels, amount
    vec3 s = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
    float n = uA.x - 1.0; vec3 r = floor(s * n + 0.5) / n;
    o = vec4(mix(s, r, uA.y) * c.a, c.a); return;
  }
  if (uType == 13) {                      // invert: amount
    vec3 s = c.a > 0.0 ? clamp(c.rgb / c.a, 0.0, 1.0) : vec3(0.0);
    o = vec4(mix(s, 1.0 - s, uA.x) * c.a, c.a); return;
  }
  if (uType == 14) {                      // scanlines: amount, spacing in pixels, layer height in pixels
    float y = st.y * uA.z;
    float line = 0.5 + 0.5 * cos(6.28318530718 * (y - 0.5) / uA.y);
    o = vec4(c.rgb * (1.0 - uA.x * 0.6 * line), c.a); return;
  }
  o = c;
}`;

// Generators drawn on a canvas for the viewer (fx.py renders the same for export).
export function drawGenerator(canvas, kind, gen, width, height) {
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const ctx = canvas.getContext("2d");
  const g = gen || {};
  if (kind === "solid") { ctx.fillStyle = g.color || "#000000"; ctx.fillRect(0, 0, width, height); }
  else if (kind === "gradient") {
    const a = (Number(g.angle) || 0) * Math.PI / 180;
    const dx = Math.cos(a), dy = -Math.sin(a);
    const half = Math.abs(dx) * width / 2 + Math.abs(dy) * height / 2;
    const grad = ctx.createLinearGradient(width / 2 - dx * half, height / 2 - dy * half, width / 2 + dx * half, height / 2 + dy * half);
    grad.addColorStop(0, g.color || "#1b2a49");
    grad.addColorStop(1, g.color2 || "#c86b3c");
    ctx.fillStyle = grad; ctx.fillRect(0, 0, width, height);
  }
  canvas.__version = (canvas.__version || 0) + 1;
}
