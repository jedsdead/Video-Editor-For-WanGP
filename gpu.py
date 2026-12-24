"""The GPU the editor's own work runs on (export compositing, effects, transcription, memory checks).

NVIDIA and AMD come through torch.cuda. Intel GPUs come through torch.xpu: the Intel fork of WanGP (Wan2GP-XPU) currently
serves torch.cuda from torch.xpu, so "cuda" already reaches them, but a WanGP with native Intel support would use "xpu"
devices with torch.cuda unavailable. Asking here works either way."""


def _torch():
    import torch
    return torch


def _xpu(torch):
    xpu = getattr(torch, "xpu", None)
    try:
        return xpu if xpu is not None and xpu.is_available() else None
    except Exception:
        return None


def device():
    """"cuda", "xpu" or "cpu"."""
    torch = _torch()
    try:
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "xpu" if _xpu(torch) is not None else "cpu"


def backend(dev=None):
    """torch.cuda or torch.xpu for a GPU device, None for the CPU."""
    torch = _torch()
    kind = str(dev or device()).split(":")[0]
    if kind == "cuda":
        return torch.cuda
    if kind == "xpu":
        return _xpu(torch)
    return None


def name():
    dev = device()
    api = backend(dev)
    if api is None:
        return "CPU"
    try:
        return api.get_device_name(0)
    except Exception:
        try:
            return api.get_device_properties(0).name
        except Exception:
            return dev.upper()


def empty_cache():
    api = backend()
    if api is None:
        return
    for fn in ("empty_cache", "ipc_collect"):
        try:
            getattr(api, fn, lambda: None)()
        except Exception:
            pass


def mem_get_info():
    """(free, total) bytes of the GPU, or None."""
    api = backend()
    try:
        return tuple(api.mem_get_info()) if api is not None else None
    except Exception:
        return None


def memory_reserved():
    api = backend()
    try:
        return int(api.memory_reserved()) if api is not None else 0
    except Exception:
        return 0
