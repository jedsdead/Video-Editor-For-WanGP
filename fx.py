"""Clip effects and generators for export. Mirrors static/js/effects.js (catalogue, parameter scaling and shader maths)
so exports match the viewer. Effects work on premultiplied RGBA tensors (4, H, W) in 0..1, in the clip's own image space."""

import math

import numpy as np

from . import timeline_math as T

GENERATOR_KINDS = ("title", "solid", "gradient", "adjust")

DEFAULTS = {
    "blur": {"amount": 20},
    "sharpen": {"amount": 60},
    "denoise": {"strength": 40, "radius": 2.5},
    "vignette": {"amount": 50, "size": 50, "softness": 50},
    "grain": {"amount": 25, "size": 1.5},
    "bw": {"amount": 100},
    "chroma": {"color": "#00ff00", "tolerance": 25, "softness": 10, "spill": 50},
    "flip": {"horizontal": True, "vertical": False},
    "pixelate": {"size": 20},
    "aberration": {"amount": 20},
    "letterbox": {"ratio": 2.39, "color": "#000000"},
    "look": {"style": 1, "amount": 100},
    "glow": {"amount": 60, "threshold": 60, "radius": 30, "color": "#ffffff"},
    "posterize": {"levels": 5, "amount": 100},
    "invert": {"amount": 100},
    "scanlines": {"amount": 35, "size": 4},
}


def lane(fx_id, key):
    return f"fx:{fx_id}:{key}"


def params_at(clip, fx, tau):
    """An effect's parameters at clip time tau, with keyframed ones interpolated (mirrors model.effectParamsAt)."""
    out = {**DEFAULTS.get(fx.get("type"), {}), **(fx.get("params") or {})}
    for key in list(out):
        ks = T.keys_of(clip, lane(fx.get("id"), key))
        if ks:
            out[key] = float(T.key_values(ks, tau))
    return out


DEHAZE_SIGMA, CLARITY_SIGMA = 0.02, 0.015   # fractions of the layer height (effects.js)


def grade_tone(grade):
    """Dehaze and Clarity from a grade (Colour page), or None when both are off (mirrors effects.gradeTone)."""
    if not grade or grade.get("enabled") is False:
        return None
    d = min(1.0, max(-1.0, float(grade.get("dehaze") or 0)))
    c = min(1.0, max(-1.0, float(grade.get("clarity") or 0)))
    return (d, c) if abs(d) > 1e-4 or abs(c) > 1e-4 else None


def _has_tone(clip):
    return bool(grade_tone(clip.get("grade")) or T.keys_of(clip, "grade:dehaze") or T.keys_of(clip, "grade:clarity"))


def active(clip):
    """The clip's enabled effects; a Dehaze / Clarity grade adds a "_tone" step that runs first."""
    found = [fx for fx in (clip.get("effects") or []) if fx.get("on", True) and fx.get("type") in DEFAULTS]
    return [{"type": "_tone"}, *found] if _has_tone(clip) else found


def frame_seed(frame_index):
    return float(int(frame_index) % 997)


# --------------------------------------------------------------------------- generators

def render_generator(kind, gen, width, height):
    """Solid colour or linear gradient as an RGBA uint8 frame (same geometry as the canvas gradient in effects.js)."""
    gen = gen or {}
    if kind == "solid":
        rgb = T.hex_to_rgb(gen.get("color") or "#000000")
        frame = np.empty((height, width, 4), np.uint8)
        frame[..., :3] = np.round(np.array(rgb) * 255).astype(np.uint8)
        frame[..., 3] = 255
        return frame
    a = math.radians(float(gen.get("angle") or 0))
    dx, dy = math.cos(a), -math.sin(a)
    half = abs(dx) * width / 2 + abs(dy) * height / 2
    xs = np.arange(width, dtype=np.float32) + 0.5 - width / 2
    ys = np.arange(height, dtype=np.float32) + 0.5 - height / 2
    t = (xs[None, :] * dx + ys[:, None] * dy + half) / max(1e-6, 2 * half)
    t = np.clip(t, 0, 1)[..., None]
    c0 = np.array(T.hex_to_rgb(gen.get("color") or "#1b2a49"), np.float32) * 255
    c1 = np.array(T.hex_to_rgb(gen.get("color2") or "#c86b3c"), np.float32) * 255
    frame = np.empty((height, width, 4), np.uint8)
    frame[..., :3] = np.round(c0 + (c1 - c0) * t).astype(np.uint8)
    frame[..., 3] = 255
    return frame


class GeneratorSource:
    def __init__(self, kind, gen, width, height):
        self.frame = render_generator(kind, gen, width, height)

    def get(self, _src):
        return self.frame, None, 0.0

    def close(self):
        pass


# --------------------------------------------------------------------------- effects

class Effects:
    def __init__(self, device):
        import torch
        self.torch = torch
        self.device = device
        self.luma = torch.tensor([0.2126, 0.7152, 0.0722], device=device).view(3, 1, 1)
        self._grids = {}

    def _coords(self, h, w):
        """Pixel-centre coordinates in 0..1, y down: (u, v) each (H, W)."""
        key = (h, w)
        if key not in self._grids:
            torch = self.torch
            v = (torch.arange(h, device=self.device, dtype=torch.float32) + 0.5) / h
            u = (torch.arange(w, device=self.device, dtype=torch.float32) + 0.5) / w
            vv, uu = torch.meshgrid(v, u, indexing="ij")
            self._grids = {key: (uu, vv)}
        return self._grids[key]

    def sample(self, img, u, v):
        """Bilinear sample with clamped edges at (u, v) in 0..1 (like a WebGL texture with CLAMP_TO_EDGE)."""
        import torch.nn.functional as F
        grid = self.torch.stack([u * 2 - 1, v * 2 - 1], -1).unsqueeze(0)
        return F.grid_sample(img.unsqueeze(0), grid, mode="bilinear", padding_mode="border", align_corners=False)[0]

    def blur(self, img, sigma_px_x, sigma_px_y):
        import torch.nn.functional as F
        torch = self.torch
        out = img.unsqueeze(0)
        for sigma, axis in ((sigma_px_x, 3), (sigma_px_y, 2)):
            if sigma < 0.2:
                continue
            radius = max(1, int(math.ceil(3 * sigma)))
            x = torch.arange(-radius, radius + 1, device=self.device, dtype=torch.float32)
            k = torch.exp(-0.5 * (x / sigma) ** 2)
            k = k / k.sum()
            c = out.shape[1]
            if axis == 3:
                out = F.conv2d(F.pad(out, (radius, radius, 0, 0), mode="replicate"), k.view(1, 1, 1, -1).repeat(c, 1, 1, 1), groups=c)
            else:
                out = F.conv2d(F.pad(out, (0, 0, radius, radius), mode="replicate"), k.view(1, 1, -1, 1).repeat(c, 1, 1, 1), groups=c)
        return out[0]

    @staticmethod
    def _smooth(e0, e1, x):
        t = ((x - e0) / (e1 - e0)).clamp(0, 1)
        return t * t * (3 - 2 * t)

    def _hash(self, px, py):
        torch = self.torch
        px = torch.frac(px * 443.897)
        py = torch.frac(py * 441.423)
        d = px * (py + 19.19) + py * (px + 19.19)
        px, py = px + d, py + d
        return torch.frac((px + py) * px)

    def apply(self, img, clip, tau, frame_index):
        """Run a clip's enabled effects, in order, on premultiplied RGBA (4, H, W)."""
        for fx in active(clip):
            if fx["type"] == "_tone":
                grade = T.grade_at(clip, tau) if T.has_grade_keys(clip) else clip.get("grade")
                img = self.tone(img, grade_tone(grade))
                continue
            img = self.one(img, fx["type"], params_at(clip, fx, tau), frame_index)
        return img

    def _straight(self, img):
        a = img[3:4]
        return self.torch.where(a > 0, img[:3] / a.clamp(min=1e-6), self.torch.zeros_like(img[:3])).clamp(0, 1), a

    def tone(self, img, tone):
        """Dehaze, then Clarity, on premultiplied RGBA (effects.js types 16-18)."""
        if not tone:
            return img
        torch = self.torch
        _, h, w = img.shape
        dehaze, clarity = tone
        if dehaze > 1e-4:
            s, a = self._straight(img)
            dark = torch.minimum(torch.minimum(img[0:1], img[1:2]), img[2:3])
            blurred = self.blur(torch.cat([dark, img[3:4]], 0), DEHAZE_SIGMA * h, DEHAZE_SIGMA * h)
            dk = torch.where(blurred[1:2] > 0, blurred[0:1] / blurred[1:2].clamp(min=1e-6), torch.zeros_like(dark)).clamp(0, 1)
            t = (1.0 - 0.75 * dehaze * dk / 0.95).clamp(min=0.2)
            r = ((s - 0.95) / t + 0.95).clamp(0, 1)
            img = torch.cat([r * a, a], 0)
        elif dehaze < -1e-4:
            s, a = self._straight(img)
            k = -dehaze * 0.6
            img = torch.cat([(s * (1 - k) + 0.9 * k) * a, a], 0)
        if abs(clarity) > 1e-4:
            s, a = self._straight(img)
            bl, _ = self._straight(self.blur(img, CLARITY_SIGMA * h, CLARITY_SIGMA * h))
            l = (s * self.luma).sum(0, keepdim=True)
            wgt = 1 - (2 * l - 1) ** 2
            k = clarity * 1.5 if clarity > 0 else clarity
            r = (s + (s - bl) * k * wgt).clamp(0, 1)
            img = torch.cat([r * a, a], 0)
        return img

    def one(self, img, kind, p, frame_index):
        torch = self.torch
        _, h, w = img.shape
        aspect = w / max(1, h)
        rgb, a = img[:3], img[3:4]
        num = lambda key: float(p.get(key) or 0)
        if kind == "blur":
            sigma = num("amount") / 100 * 0.025
            return self.blur(img, sigma * h, sigma * h) if sigma > 1e-5 else img
        if kind == "sharpen":
            amount = num("amount") / 100
            if amount <= 0:
                return img
            u, v = self._coords(h, w)
            r = max(1.0, 0.0015 * h)
            dx, dy = r / w, r / h
            blur = (self.sample(img, u + dx, v) + self.sample(img, u - dx, v) + self.sample(img, u, v + dy) + self.sample(img, u, v - dy)) * 0.25
            s = rgb + amount * (rgb - blur[:3])
            return torch.cat([torch.minimum(s.clamp(min=0.0), a), a], 0)
        if kind == "denoise":       # effects.js uType 19: bilateral 5x5
            strength = max(0.0, min(100.0, num("strength")))
            if strength <= 0:
                return img
            sigma = 0.02 + 0.13 * strength / 100
            spacing = max(0.5, (float(p.get("radius") or 2.5)) * h / 1080) / 2
            u, v = self._coords(h, w)
            acc, wsum, k = torch.zeros_like(img), torch.zeros_like(a), 0.5 / (sigma * sigma)
            for j in range(-2, 3):
                for i in range(-2, 3):
                    s = img if i == 0 and j == 0 else self.sample(img, u + i * spacing / w, v + j * spacing / h)
                    e = s[:3] - rgb
                    wt = torch.exp(-0.32 * (i * i + j * j) - (e * e).sum(0, keepdim=True) * k)
                    acc += s * wt
                    wsum += wt
            return acc / wsum
        if kind == "vignette":
            u, v = self._coords(h, w)
            start = 0.1 + 0.8 * num("size") / 100
            width = 0.05 + 0.9 * num("softness") / 100
            d = torch.sqrt(((u - 0.5) * aspect) ** 2 + (v - 0.5) ** 2) / math.sqrt((aspect * 0.5) ** 2 + 0.25)
            return torch.cat([rgb * (1 - num("amount") / 100 * self._smooth(start, start + width, d)), a], 0)
        if kind == "grain":
            amount = num("amount") / 100
            if amount <= 0:
                return img
            u, v = self._coords(h, w)
            size = max(1e-3, num("size") * h / 1080.0)
            seed = frame_seed(frame_index)
            cx, cy = torch.floor(u * w / size), torch.floor(v * h / size)
            n = self._hash(cx + seed, cy + seed) + self._hash(cx * 1.37 + seed + 17.0, cy * 1.37 + seed + 17.0) - 1.0
            return torch.cat([torch.minimum((rgb + n * amount * 0.25 * a).clamp(min=0.0), a), a], 0)
        if kind == "bw":
            l = (rgb * self.luma).sum(0, keepdim=True)
            m = num("amount") / 100
            return torch.cat([rgb + (l - rgb) * m, a], 0)
        if kind == "chroma":
            tol, soft, spill_amt = num("tolerance") / 100 * 0.5, num("softness") / 100 * 0.5, num("spill") / 100
            s = torch.where(a > 0, rgb / a.clamp(min=1e-6), torch.zeros_like(rgb))
            kr, kg, kb = T.hex_to_rgb(p.get("color") or "#00ff00")
            cb = -0.1146 * s[0] - 0.3854 * s[1] + 0.5 * s[2]
            cr = 0.5 * s[0] - 0.4542 * s[1] - 0.0458 * s[2]
            kcb = -0.1146 * kr - 0.3854 * kg + 0.5 * kb
            kcr = 0.5 * kr - 0.4542 * kg - 0.0458 * kb
            d = torch.sqrt((cb - kcb) ** 2 + (cr - kcr) ** 2)
            mask = self._smooth(tol, tol + soft + 1e-3, d)
            spill = spill_amt * (1 - self._smooth(tol, tol + soft + 0.25, d))
            l = (s * self.luma).sum(0)
            s = s + (l - s) * spill
            na = a[0] * mask
            return torch.cat([s * na, na.unsqueeze(0)], 0)
        if kind == "flip":
            dims = ([2] if p.get("horizontal") else []) + ([1] if p.get("vertical") else [])
            return torch.flip(img, dims) if dims else img
        if kind == "pixelate":
            size = num("size")
            if size <= 0:
                return img
            block = max(1.0, size / 100 * 0.1 * h)
            u, v = self._coords(h, w)
            bu, bv = block / w, block / h
            return self.sample(img, (torch.floor(u / bu) + 0.5) * bu, (torch.floor(v / bv) + 0.5) * bv)
        if kind == "aberration":
            k = num("amount") / 100 * 0.01 * 2
            if k <= 0:
                return img
            u, v = self._coords(h, w)
            r = self.sample(img, u + (u - 0.5) * k, v + (v - 0.5) * k)
            b = self.sample(img, u - (u - 0.5) * k, v - (v - 0.5) * k)
            return torch.cat([r[0:1], img[1:2], b[2:3], torch.maximum(a, torch.maximum(r[3:4], b[3:4]))], 0)
        if kind == "letterbox":
            ratio = float(p.get("ratio") or 2.39)
            u, v = self._coords(h, w)
            if aspect < ratio:
                bar = (v - 0.5).abs() > 0.5 * aspect / ratio
            else:
                bar = (u - 0.5).abs() > 0.5 * ratio / aspect
            col = torch.tensor([*T.hex_to_rgb(p.get("color") or "#000000"), 1.0], device=self.device).view(4, 1, 1)
            return torch.where(bar.unsqueeze(0), col.expand_as(img), img)
        if kind == "look":
            amount = num("amount") / 100
            return self._look(img, int(round(num("style") or 1)), amount) if amount > 0 else img
        if kind in ("posterize", "invert"):
            amount = num("amount") / 100
            if amount <= 0:
                return img
            s = torch.where(a > 0, rgb / a.clamp(min=1e-6), torch.zeros_like(rgb)).clamp(0, 1)
            if kind == "posterize":
                n = max(2, int(round(num("levels") or 5))) - 1
                r = torch.floor(s * n + 0.5) / n
            else:
                r = 1 - s
            return torch.cat([(s + (r - s) * amount) * a, a], 0)
        if kind == "scanlines":
            amount = num("amount") / 100
            if amount <= 0:
                return img
            _, v = self._coords(h, w)
            spacing = max(2.0, num("size") * h / 1080.0)
            line = 0.5 + 0.5 * torch.cos(2 * math.pi * (v * h - 0.5) / spacing)
            return torch.cat([rgb * (1 - amount * 0.6 * line), a], 0)
        if kind == "glow":
            amount = num("amount") / 100
            if amount <= 0:
                return img
            th = num("threshold") / 100
            s = torch.where(a > 0, rgb / a.clamp(min=1e-6), torch.zeros_like(rgb)).clamp(0, 1)
            k = self._smooth(th, min(1.0, th + 0.2) + 1e-3, (s * self.luma).sum(0, keepdim=True))
            sigma = num("radius") / 100 * 0.05
            g = (self.blur(img * k, sigma * h, sigma * h) * amount).clamp(0, 1)
            col = torch.tensor(T.hex_to_rgb(p.get("color") or "#ffffff"), device=self.device, dtype=img.dtype).view(3, 1, 1)
            g = torch.cat([g[:3] * col, g[3:4]], 0)
            r = img + g - img * g
            return torch.cat([torch.minimum(r[:3], r[3:4]), r[3:4]], 0)
        return img

    def _look(self, img, style, amount):
        """Colour looks (mirrors effects.js uType 10): on straight colour, mixed in by amount."""
        torch = self.torch
        rgb, a = img[:3], img[3:4]
        s = torch.where(a > 0, rgb / a.clamp(min=1e-6), torch.zeros_like(rgb)).clamp(0, 1)
        lum = lambda x: (x * self.luma).sum(0, keepdim=True)
        vec = lambda *v: torch.tensor(v, device=s.device, dtype=s.dtype).view(3, 1, 1)
        l = lum(s)
        r = s
        if style == 1:
            t = self._smooth(0.15, 0.85, l)
            tint = vec(0.0, 0.45, 0.55) + (vec(1.0, 0.55, 0.25) - vec(0.0, 0.45, 0.55)) * t
            r = (s + (tint - lum(tint)) * 0.35).clamp(0, 1)
            lr = lum(r)
            r = lr + (r - lr) * 1.15
        elif style == 2:
            r = s * 0.38
            lr = lum(r)
            r = lr + (r - lr) * 0.35
            r = (r * vec(0.75, 0.9, 1.35)).clamp(0, 1) ** 1.15
        elif style == 3:
            m = torch.cat([l * 0.65, l * 1.05 + 0.03, l * 0.6], 0)
            r = s + (m - s) * 0.85
            r = (r - 0.5) * 1.2 + 0.5
        elif style == 4:
            r = torch.cat([(s * vec(0.393, 0.769, 0.189)).sum(0, keepdim=True), (s * vec(0.349, 0.686, 0.168)).sum(0, keepdim=True),
                           (s * vec(0.272, 0.534, 0.131)).sum(0, keepdim=True)], 0)
        elif style == 5:
            ov = torch.where(l >= 0.5, 1.0 - 2.0 * (1.0 - s) * (1.0 - l), 2.0 * s * l)
            lo = lum(ov)
            r = ov + (lo - ov) * 0.45
        elif style == 6:
            r = self._smooth(0.05, 0.95, l).expand_as(s)
        elif style == 7:
            r = s * vec(1.08, 1.0, 0.86) + vec(0.02, 0.01, 0.0)
        elif style == 8:
            r = s * vec(0.88, 0.98, 1.1)
        elif style == 9:
            r = s * 0.82 + 0.1
            lr = lum(r)
            r = lr + (r - lr) * 0.75
            r = r + vec(0.03, 0.01, -0.02) * l
        elif style == 10:
            r = torch.cat([self._smooth(0.0, 1.0, s[0:1]), s[1:2].clamp(min=0) ** 0.85, s[2:3] * 0.7 + 0.12], 0)
        r = r.clamp(0, 1)
        return torch.cat([(s + (r - s) * amount) * a, a], 0)
