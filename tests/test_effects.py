"""Export effects: Denoise smooths noise and keeps edges (mirrors the viewer's shader, effects.js type 19)."""
import pytest

torch = pytest.importorskip("torch")
from ve import fx as FX


def test_denoise_smooths_noise_keeps_edges():
    g = torch.Generator().manual_seed(1)
    img = torch.zeros(4, 64, 64)
    img[:3, :, 32:] = 0.8                       # a hard edge
    img[:3] += torch.randn(3, 64, 64, generator=g) * 0.03
    img = img.clamp(0, 1)
    img[3] = 1
    out = FX.Effects("cpu").one(img, "denoise", {"strength": 60, "radius": 40}, 0)   # radius at 1080p: ~2.4 px here
    flat = lambda x: x[:3, :, 4:26].std().item()
    assert flat(out) < flat(img) * 0.6
    edge = (out[:3, :, 34:].mean() - out[:3, :, :30].mean()).item()
    assert edge > 0.75


def test_denoise_off_is_identity():
    img = torch.rand(4, 16, 16)
    assert FX.Effects("cpu").one(img, "denoise", {"strength": 0, "radius": 2}, 0) is img
