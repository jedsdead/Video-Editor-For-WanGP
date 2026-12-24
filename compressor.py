"""Compression engine of the editor's Compress page: ported from the Video Compressor plugin's encoder
(jedsdeadbaby, MIT), with its codec table, hardware detection and target-size search unchanged.

Uses the editor's ffmpeg / ffprobe (WanGP's own when there is one, else the system PATH).

Rate-control modes:
    target   - pick the bitrate that lands as close as possible to a file size without going
               over. Two-pass where the encoder supports it; every result is measured, and if it
               is over the limit (or well under it) the bitrate is corrected and the video is
               encoded again, up to MAX_TARGET_ENCODES times. A result over the limit is never kept.
    vbr      - average bitrate, peaks allowed
    cbr      - constant bitrate
    quality  - constant quality (CRF / CQ); size depends on the content, so it is estimated
               by encoding a few short samples
"""

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field, replace

MAX_TARGET_ENCODES = 3          # two-pass encoders: first encode plus up to two corrections
MAX_TARGET_ENCODES_SINGLE = 4   # single-pass encoders (SVT-AV1, VP9 realtime, NVENC) drift more
TARGET_SAFETY = 0.985           # aim this fraction of the budget on the first try
MUX_OVERHEAD_BYTES = 48 * 1024  # container headers / index, plus a margin
MUX_OVERHEAD_RATIO = 0.006      # per-packet container overhead
CLOSE_ENOUGH = 0.955            # a result at or above this fraction of the target is accepted
MIN_VIDEO_KBPS = 40

MB = 1_000_000
MIB = 1024 * 1024
UNITS = {"MB": MB, "MiB": MIB}

VIDEO_EXTENSIONS = (".mp4", ".mkv", ".mov", ".webm", ".avi", ".m4v")


# --------------------------------------------------------------------------- binaries

def ffmpeg_path():
    from . import media
    return media.ffmpeg_path()


def ffprobe_path():
    from . import media
    return media.ffprobe_path()


def _run(args, timeout=60):
    kwargs = {"capture_output": True, "text": True, "timeout": timeout}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.run(args, **kwargs)


# --------------------------------------------------------------------------- codecs

@dataclass(frozen=True)
class Codec:
    key: str
    label: str
    encoder: str
    containers: tuple
    two_pass: str            # "ffmpeg" (-pass), "x265" (-x265-params pass=), "" (none)
    modes: tuple             # supported rate-control modes
    quality_range: tuple     # (min, max, default) for constant quality
    presets: tuple           # (choices, default)
    hardware: bool = False
    quality_higher_better: bool = False

    @property
    def family(self):
        """Encoder family, which decides the ffmpeg options: x264, x265, svtav1, vpx, nvenc, amf, qsv, vaapi, videotoolbox."""
        for suffix in ("nvenc", "amf", "qsv", "vaapi", "videotoolbox"):
            if self.encoder.endswith("_" + suffix):
                return suffix
        return {"libx264": "x264", "libx265": "x265", "libsvtav1": "svtav1", "libvpx-vp9": "vpx"}.get(self.encoder, self.encoder)


_SW_PRESETS = (("ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"), "medium")
_NV_PRESETS = (("p1", "p2", "p3", "p4", "p5", "p6", "p7"), "p5")
_AMF_PRESETS = (("speed", "balanced", "quality"), "quality")
_QSV_PRESETS = (("veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"), "medium")
_VAAPI_PRESETS = (("default",), "default")
_VT_PRESETS = (("quality", "speed"), "quality")
_ALL = ("target", "vbr", "cbr", "quality")
_MP4 = ("mp4", "mkv", "mov")
_AV1 = ("mp4", "mkv", "webm")

CODECS = (
    # Software (CPU): available everywhere
    Codec("h264", "H.264 (x264) - plays everywhere", "libx264", _MP4, "ffmpeg", _ALL, (0, 51, 20), _SW_PRESETS),
    Codec("hevc", "H.265 / HEVC (x265) - smaller files", "libx265", _MP4, "x265", _ALL, (0, 51, 24), _SW_PRESETS),
    Codec("av1", "AV1 (SVT-AV1) - smallest files", "libsvtav1", _AV1, "", ("target", "vbr", "quality"), (0, 63, 32),
          (tuple(str(p) for p in range(0, 14)), "8")),
    Codec("vp9", "VP9 (libvpx) - for WebM", "libvpx-vp9", ("webm", "mkv"), "ffmpeg", _ALL, (0, 63, 32),
          (("realtime", "good", "best"), "good")),
    # NVIDIA (Windows, Linux)
    Codec("h264_nvenc", "H.264 NVENC (NVIDIA GPU) - fast", "h264_nvenc", _MP4, "", _ALL, (0, 51, 23), _NV_PRESETS, True),
    Codec("hevc_nvenc", "HEVC NVENC (NVIDIA GPU) - fast, smaller", "hevc_nvenc", _MP4, "", _ALL, (0, 51, 26), _NV_PRESETS, True),
    Codec("av1_nvenc", "AV1 NVENC (NVIDIA RTX 40/50) - fast, smallest", "av1_nvenc", _AV1, "", _ALL, (0, 51, 30), _NV_PRESETS, True),
    # AMD (Windows; Linux with AMD's AMF driver)
    Codec("h264_amf", "H.264 AMF (AMD GPU) - fast", "h264_amf", _MP4, "", _ALL, (0, 51, 23), _AMF_PRESETS, True),
    Codec("hevc_amf", "HEVC AMF (AMD GPU) - fast, smaller", "hevc_amf", _MP4, "", _ALL, (0, 51, 26), _AMF_PRESETS, True),
    Codec("av1_amf", "AV1 AMF (AMD RX 7000/9000) - fast, smallest", "av1_amf", _AV1, "", _ALL, (0, 255, 120), _AMF_PRESETS, True),
    # Intel Quick Sync (Windows, Linux)
    Codec("h264_qsv", "H.264 Quick Sync (Intel GPU) - fast", "h264_qsv", _MP4, "", _ALL, (1, 51, 23), _QSV_PRESETS, True),
    Codec("hevc_qsv", "HEVC Quick Sync (Intel GPU) - fast, smaller", "hevc_qsv", _MP4, "", _ALL, (1, 51, 25), _QSV_PRESETS, True),
    Codec("av1_qsv", "AV1 Quick Sync (Intel Arc / Core Ultra) - fast, smallest", "av1_qsv", _AV1, "", _ALL, (1, 51, 28), _QSV_PRESETS, True),
    # VAAPI (Linux: AMD and Intel GPUs)
    Codec("h264_vaapi", "H.264 VAAPI (AMD / Intel GPU, Linux) - fast", "h264_vaapi", _MP4, "", _ALL, (0, 52, 24), _VAAPI_PRESETS, True),
    Codec("hevc_vaapi", "HEVC VAAPI (AMD / Intel GPU, Linux) - fast, smaller", "hevc_vaapi", _MP4, "", _ALL, (0, 52, 26), _VAAPI_PRESETS, True),
    Codec("av1_vaapi", "AV1 VAAPI (AMD / Intel GPU, Linux) - fast, smallest", "av1_vaapi", _AV1, "", ("target", "vbr", "cbr"),
          (0, 0, 0), _VAAPI_PRESETS, True),
    # Apple VideoToolbox (macOS). Constant quality needs Apple Silicon and is checked at startup.
    Codec("h264_videotoolbox", "H.264 VideoToolbox (Apple) - fast", "h264_videotoolbox", _MP4, "", ("target", "vbr", "quality"),
          (1, 100, 65), _VT_PRESETS, True, True),
    Codec("hevc_videotoolbox", "HEVC VideoToolbox (Apple) - fast, smaller", "hevc_videotoolbox", _MP4, "", ("target", "vbr", "quality"),
          (1, 100, 60), _VT_PRESETS, True, True),
)
CODECS_BY_KEY = {codec.key: codec for codec in CODECS}

MODE_LABELS = {
    "target": "Target file size",
    "vbr": "Variable bitrate (average)",
    "cbr": "Constant bitrate",
    "quality": "Constant quality (CRF / CQ)",
}

_encoder_cache = {}
_detected = {}   # key -> Codec as detected on this machine (modes may be reduced)


def get_codec(key):
    """The codec definition for this machine: detected capabilities if known, else the static table."""
    return _detected.get(key) or CODECS_BY_KEY.get(key) or CODECS[0]


def available_codecs():
    """Codecs that actually work here. ffmpeg lists hardware encoders whether or not the machine has the
    matching GPU and driver, so each hardware encoder is test-run on a few frames with the same options a
    real encode uses, and only the ones that succeed are offered."""
    key = ffmpeg_path()
    if key in _encoder_cache:
        return _encoder_cache[key]
    try:
        listing = _run([key, "-hide_banner", "-encoders"]).stdout
    except Exception:
        listing = ""
    found = []
    for codec in CODECS:
        if not re.search(rf"\s{re.escape(codec.encoder)}\s", listing):
            continue
        if codec.hardware:
            works = False
            for node in hw_device_candidates(codec.family):     # the first device it works on (several GPUs, Linux)
                _hw_node[codec.encoder] = node
                try:
                    works = _test_encode(codec, "vbr")
                except Exception:
                    works = False
                if works:
                    break
            if not works:
                _hw_node.pop(codec.encoder, None)
                continue
            if "quality" in codec.modes and codec.family in ("videotoolbox", "qsv") and not _safe_test(codec, "quality"):
                # VideoToolbox constant quality is Apple Silicon only; some Quick Sync drivers lack ICQ.
                codec = replace(codec, modes=tuple(m for m in codec.modes if m != "quality"))
        found.append(codec)
    _encoder_cache[key] = found
    _detected.clear()
    _detected.update({codec.key: codec for codec in found})
    return found


_hw_node = {}        # encoder -> the render device it was found working on (VAAPI / Quick Sync on Linux)


def hw_device_candidates(family):
    from . import media
    return media.hw_device_candidates(family)


def hw_device_args(family, node):
    from . import media
    return media.hw_device_args(family, node)


def _safe_test(codec, mode):
    try:
        return _test_encode(codec, mode)
    except Exception:
        return False


def _test_encode(codec, mode):
    """Encode a few frames of a test pattern with this codec's real options; True if it works."""
    settings = EncodeSettings(codec=codec.key, container=codec.containers[0], mode=mode, bitrate_kbps=1000,
                              quality=codec.quality_range[2], preset=codec.presets[1])
    probe_source = SourceInfo(path="", size_bytes=0, duration=0.25, width=256, height=256, fps=24.0, video_codec="",
                              bitrate_kbps=0.0)
    args = [ffmpeg_path(), "-hide_banner", "-v", "error", *_hw_input_args(codec), "-f", "lavfi", "-i",
            "testsrc2=s=256x256:r=24:d=0.25", *_filters(probe_source, settings, codec),
            "-c:v", codec.encoder, *_preset_args(codec, codec.presets[1]),
            *_rate_args(codec, "quality" if mode == "quality" else "bitrate", kbps=1000, quality=codec.quality_range[2], cbr=mode == "cbr"),
            *_codec_extras(codec, codec.containers[0]), "-frames:v", "4", "-f", "null", "-"]
    try:
        return _run(args, timeout=45).returncode == 0
    except Exception:
        return False


def _encoder_supports(encoder, option):
    key = (ffmpeg_path(), encoder, option)
    if key not in _encoder_cache:
        try:
            _encoder_cache[key] = option in _run([ffmpeg_path(), "-hide_banner", "-h", f"encoder={encoder}"]).stdout
        except Exception:
            _encoder_cache[key] = False
    return _encoder_cache[key]


# --------------------------------------------------------------------------- probing

@dataclass
class SourceInfo:
    path: str
    size_bytes: int
    duration: float
    width: int
    height: int
    fps: float
    video_codec: str
    bitrate_kbps: float
    audio_codec: str = ""
    audio_kbps: float = 0.0
    audio_channels: int = 0
    has_audio: bool = False

    def summary(self):
        audio = (f"{self.audio_codec}, {self.audio_kbps:.0f} kbps" if self.has_audio else "none")
        return (f"{self.width}x{self.height}, {self.fps:.3g} fps, {self.duration:.2f} s, {self.video_codec}, "
                f"{format_size(self.size_bytes)}, {self.bitrate_kbps:.0f} kbps total; audio: {audio}")


def _fraction(value):
    try:
        if "/" in str(value):
            num, den = str(value).split("/", 1)
            return float(num) / float(den) if float(den) else 0.0
        return float(value)
    except Exception:
        return 0.0


def probe(path):
    path = os.path.abspath(path)
    result = _run([ffprobe_path(), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path])
    if result.returncode != 0:
        raise ValueError(f"ffprobe could not read the file: {result.stderr.strip()[:300]}")
    data = json.loads(result.stdout or "{}")
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")), None)
    if video is None:
        raise ValueError("no video stream found")
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = data.get("format", {})
    size = int(fmt.get("size") or os.path.getsize(path))
    duration = float(fmt.get("duration") or video.get("duration") or 0.0)
    if duration <= 0:
        raise ValueError("could not determine the video duration")
    width, height = int(video.get("width") or 0), int(video.get("height") or 0)
    rotation = 0
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            rotation = abs(int(float(side["rotation"]))) % 180
    if rotation == 90:
        width, height = height, width
    fps = _fraction(video.get("avg_frame_rate")) or _fraction(video.get("r_frame_rate")) or 24.0
    info = SourceInfo(path=path, size_bytes=size, duration=duration, width=width, height=height, fps=fps,
                      video_codec=video.get("codec_name", "?"), bitrate_kbps=size * 8 / duration / 1000)
    if audio is not None:
        info.has_audio = True
        info.audio_codec = audio.get("codec_name", "?")
        info.audio_channels = int(audio.get("channels") or 2)
        info.audio_kbps = float(audio.get("bit_rate") or 0) / 1000 or 128.0
    return info


# --------------------------------------------------------------------------- settings

@dataclass
class EncodeSettings:
    codec: str = "h264"
    container: str = "mp4"
    mode: str = "target"
    target_size: float = 50.0
    target_unit: str = "MB"
    bitrate_kbps: float = 4000.0
    quality: int = 20
    preset: str = "medium"
    resolution: int = 0          # 0 = original; otherwise the short side in pixels
    fps: float = 0.0             # 0 = original
    audio: str = "aac_128"       # "copy", "none", "aac_96", "aac_128", "aac_192", "aac_256"
    keep_metadata: bool = True

    @property
    def codec_def(self):
        return get_codec(self.codec)

    def target_bytes(self):
        return int(float(self.target_size) * UNITS.get(self.target_unit, MB))


def output_dimensions(source, settings):
    """Even output size, aspect kept, never upscaled."""
    width, height = source.width, source.height
    short = min(width, height)
    if settings.resolution and settings.resolution < short:
        scale = settings.resolution / short
        width, height = width * scale, height * scale
    return max(2, int(round(width / 2)) * 2), max(2, int(round(height / 2)) * 2)


def output_fps(source, settings):
    return settings.fps if settings.fps and settings.fps < source.fps - 0.01 else source.fps


def _audio_plan(source, settings):
    """(ffmpeg args, kbps budgeted for audio, note)."""
    if not source.has_audio or settings.audio == "none":
        return ["-an"], 0.0, ""
    webm = settings.container == "webm"
    if settings.audio == "copy":
        codec = source.audio_codec
        if webm and codec not in ("opus", "vorbis"):
            return ["-c:a", "libopus", "-b:a", "128k"], 128.0, f"WebM cannot hold {codec} audio; using Opus 128 kbps"
        if settings.container == "mov" and codec not in ("aac", "alac", "mp3") and not codec.startswith("pcm_"):
            return ["-c:a", "aac", "-b:a", "192k"], 192.0, f"MOV cannot hold {codec} audio; using AAC 192 kbps"
        if settings.container == "mp4" and codec.startswith("pcm_"):
            return ["-c:a", "aac", "-b:a", "192k"], 192.0, "MP4 cannot hold uncompressed audio; using AAC 192 kbps"
        return ["-c:a", "copy"], source.audio_kbps, ""
    kbps = float(settings.audio.split("_", 1)[1])
    if webm:
        return ["-c:a", "libopus", "-b:a", f"{kbps:g}k"], kbps, "WebM uses Opus audio"
    return ["-c:a", "aac", "-b:a", f"{kbps:g}k"], kbps, ""


def _hw_input_args(codec):
    """Options that must come before -i (VAAPI needs its render device)."""
    return hw_device_args(codec.family, _hw_node.get(codec.encoder))


def _filters(source, settings, codec=None):
    codec = codec or settings.codec_def
    filters = []
    width, height = output_dimensions(source, settings)
    if (width, height) != (source.width, source.height):
        filters.append(f"scale={width}:{height}:flags=lanczos")
    fps = output_fps(source, settings)
    if abs(fps - source.fps) > 0.01:
        filters.append(f"fps={fps:g}")
    if codec.family == "vaapi":
        filters.append("format=nv12,hwupload")  # VAAPI encoders take frames in GPU memory
    return ["-vf", ",".join(filters)] if filters else []


def _rate_args(codec, mode, kbps=None, quality=None, cbr=False):
    """Encoder rate-control arguments for one encode. mode: "quality" or "bitrate"."""
    family = codec.family
    if mode == "quality":
        q = str(int(quality))
        if family in ("x264", "x265", "svtav1"):
            return ["-crf", q]
        if family == "vpx":
            return ["-crf", q, "-b:v", "0"]
        if family == "nvenc":
            return ["-rc", "vbr", "-cq", q, "-b:v", "0"]
        if family == "amf":
            return ["-rc", "cqp", "-qp_i", q, "-qp_p", q]
        if family == "qsv":
            return ["-global_quality", q]                 # ICQ
        if family == "vaapi":
            return ["-rc_mode", "CQP", "-qp", q]
        if family == "videotoolbox":
            return ["-q:v", q]                            # 1-100, higher is better
        raise ValueError(f"constant quality is not supported for {codec.encoder}")
    rate = f"{int(round(kbps))}k"
    peak = f"{int(round(kbps * 1.5))}k"
    buffer = f"{int(round(kbps * 2))}k"
    if cbr:
        if family == "nvenc":
            return ["-rc", "cbr", "-b:v", rate, "-maxrate", rate, "-bufsize", rate]
        if family == "amf":
            return ["-rc", "cbr", "-b:v", rate, "-maxrate", rate, "-bufsize", rate]
        if family == "qsv":
            return ["-b:v", rate, "-maxrate", rate, "-bufsize", buffer]   # maxrate == bitrate selects CBR
        if family == "vaapi":
            return ["-rc_mode", "CBR", "-b:v", rate, "-maxrate", rate]
        if family == "vpx":
            return ["-b:v", rate, "-minrate", rate, "-maxrate", rate]
        return ["-b:v", rate, "-minrate", rate, "-maxrate", rate, "-bufsize", rate]
    if family == "nvenc":
        args = ["-rc", "vbr", "-b:v", rate, "-maxrate", peak, "-bufsize", buffer]
        if _encoder_supports(codec.encoder, "multipass"):
            args += ["-multipass", "fullres"]
        return args
    if family == "amf":
        return ["-rc", "vbr_peak", "-b:v", rate, "-maxrate", peak, "-bufsize", buffer]
    if family == "qsv":
        return ["-b:v", rate, "-maxrate", peak, "-bufsize", buffer]       # maxrate > bitrate selects VBR
    if family == "vaapi":
        return ["-rc_mode", "VBR", "-b:v", rate, "-maxrate", peak]
    return ["-b:v", rate]


def _preset_args(codec, preset):
    family = codec.family
    if family in ("x264", "x265"):
        return ["-preset", preset]
    if family == "svtav1":
        return ["-preset", str(preset)]
    if family == "vpx":
        cpu = {"realtime": "8", "good": "2", "best": "0"}.get(preset, "2")
        deadline = "realtime" if preset == "realtime" else ("best" if preset == "best" else "good")
        return ["-deadline", deadline, "-cpu-used", cpu, "-row-mt", "1"]
    if family == "nvenc":
        return ["-preset", preset, "-tune", "hq"]
    if family == "amf":
        return ["-quality", preset]
    if family == "qsv":
        return ["-preset", preset]
    if family == "videotoolbox" and _encoder_supports(codec.encoder, "prio_speed"):
        return ["-prio_speed", "1" if preset == "speed" else "0"]
    return []


def _codec_extras(codec, container):
    family = codec.family
    extras = []
    if family in ("qsv", "amf"):
        extras += ["-pix_fmt", "nv12"]
    elif family != "vaapi":  # VAAPI frames are already uploaded as nv12 by the filter chain
        extras += ["-pix_fmt", "yuv420p"]
    if codec.encoder.startswith("hevc") or codec.encoder == "libx265":
        if container in ("mp4", "mov"):
            extras += ["-tag:v", "hvc1"]  # lets QuickTime / Apple devices play HEVC
    if family == "x265":
        extras += ["-x265-params", "log-level=error"]
    return extras


def _container_args(container, keep_metadata):
    args = ["-map_metadata", "0" if keep_metadata else "-1"]
    if container in ("mp4", "mov"):
        args += ["-movflags", "+faststart"]
    return args


# --------------------------------------------------------------------------- estimates

@dataclass
class Plan:
    video_kbps: float = 0.0
    audio_kbps: float = 0.0
    estimate_bytes: int = 0
    width: int = 0
    height: int = 0
    fps: float = 0.0
    bits_per_pixel: float = 0.0
    notes: list = field(default_factory=list)
    error: str = ""

    def quality_hint(self):
        bpp = self.bits_per_pixel
        if bpp <= 0:
            return ""
        if bpp < 0.02:
            return "very low quality expected (heavy blocking)"
        if bpp < 0.05:
            return "low quality expected (visible artefacts)"
        if bpp < 0.1:
            return "fair quality"
        if bpp < 0.2:
            return "good quality"
        return "high quality (you could aim smaller)"


def _overhead_bytes(total_payload_bytes):
    return MUX_OVERHEAD_BYTES + total_payload_bytes * MUX_OVERHEAD_RATIO


def plan(source, settings):
    """Bitrates and an estimated size, without encoding anything (quality mode: no size estimate)."""
    width, height = output_dimensions(source, settings)
    fps = output_fps(source, settings)
    _, audio_kbps, audio_note = _audio_plan(source, settings)
    result = Plan(audio_kbps=audio_kbps, width=width, height=height, fps=fps)
    if audio_note:
        result.notes.append(audio_note)
    duration = source.duration
    codec = settings.codec_def
    if settings.mode not in codec.modes:
        result.error = f"{MODE_LABELS[settings.mode]} is not available for {codec.label.split(' - ')[0]}"
        return result
    if settings.mode == "target":
        budget = settings.target_bytes()
        audio_bytes = audio_kbps * 1000 / 8 * duration
        video_bytes = (budget * TARGET_SAFETY - MUX_OVERHEAD_BYTES) / (1 + MUX_OVERHEAD_RATIO) - audio_bytes
        result.video_kbps = video_bytes * 8 / duration / 1000
        if result.video_kbps < MIN_VIDEO_KBPS:
            needed = (MIN_VIDEO_KBPS * 1000 / 8 * duration + audio_bytes) * (1 + MUX_OVERHEAD_RATIO) + MUX_OVERHEAD_BYTES
            result.error = (f"{format_size(budget, settings.target_unit)} is too small for {duration:.1f} s of video"
                            + (" with this audio" if audio_bytes else "")
                            + f"; the smallest workable target is about {format_size(needed / TARGET_SAFETY, settings.target_unit)}."
                            + (" Removing the audio or lowering its bitrate frees space." if audio_bytes else ""))
            return result
        result.estimate_bytes = budget
    elif settings.mode in ("vbr", "cbr"):
        result.video_kbps = float(settings.bitrate_kbps)
        payload = (result.video_kbps + audio_kbps) * 1000 / 8 * duration
        result.estimate_bytes = int(payload + _overhead_bytes(payload))
    if result.video_kbps > 0:
        result.bits_per_pixel = result.video_kbps * 1000 / (width * height * fps)
        if settings.mode == "target" and result.video_kbps * 1000 / 8 * duration > source.size_bytes * 1.2 and settings.resolution == 0:
            result.notes.append("the target is larger than the original; the result will not look better than the source")
    return result


def estimate_quality_size(source, settings, samples=4, sample_seconds=1.5, cancel=None):
    """Estimate the size of a constant-quality encode by encoding short samples."""
    codec = settings.codec_def
    duration = source.duration
    if duration <= samples * sample_seconds * 1.5:
        starts, seg = [0.0], duration
    else:
        seg = sample_seconds
        starts = [duration * (i + 0.5) / samples - seg / 2 for i in range(samples)]
    total_bytes, total_seconds = 0, 0.0
    with tempfile.TemporaryDirectory(prefix="wgp_vc_") as tmp:
        for index, start in enumerate(starts):
            if cancel is not None and cancel.is_set():
                raise EncodeCancelled()
            out = os.path.join(tmp, f"sample{index}.mkv")
            args = [ffmpeg_path(), "-hide_banner", "-v", "error", "-y", *_hw_input_args(codec), "-ss", f"{max(0.0, start):.3f}",
                    "-t", f"{seg:.3f}", "-i", source.path, "-map", "0:v:0", *_filters(source, settings), "-c:v", codec.encoder,
                    *_preset_args(codec, settings.preset), *_rate_args(codec, "quality", quality=settings.quality),
                    *_codec_extras(codec, "mkv"), "-an", out]
            result = _run(args, timeout=600)
            if result.returncode != 0 or not os.path.exists(out):
                raise RuntimeError(f"sample encode failed: {result.stderr.strip()[-400:]}")
            total_bytes += os.path.getsize(out)
            total_seconds += seg
    _, audio_kbps, _ = _audio_plan(source, settings)
    video_bytes = total_bytes / total_seconds * duration
    payload = video_bytes + audio_kbps * 1000 / 8 * duration
    return int(payload + _overhead_bytes(payload))


# --------------------------------------------------------------------------- encoding

class EncodeCancelled(Exception):
    pass


@dataclass
class EncodeResult:
    path: str
    size_bytes: int
    attempts: list          # [(video_kbps, size_bytes)]
    message: str


def _encode_once(source, settings, out_path, video_kbps, workdir, progress, label, cancel, pass_no=None, stats_ready=False):
    """Run one ffmpeg encode. pass_no: None (single pass), 1 or 2."""
    codec = settings.codec_def
    cbr = settings.mode == "cbr"
    mode = "quality" if settings.mode == "quality" else "bitrate"
    rate = _rate_args(codec, mode, kbps=video_kbps, quality=settings.quality, cbr=cbr)
    audio_args, _, _ = _audio_plan(source, settings)
    extras = _codec_extras(codec, settings.container)
    pass_args = []
    if pass_no is not None:
        if codec.two_pass == "ffmpeg":
            pass_args = ["-pass", str(pass_no), "-passlogfile", "ffpass"]
        elif codec.two_pass == "x265":
            # stats path is relative to workdir: x265-params uses ':' as a separator, so no drive letters
            extras = [a if a != "log-level=error" else f"log-level=error:pass={pass_no}:stats=x265pass.log" for a in extras]
    args = [ffmpeg_path(), "-hide_banner", "-nostdin", "-y", *_hw_input_args(codec), "-i", source.path, "-map", "0:v:0"]
    if pass_no == 1:
        args += [*_filters(source, settings), "-c:v", codec.encoder, *_preset_args(codec, settings.preset), *rate, *extras,
                 *pass_args, "-an", "-f", "null", os.devnull]
    else:
        if source.has_audio and "-an" not in audio_args:
            args += ["-map", "0:a:0?"]
        args += [*_filters(source, settings), "-c:v", codec.encoder, *_preset_args(codec, settings.preset), *rate, *extras,
                 *pass_args, *audio_args, *_container_args(settings.container, settings.keep_metadata), out_path]
    args[1:1] = ["-progress", "pipe:1", "-nostats", "-v", "error"]
    _run_with_progress(args, source.duration, workdir, progress, label, cancel)


def _run_with_progress(args, duration, workdir, progress, label, cancel):
    kwargs = {"stdout": subprocess.PIPE, "stderr": subprocess.PIPE, "text": True, "cwd": workdir, "bufsize": 1}
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    process = subprocess.Popen(args, **kwargs)
    stderr_lines = []
    reader = threading.Thread(target=lambda: stderr_lines.extend(process.stderr), daemon=True)
    reader.start()
    try:
        for line in process.stdout:
            if cancel is not None and cancel.is_set():
                process.kill()
                raise EncodeCancelled()
            if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                try:
                    seconds = int(line.split("=", 1)[1]) / 1_000_000
                except ValueError:
                    continue
                if progress is not None and duration > 0:
                    progress(label, min(1.0, max(0.0, seconds / duration)))
        process.wait()
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    reader.join(timeout=2)
    if cancel is not None and cancel.is_set():
        raise EncodeCancelled()
    if process.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + "".join(stderr_lines).strip()[-600:])
    if progress is not None:
        progress(label, 1.0)


def uses_two_pass(settings):
    codec = settings.codec_def
    if not codec.two_pass:
        return False
    if codec.encoder == "libvpx-vp9" and settings.preset == "realtime":
        return False  # libvpx cannot run a two-pass encode at the realtime deadline
    return True


def unique_output_path(folder, source, settings, plan_result):
    stem = os.path.splitext(os.path.basename(source.path))[0]
    stem = _fit(re.sub(r"[^\w\-. \[\]()]+", "_", stem)[:80].strip()) or "video"
    width, height = plan_result.width, plan_result.height
    tag = {"target": f"{settings.target_size:g}{settings.target_unit}", "vbr": f"{settings.bitrate_kbps:g}k",
           "cbr": f"{settings.bitrate_kbps:g}kcbr", "quality": f"q{settings.quality}"}[settings.mode]
    base = f"{stem}_{settings.codec}_{width}x{height}_{tag}"
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"{base}.{settings.container}")
    counter = 2
    while os.path.exists(path):
        path = os.path.join(folder, f"{base}_{counter}.{settings.container}")
        counter += 1
    return path


def _next_bitrate(attempts, target, audio_bytes):
    """Video bitrate for the next target-size attempt, from the (kbps, size) results so far.

    With a result on each side of the target, interpolate between the closest pair (the
    bitrate-to-size curve is close to linear over a short span). Otherwise scale the last
    bitrate by how far its video payload missed, with a margin that keeps the next try under.
    """
    aim = target * TARGET_SAFETY
    under = [a for a in attempts if a[1] <= target]
    over = [a for a in attempts if a[1] > target]
    if under and over:
        k_lo, s_lo = max(under, key=lambda a: a[1])
        k_hi, s_hi = min(over, key=lambda a: a[1])
        if s_hi > s_lo and k_hi != k_lo:
            kbps = k_lo + (aim - s_lo) * (k_hi - k_lo) / (s_hi - s_lo)
            return max(MIN_VIDEO_KBPS, min(kbps, k_hi * 0.995))
    kbps, size = attempts[-1]
    video_actual = max(1.0, size - audio_bytes - _overhead_bytes(size))
    video_wanted = (aim - audio_bytes) / (1 + MUX_OVERHEAD_RATIO) - MUX_OVERHEAD_BYTES
    factor = video_wanted / video_actual * (0.97 if size > target else 0.99)
    if over and kbps * factor >= min(k for k, _ in over):
        factor = min(k for k, _ in over) * 0.97 / kbps
    return max(MIN_VIDEO_KBPS, kbps * factor)


def encode(source, settings, out_path, progress=None, cancel=None):
    """Encode; for target mode, guarantee the result is not larger than the target."""
    codec = settings.codec_def
    out_path = os.path.abspath(out_path)
    plan_result = plan(source, settings)
    if plan_result.error:
        raise ValueError(plan_result.error)
    with tempfile.TemporaryDirectory(prefix="wgp_vc_") as workdir:
        if settings.mode != "target":
            two = uses_two_pass(settings) and settings.mode == "vbr"
            if two:
                _encode_once(source, settings, out_path, plan_result.video_kbps, workdir, progress, "Pass 1/2", cancel, pass_no=1)
                _encode_once(source, settings, out_path, plan_result.video_kbps, workdir, progress, "Pass 2/2", cancel, pass_no=2)
            else:
                _encode_once(source, settings, out_path, plan_result.video_kbps, workdir, progress, "Encoding", cancel)
            size = os.path.getsize(out_path)
            return EncodeResult(out_path, size, [(plan_result.video_kbps, size)], f"Done: {format_size(size)}.")

        target = settings.target_bytes()
        audio_bytes = plan_result.audio_kbps * 1000 / 8 * source.duration
        kbps = plan_result.video_kbps
        attempts, best = [], None
        two = uses_two_pass(settings)
        candidate = os.path.join(workdir, f"attempt.{settings.container}")
        for attempt in range(1, (MAX_TARGET_ENCODES if two else MAX_TARGET_ENCODES_SINGLE) + 1):
            label = f"Attempt {attempt}" if attempt > 1 else "Encoding"
            if two:
                if attempt == 1:
                    _encode_once(source, settings, candidate, kbps, workdir, progress, "Analysis pass", cancel, pass_no=1)
                _encode_once(source, settings, candidate, kbps, workdir, progress, label, cancel, pass_no=2)
            else:
                _encode_once(source, settings, candidate, kbps, workdir, progress, label, cancel)
            size = os.path.getsize(candidate)
            attempts.append((kbps, size))
            if size <= target and (best is None or size > best[1]):
                if os.path.exists(out_path):
                    os.remove(out_path)
                shutil.move(candidate, out_path)
                best = (kbps, size)
            if best is not None and best[1] >= target * CLOSE_ENOUGH:
                break
            kbps = _next_bitrate(attempts, target, audio_bytes)
        if best is None:
            raise RuntimeError(f"could not get under {format_size(target, settings.target_unit)} after {len(attempts)} attempts "
                               f"(smallest result {format_size(min(s for _, s in attempts), settings.target_unit)}); try a lower resolution or no audio")
        size = best[1]
        unit = settings.target_unit
        message = (f"{format_size(size, unit)} of {format_size(target, unit)} target ({size / target:.1%}), "
                   f"video {best[0]:.0f} kbps, {len(attempts)} encode{'s' if len(attempts) > 1 else ''}"
                   + (" + analysis pass" if two else "") + ".")
        return EncodeResult(out_path, size, attempts, message)


def compressed_videos(folder):
    """[(path, size)] of the video files directly in the compressed folder (not in its subfolders)."""
    if not folder or not os.path.isdir(folder):
        return []
    found = []
    for entry in os.scandir(folder):
        try:
            if entry.is_file() and entry.name.lower().endswith(VIDEO_EXTENSIONS):
                found.append((entry.path, entry.stat().st_size))
        except OSError:
            pass
    return sorted(found)


def folder_size(folder):
    """Total size in bytes of everything in folder, subfolders included (0 if it doesn't exist)."""
    total = 0
    if not folder or not os.path.isdir(folder):
        return 0
    for root, _, names in os.walk(folder):
        for name in names:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


def delete_files(paths):
    """Delete the given files permanently. Returns (files removed, bytes freed, files that could not be removed)."""
    count = freed = failed = 0
    for path in paths:
        try:
            size = os.path.getsize(path)
            os.remove(path)
            count += 1
            freed += size
        except FileNotFoundError:
            pass
        except OSError:
            failed += 1
    return count, freed, failed


def copy_to_folder(path, folder):
    """Copy a finished file to another folder (created if missing); never overwrites. Returns the new path."""
    folder = os.path.expandvars(os.path.expanduser(str(folder or "").strip().strip('"').strip("'")))
    if not folder:
        raise ValueError("enter a folder to copy to")
    if not os.path.isabs(folder):
        raise ValueError("use a full folder path, for example D:\\Videos")
    if not path or not os.path.isfile(path):
        raise ValueError("there is no compressed file to copy yet")
    if os.path.normcase(os.path.abspath(folder)) == os.path.normcase(os.path.dirname(os.path.abspath(path))):
        raise ValueError("that is the folder the file is already in")
    os.makedirs(folder, exist_ok=True)
    stem, ext = os.path.splitext(os.path.basename(path))
    target = os.path.join(folder, stem + ext)
    counter = 2
    while os.path.exists(target):
        target = os.path.join(folder, f"{stem}_{counter}{ext}")
        counter += 1
    shutil.copy2(path, target + ".part")
    os.replace(target + ".part", target)
    return target


# --------------------------------------------------------------------------- helpers

def format_size(num_bytes, unit="MB"):
    num_bytes = float(num_bytes)
    if unit == "MiB":
        return f"{num_bytes / MIB:.2f} MiB" if num_bytes >= MIB else f"{num_bytes / 1024:.0f} KiB"
    if num_bytes >= MB:
        return f"{num_bytes / MB:.2f} MB"
    return f"{num_bytes / 1000:.0f} KB"


# --------------------------------------------------------------------------- audio and images (the Compress page)

AUDIO_FORMATS = {
    # key: (label, extension, encoder args (bitrate filled in), lossless, (min kbps, max kbps))
    "mp3": ("MP3 (plays everywhere)", ".mp3", ["-c:a", "libmp3lame"], False, (32, 320)),
    "aac": ("AAC (M4A)", ".m4a", ["-c:a", "aac"], False, (32, 512)),
    "opus": ("Opus (smallest for its quality)", ".opus", ["-c:a", "libopus", "-vbr", "on"], False, (12, 510)),
    "flac": ("FLAC (lossless)", ".flac", ["-c:a", "flac", "-compression_level", "8"], True, (0, 0)),
    "wav": ("WAV (uncompressed, 16-bit)", ".wav", ["-c:a", "pcm_s16le"], True, (0, 0)),
    "wav24": ("WAV (uncompressed, 24-bit)", ".wav", ["-c:a", "pcm_s24le"], True, (0, 0)),
}


@dataclass
class AudioSettings:
    format: str = "mp3"
    mode: str = "target"              # "target" (file size) or "bitrate"
    target_size: float = 5.0
    target_unit: str = "MB"
    bitrate_kbps: float = 192.0
    channels: int = 0                 # 0 = as it is, 1 = mono, 2 = stereo
    sample_rate: int = 0              # 0 = as it is
    keep_metadata: bool = True


def probe_audio(path):
    """(duration, channels, sample rate, codec, size) of a file's sound (a video's too)."""
    result = _run([ffprobe_path(), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-select_streams", "a:0", path])
    data = json.loads(result.stdout or "{}")
    streams = data.get("streams") or []
    if result.returncode != 0 or not streams:
        raise ValueError("no sound found in that file")
    a, fmt = streams[0], data.get("format") or {}
    duration = float(fmt.get("duration") or a.get("duration") or 0)
    if duration <= 0:
        raise ValueError("could not determine the length of the sound")
    return {"duration": duration, "channels": int(a.get("channels") or 2), "sample_rate": int(a.get("sample_rate") or 48000),
            "codec": a.get("codec_name", "?"), "size": int(fmt.get("size") or os.path.getsize(path)),
            "kbps": float(a.get("bit_rate") or fmt.get("bit_rate") or 0) / 1000}


def audio_plan(info, settings):
    label, ext, args, lossless, (lo, hi) = AUDIO_FORMATS.get(settings.format, AUDIO_FORMATS["mp3"])
    out = {"format": settings.format, "ext": ext, "kbps": 0.0, "estimate": 0, "error": "", "notes": []}
    if lossless:
        if settings.format.startswith("wav"):
            rate = settings.sample_rate or info.get("sample_rate") or 48000
            channels = settings.channels or info.get("channels") or 2
            out["estimate"] = int(info["duration"] * rate * channels * (3 if settings.format == "wav24" else 2) + 1024)
            out["notes"].append("uncompressed: for editing or other programs rather than a small file")
        else:
            out["notes"].append("lossless: the size depends on the sound (about half of WAV)")
        return out
    if settings.mode == "target":
        budget = float(settings.target_size) * UNITS.get(settings.target_unit, MB)
        kbps = (budget * TARGET_SAFETY - 16 * 1024) * 8 / info["duration"] / 1000 / (1 + MUX_OVERHEAD_RATIO)
        if kbps < lo:
            out["error"] = f"{format_size(budget, settings.target_unit)} is too small for {info['duration']:.1f} s of sound in {label.split(' (')[0]} (it needs at least {lo} kbps)"
            return out
        if kbps > hi:
            out["notes"].append(f"{label.split(' (')[0]} tops out at {hi} kbps: the file will be smaller than the target")
            kbps = hi
        lossy = info.get("codec") not in ("pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le", "flac", "alac", "wavpack")
        if lossy and info.get("kbps") and kbps > info["kbps"] * 1.02:
            # more bits than the original has only makes a bigger file that sounds the same
            kbps = max(lo, info["kbps"])
            out["notes"].append(f"the original is only {info['kbps']:.0f} kbps: aiming for that rather than the whole target")
        out["kbps"], out["estimate"] = kbps, int(min(budget, kbps * 1000 / 8 * info["duration"] * (1 + MUX_OVERHEAD_RATIO) + 16 * 1024))
    else:
        kbps = max(lo, min(hi, float(settings.bitrate_kbps)))
        out["kbps"], out["estimate"] = kbps, int(kbps * 1000 / 8 * info["duration"] * (1 + MUX_OVERHEAD_RATIO) + 16 * 1024)
    if info.get("kbps") and out["kbps"] > info["kbps"] * 1.1 and info["codec"] not in ("pcm_s16le", "pcm_s24le", "pcm_f32le", "flac", "alac"):
        out["notes"].append("more than the original's bitrate: it won't sound better than the source")
    return out


def encode_audio(path, settings, out_path, progress=None, cancel=None):
    info = probe_audio(path)
    plan_result = audio_plan(info, settings)
    if plan_result["error"]:
        raise ValueError(plan_result["error"])
    _, ext, codec_args, lossless, _ = AUDIO_FORMATS[settings.format]
    base = [ffmpeg_path(), "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats", "-v", "error", "-i", path, "-map", "0:a:0", "-vn"]
    extra = []
    if settings.channels:
        extra += ["-ac", str(settings.channels)]
    if settings.sample_rate:
        extra += ["-ar", str(settings.sample_rate)]
    elif settings.format == "opus":
        extra += ["-ar", "48000"]
    meta = ["-map_metadata", "0" if settings.keep_metadata else "-1"]
    target = float(settings.target_size) * UNITS.get(settings.target_unit, MB) if settings.mode == "target" and not lossless else None
    kbps = plan_result["kbps"]
    with tempfile.TemporaryDirectory(prefix="wgp_vc_") as workdir:
        for attempt in range(1, 4):
            rate = [] if lossless else ["-b:a", f"{int(round(kbps))}k"]
            candidate = os.path.join(workdir, f"attempt{ext}")
            _run_with_progress(base + codec_args + rate + extra + meta + [candidate], info["duration"], workdir, progress,
                               "Encoding" if attempt == 1 else f"Attempt {attempt}", cancel)
            size = os.path.getsize(candidate)
            if target is None or size <= target:
                shutil.move(candidate, out_path)
                note = f"{format_size(size, settings.target_unit)}" + (f" of {format_size(target, settings.target_unit)} target ({size / target:.1%})" if target else "")
                return EncodeResult(out_path, size, [(kbps, size)], note + ("" if lossless else f", {kbps:.0f} kbps") + ".")
            kbps = max(AUDIO_FORMATS[settings.format][4][0], kbps * target * 0.98 / size)
        raise RuntimeError(f"could not get under {format_size(target, settings.target_unit)}: try a lower bitrate format or mono")


IMAGE_FORMATS = {
    # key: (label, extension, PIL format, quality range (lo, hi, default) or None, keeps transparency)
    "jpeg": ("JPEG (plays everywhere)", ".jpg", "JPEG", (10, 95, 85), False),
    "webp": ("WebP (smaller, keeps transparency)", ".webp", "WEBP", (10, 100, 82), True),
    "avif": ("AVIF (smallest)", ".avif", "AVIF", (10, 100, 65), True),
    "png": ("PNG (lossless)", ".png", "PNG", None, True),
}


def image_formats():
    try:
        from PIL import features
        avif = bool(features.check("avif"))
    except Exception:                                              # noqa: BLE001
        avif = False
    return {k: v for k, v in IMAGE_FORMATS.items() if k != "avif" or avif}


@dataclass
class ImageSettings:
    format: str = "jpeg"
    mode: str = "target"              # "target" (file size) or "quality"
    target_size: float = 1.0
    target_unit: str = "MB"
    quality: int = 85
    max_side: int = 0                 # 0 = as it is; otherwise the long side in pixels (never enlarged)
    colours: int = 0                  # PNG: 0 = all, else a palette of that many colours
    keep_metadata: bool = True


def _image_save(img, fmt, quality, settings, metadata, out):
    from PIL import PngImagePlugin
    label, ext, pil_format, qrange, alpha = IMAGE_FORMATS[fmt]
    kwargs = {}
    if pil_format == "JPEG":
        kwargs.update(quality=int(quality), optimize=True, progressive=True, subsampling="4:2:0" if quality < 90 else "4:4:4")
    elif pil_format == "WEBP":
        kwargs.update(quality=int(quality), method=6)
    elif pil_format == "AVIF":
        kwargs.update(quality=int(quality), speed=6)
    elif pil_format == "PNG":
        kwargs.update(optimize=True)
    if settings.keep_metadata:
        if metadata.get("exif") and pil_format in ("JPEG", "WEBP", "AVIF"):
            kwargs["exif"] = metadata["exif"]
        if pil_format == "PNG" and metadata.get("text"):
            info = PngImagePlugin.PngInfo()
            for k, v in metadata["text"].items():
                info.add_text(str(k), str(v))
            kwargs["pnginfo"] = info
        if pil_format in ("JPEG", "WEBP") and metadata.get("comment"):
            kwargs["comment"] = metadata["comment"]
    img.save(out, pil_format, **kwargs)
    return os.path.getsize(out)


def _image_prepared(path, settings):
    from PIL import Image
    img = Image.open(path)
    metadata = {"exif": img.info.get("exif"), "text": {k: v for k, v in (getattr(img, "text", None) or {}).items()}}
    # WanGP keeps an image's settings in its PNG text: carried into JPEG / WebP as a comment
    if metadata["text"] and len(metadata["text"]) == 1:
        metadata["comment"] = str(next(iter(metadata["text"].values())))[:60000]
    img.load()
    if settings.max_side and max(img.size) > settings.max_side:
        scale = settings.max_side / max(img.size)
        img = img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)
    alpha = IMAGE_FORMATS[settings.format][4]
    has_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    if has_alpha and alpha:
        img = img.convert("RGBA")
    else:
        img = img.convert("RGB")
    if settings.format == "png" and settings.colours:
        img = img.quantize(colors=max(2, min(256, int(settings.colours))), method=Image.Quantize.FASTOCTREE if img.mode == "RGBA" else Image.Quantize.MEDIANCUT)
    return img, metadata


def image_info(path):
    from PIL import Image
    with Image.open(path) as img:
        return {"width": img.width, "height": img.height, "mode": img.mode, "format": img.format or "", "size": os.path.getsize(path)}


def encode_image(path, settings, out_path, progress=None, cancel=None):
    fmt = settings.format if settings.format in image_formats() else "jpeg"
    img, metadata = _image_prepared(path, settings)
    qrange = IMAGE_FORMATS[fmt][3]
    with tempfile.TemporaryDirectory(prefix="wgp_vc_") as workdir:
        candidate = os.path.join(workdir, "attempt" + IMAGE_FORMATS[fmt][1])
        if settings.mode != "target" or qrange is None:
            q = settings.quality if qrange else 0
            size = _image_save(img, fmt, q, settings, metadata, candidate)
            target = float(settings.target_size) * UNITS.get(settings.target_unit, MB) if settings.mode == "target" else None
            if target and size > target:
                raise RuntimeError(f"PNG is {format_size(size, settings.target_unit)}, over the target: use fewer colours, a smaller size or another format")
            shutil.move(candidate, out_path)
            return EncodeResult(out_path, size, [(q, size)], f"{format_size(size, settings.target_unit)}" + (f", quality {q}" if qrange else "") + ".")
        target = float(settings.target_size) * UNITS.get(settings.target_unit, MB)
        lo, hi = qrange[0], qrange[1]
        best = None
        steps = 0
        while lo <= hi:                                            # the highest quality that fits
            if cancel is not None and cancel.is_set():
                raise EncodeCancelled()
            mid = (lo + hi) // 2
            size = _image_save(img, fmt, mid, settings, metadata, candidate)
            steps += 1
            if progress:
                progress("Finding the quality", min(0.95, steps / 7))
            if size <= target:
                best = (mid, size)
                shutil.copyfile(candidate, out_path + ".part")
                lo = mid + 1
            else:
                hi = mid - 1
        if best is None:
            raise RuntimeError(f"even at quality {qrange[0]} it's over {format_size(target, settings.target_unit)}: choose a smaller size (long side) or another format")
        os.replace(out_path + ".part", out_path)
        return EncodeResult(out_path, best[1], [best], f"{format_size(best[1], settings.target_unit)} of {format_size(target, settings.target_unit)} target ({best[1] / target:.1%}), quality {best[0]}.")


def file_kind(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".avif"):
        return "image"
    if ext in (".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma"):
        return "audio"
    return "video"



# --------------------------------------------------------------------------- the Compress page's queue

def codec_public(codec):
    return {"key": codec.key, "label": codec.label, "containers": list(codec.containers), "modes": list(codec.modes),
            "quality": list(codec.quality_range), "presets": list(codec.presets[0]), "preset": codec.presets[1],
            "hardware": codec.hardware, "qualityHigherBetter": codec.quality_higher_better}


def settings_from(values):
    """EncodeSettings from the page's settings (unknown or missing values take the codec's defaults)."""
    values = dict(values or {})
    codec = get_codec(values.get("codec") or "h264")
    container = values.get("container") if values.get("container") in codec.containers else codec.containers[0]
    mode = values.get("mode") if values.get("mode") in codec.modes else ("target" if "target" in codec.modes else codec.modes[0])
    preset = str(values.get("preset")) if str(values.get("preset")) in codec.presets[0] else codec.presets[1]
    lo, hi, default = codec.quality_range
    try:
        quality = int(values.get("quality"))
        quality = quality if lo <= quality <= hi else default
    except (TypeError, ValueError):
        quality = default
    audio = values.get("audio") if values.get("audio") in ("copy", "none", "aac_96", "aac_128", "aac_192", "aac_256", "aac_320") else "aac_128"
    return EncodeSettings(codec=codec.key, container=container, mode=mode,
                          target_size=max(0.01, float(values.get("target_size") or 50)), target_unit=values.get("target_unit") if values.get("target_unit") in UNITS else "MB",
                          bitrate_kbps=max(MIN_VIDEO_KBPS, float(values.get("bitrate_kbps") or 4000)), quality=quality, preset=preset,
                          resolution=int(values.get("resolution") or 0), fps=float(values.get("fps") or 0), audio=audio,
                          keep_metadata=bool(values.get("keep_metadata", True)))


def audio_settings_from(values):
    v = dict(values or {})
    fmt = v.get("format") if v.get("format") in AUDIO_FORMATS else "mp3"
    return AudioSettings(format=fmt, mode="bitrate" if v.get("mode") == "bitrate" else "target",
                         target_size=max(0.01, float(v.get("target_size") or 5)), target_unit=v.get("target_unit") if v.get("target_unit") in UNITS else "MB",
                         bitrate_kbps=float(v.get("bitrate_kbps") or 192), channels=int(v.get("channels") or 0) if int(v.get("channels") or 0) in (0, 1, 2) else 0,
                         sample_rate=int(v.get("sample_rate") or 0), keep_metadata=bool(v.get("keep_metadata", True)))


def image_settings_from(values):
    v = dict(values or {})
    formats = image_formats()
    fmt = v.get("format") if v.get("format") in formats else "jpeg"
    qrange = IMAGE_FORMATS[fmt][3]
    try:
        q = int(v.get("quality"))
    except (TypeError, ValueError):
        q = qrange[2] if qrange else 0
    if qrange:
        q = max(qrange[0], min(qrange[1], q))
    return ImageSettings(format=fmt, mode="quality" if v.get("mode") == "quality" else "target",
                         target_size=max(0.001, float(v.get("target_size") or 1)), target_unit=v.get("target_unit") if v.get("target_unit") in UNITS else "MB",
                         quality=q, max_side=int(v.get("max_side") or 0), colours=int(v.get("colours") or 0), keep_metadata=bool(v.get("keep_metadata", True)))


def settings_for(media, values):
    return {"video": settings_from, "audio": audio_settings_from, "image": image_settings_from}[media](values)


def plan_public(source, settings):
    result = plan(source, settings)
    return {"videoKbps": round(result.video_kbps, 1), "audioKbps": round(result.audio_kbps, 1), "estimate": result.estimate_bytes,
            "width": result.width, "height": result.height, "fps": round(result.fps, 3), "bpp": round(result.bits_per_pixel, 4),
            "hint": result.quality_hint(), "notes": list(result.notes), "error": result.error}


class CompressService:
    """The Compress page's queue: each item is a file (from the media bin or a path), or a part of the timeline that is
    rendered first (the whole timeline, a range, or chosen clips on their own) and then compressed. One at a time."""

    def __init__(self, data_root, registry, temp_dir, render_module):
        self.folder = os.path.join(data_root, "compressed")
        self.work = os.path.join(self.folder, "work")
        os.makedirs(self.work, exist_ok=True)
        self.registry, self.temp_dir, self.R = registry, temp_dir, render_module
        self.items, self.order = {}, []
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.codecs_ready = False
        self.codecs = []
        threading.Thread(target=self._detect, daemon=True, name="video_editor_compress_codecs").start()
        threading.Thread(target=self._worker, daemon=True, name="video_editor_compress").start()

    def _detect(self):
        try:
            self.codecs = available_codecs()
        except Exception as error:                                 # noqa: BLE001
            print(f"[Video Editor] compressor: no codec list ({error})")
            self.codecs = [CODECS[0]]
        self.codecs_ready = True

    def status(self):
        return {"ready": self.codecs_ready, "codecs": [codec_public(c) for c in (self.codecs or [])], "folder": self.folder,
                "modes": MODE_LABELS, "folderSize": folder_size(self.folder),
                "audioFormats": [{"key": k, "label": v[0], "lossless": v[3], "range": list(v[4])} for k, v in AUDIO_FORMATS.items()],
                "imageFormats": [{"key": k, "label": v[0], "quality": list(v[3]) if v[3] else None} for k, v in image_formats().items()]}

    # ---- items
    def public(self, item):
        keys = ("id", "name", "kind", "media", "status", "progress", "label", "message", "error", "info", "output", "size", "created", "settings", "result")
        return {k: item.get(k) for k in keys}

    def list(self):
        with self.lock:
            return [self.public(self.items[i]) for i in self.order if i in self.items]

    def add(self, source, settings):
        """source: {"kind": "file", "path"} | {"kind": "timeline" | "clip", "name", "project", "start", "end", "clips"}."""
        kind = source.get("kind")
        if kind == "file":
            path = os.path.abspath(str(source.get("path") or "").strip().strip('"'))
            if not os.path.isfile(path):
                raise ValueError(f"No such file: {path}")
            media = file_kind(path)
            name = source.get("name") or os.path.basename(path)
            if media == "image":
                im = image_info(path)
                meta = {**im, "summary": f"{im['width']}x{im['height']} {im['format']}, {format_size(im['size'])}"}
            elif media == "audio":
                au = probe_audio(path)
                meta = {**au, "summary": f"{au['duration']:.2f} s, {au['codec']}, {au['channels']} ch, {au['sample_rate']} Hz, "
                                         f"{format_size(au['size'])}" + (f", {au['kbps']:.0f} kbps" if au["kbps"] else "")}
            else:
                info = probe(path)
                meta = {"duration": info.duration, "width": info.width, "height": info.height, "fps": info.fps, "size": info.size_bytes,
                        "codec": info.video_codec, "audio": info.has_audio, "summary": info.summary()}
        elif kind in ("timeline", "clip"):
            project = source.get("project") or {}
            s = project.get("settings") or {}
            start, end = float(source.get("start") or 0), float(source.get("end") or 0)
            if end - start <= 0:
                raise ValueError("Nothing to compress: that part of the timeline is empty")
            path, name, media = None, source.get("name") or project.get("name") or "timeline", "video"
            meta = {"duration": end - start, "width": int(s.get("width") or 1920), "height": int(s.get("height") or 1080),
                    "fps": float(s.get("fps") or 24), "size": 0, "codec": "rendered first", "audio": True,
                    "summary": f"{'Clip' if kind == 'clip' else 'Timeline'}: {end - start:.2f} s at {s.get('width')}x{s.get('height')}, rendered then compressed"}
        else:
            raise ValueError("Unknown source")
        start = bool(source.pop("autostart", False)) if isinstance(source, dict) else False
        item = {"id": uuid.uuid4().hex[:10], "name": name, "kind": kind, "media": media, "path": path, "source": source if kind != "file" else None,
                "status": "queued" if start else "ready", "progress": 0.0, "label": "Waiting" if start else "Ready", "message": "", "error": None, "info": meta,
                "output": None, "size": None, "created": time.time(), "settings": dict(settings or {}), "result": None,
                "cancel": threading.Event()}
        settings_for(media, item["settings"])                    # (fails early on nonsense)
        with self.lock:
            self.items[item["id"]] = item
            self.order.append(item["id"])
        self.wake.set()
        return self.public(item)

    def update_settings(self, item_id, settings):
        with self.lock:
            item = self.items.get(item_id)
            if item is None or item["status"] not in ("ready", "queued", "error", "cancelled", "done"):
                raise ValueError("That item is busy")
            item["settings"] = dict(settings or {})
            settings_for(item["media"], item["settings"])
            item.update(status="queued", progress=0.0, label="Waiting", error=None, message="")
        self.wake.set()
        return self.public(item)

    def retry(self, item_id):
        return self.update_settings(item_id, self.items[item_id]["settings"])

    def cancel(self, item_id):
        item = self.items.get(item_id)
        if item is not None:
            item["cancel"].set()
            if item["status"] in ("queued", "ready"):
                item.update(status="cancelled", label="Cancelled")
        return self.public(item) if item else None

    def remove(self, item_id):
        with self.lock:
            item = self.items.pop(item_id, None)
            if item_id in self.order:
                self.order.remove(item_id)
        if item:
            item["cancel"].set()
        return {"ok": True}

    def source_info(self, item):
        """SourceInfo for an estimate (a timeline part's from what it will be)."""
        if item["path"]:
            return probe(item["path"])
        m = item["info"]
        return SourceInfo(path="", size_bytes=0, duration=m["duration"], width=m["width"], height=m["height"], fps=m["fps"],
                          video_codec="h264", bitrate_kbps=0, audio_codec="aac", audio_kbps=320, audio_channels=2, has_audio=True)

    def estimate(self, item_id, settings):
        item = self.items.get(item_id)
        if item is None:
            raise ValueError("Unknown item")
        if item["media"] == "audio":
            r = audio_plan(item["info"], audio_settings_from(settings))
            return {"kind": "audio", "kbps": round(r["kbps"], 1), "estimate": r["estimate"], "error": r["error"], "notes": r["notes"]}
        if item["media"] == "image":
            # images are quick: compress it for real (in a temporary file) and report what comes out
            st = image_settings_from(settings)
            with tempfile.TemporaryDirectory(prefix="wgp_vc_") as tmp:
                out = os.path.join(tmp, "estimate" + IMAGE_FORMATS[st.format][1])
                try:
                    r = encode_image(item["path"], st, out)
                except Exception as error:                         # noqa: BLE001
                    return {"kind": "image", "error": str(error)}
                from PIL import Image
                with Image.open(out) as im:
                    w, h = im.size
            return {"kind": "image", "estimate": r.size_bytes, "quality": r.attempts[-1][0], "width": w, "height": h, "error": "", "notes": []}
        source = self.source_info(item)
        st, was_capped = capped(settings_from(settings), source) if item["path"] else (settings_from(settings), False)
        r = {"kind": "video", **plan_public(source, st)}
        if was_capped:
            r["notes"] = [n for n in r["notes"] if "larger than the original" not in n] + [
                f"the original is only {format_size(source.size_bytes)}: aiming for that size rather than the whole target"]
        return r

    # ---- work
    def _worker(self):
        while True:
            self.wake.wait(2.0)
            self.wake.clear()
            while True:
                with self.lock:
                    nxt = next((self.items[i] for i in self.order if i in self.items and self.items[i]["status"] == "queued"), None)
                if nxt is None:
                    break
                self._process(nxt)

    def _process(self, item):
        item["cancel"].clear()
        item.update(status="running", progress=0.0, error=None, message="")
        rendered = None
        if item.get("media") in ("audio", "image"):
            return self._process_other(item)
        try:
            settings = settings_from(item["settings"])
            path = item["path"]
            if item["kind"] in ("timeline", "clip"):
                rendered = self._render(item)
                path = rendered
            source = probe(path)
            out = unique_output_path(self.folder, SourceInfo(path=os.path.join(self.folder, _stem(item["name"]) + ".x"), size_bytes=0, duration=1,
                                                              width=0, height=0, fps=0, video_codec="", bitrate_kbps=0),
                                     settings, plan(source, settings))
            if not rendered:
                settings, _ = capped(settings, source)
            span = (0.5, 1.0) if rendered else (0.0, 1.0)

            def progress(label, fraction):
                item["label"] = label
                item["progress"] = span[0] + (span[1] - span[0]) * fraction
            result = encode(source, settings, out, progress=progress, cancel=item["cancel"])
            item.update(status="done", progress=1.0, label="Done", output=result.path, size=result.size_bytes, message=result.message,
                        result={"attempts": [[round(k, 1), s] for k, s in result.attempts], "before": source.size_bytes if not rendered else None})
        except EncodeCancelled:
            item.update(status="cancelled", label="Cancelled")
        except Exception as error:                                 # noqa: BLE001
            import traceback
            traceback.print_exc()
            item.update(status="error", label="Failed", error=str(error))
        finally:
            if rendered:
                try:
                    os.remove(rendered)
                except OSError:
                    pass

    def _process_other(self, item):
        try:
            media = item["media"]
            st = settings_for(media, item["settings"])
            ext = AUDIO_FORMATS[st.format][1] if media == "audio" else IMAGE_FORMATS[st.format][1]
            tag = f"{st.target_size:g}{st.target_unit}" if st.mode == "target" else (f"{st.bitrate_kbps:g}k" if media == "audio" else f"q{st.quality}")
            os.makedirs(self.folder, exist_ok=True)
            base = os.path.join(self.folder, f"{_stem(item['name'])}_{st.format}_{tag}")
            out, n = base + ext, 2
            while os.path.exists(out):
                out, n = f"{base}_{n}{ext}", n + 1

            def progress(label, fraction):
                item["label"], item["progress"] = label, fraction
            result = (encode_audio if media == "audio" else encode_image)(item["path"], st, out, progress=progress, cancel=item["cancel"])
            item.update(status="done", progress=1.0, label="Done", output=result.path, size=result.size_bytes, message=result.message, result={})
        except EncodeCancelled:
            item.update(status="cancelled", label="Cancelled")
        except Exception as error:                                 # noqa: BLE001
            import traceback
            traceback.print_exc()
            item.update(status="error", label="Failed", error=str(error))

    # ---- previews: what the browser can play as it is, else a short H.264 copy (the files themselves are untouched)
    _PLAYABLE = {(".mp4", "h264"), (".m4v", "h264"), (".mov", "h264"), (".webm", "vp9"), (".webm", "vp8"), (".webm", "av1"), (".mp4", "av1")}

    def preview(self, item_id, which):
        item = self.items.get(item_id)
        if item is None:
            raise ValueError("Unknown item")
        path = item.get("output") if which == "result" else item.get("path")
        if not path or not os.path.isfile(path):
            raise ValueError("Nothing to preview yet" if which == "result" else "The timeline is rendered when it's compressed: preview the result")
        if item.get("media") in ("audio", "image"):
            return path, ""
        try:
            codec = probe(path).video_codec
        except Exception:                                          # noqa: BLE001
            codec = ""
        if (os.path.splitext(path)[1].lower(), codec) in self._PLAYABLE:
            return path, ""
        folder = os.path.join(self.folder, "previews")
        os.makedirs(folder, exist_ok=True)
        st = os.stat(path)
        tag = hashlib.sha1(f"{path}|{st.st_size}|{st.st_mtime_ns}".encode("utf-8")).hexdigest()[:12]
        target = os.path.join(folder, f"{tag}.mp4")
        if not os.path.exists(target):
            part = target[:-4] + ".part.mp4"
            args = [ffmpeg_path(), "-hide_banner", "-v", "error", "-nostdin", "-y", "-i", path, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1",
                    "-t", "120", "-vf", "scale='min(1280,iw)':-2:flags=bilinear", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart", part]
            result = _run(args, timeout=900)
            if result.returncode != 0 or not os.path.exists(part):
                raise RuntimeError(f"No preview: {result.stderr.strip()[-200:]}")
            os.replace(part, target)
        name = {"hevc": "HEVC", "av1": "AV1", "vp9": "VP9", "h264": "H.264"}.get(codec, codec.upper() or "this format")
        return target, f"Shown as an H.264 copy (the browser can't play {name}): its first 2 minutes, the file itself is unchanged"

    def _render(self, item):
        """Render the part of the timeline to a high-quality file (H.264 CRF 12, AAC 320k) to compress from."""
        src = item["source"]
        out = os.path.join(self.work, f"{item['id']}.mp4")
        options = {"codec": "h264", "quality": 12, "start": float(src.get("start") or 0), "end": float(src.get("end") or 0),
                   "interpolation": src.get("interpolation") or "blend", "onlyClips": src.get("clips") or None, "audioBitrate": "320k"}
        job = self.R.ExportJob(f"cmp_{item['id']}", src["project"], options, self.registry, out, self.temp_dir)
        job.cancel_event = item["cancel"]
        done = threading.Event()

        def run():
            try:
                job.run()
            finally:
                done.set()
        threading.Thread(target=run, daemon=True).start()
        while not done.wait(0.25):
            item["label"] = "Rendering " + ("the clip" if item["kind"] == "clip" else "the timeline")
            item["progress"] = 0.5 * float(job.progress or 0)
        if job.status == "cancelled" or item["cancel"].is_set():
            raise EncodeCancelled()
        if job.status != "done":
            raise RuntimeError(f"The render failed: {job.error or job.message}")
        return out

    def output_path(self, item_id):
        item = self.items.get(item_id)
        if not item or not item.get("output") or not os.path.isfile(item["output"]):
            raise ValueError("No compressed file for that item")
        return item["output"]


def capped(settings, source):
    """A target above a file's own size would make it bigger without looking any better: aim for its size instead
    (when the picture isn't made smaller or the frame rate lower)."""
    if settings.mode == "target" and source.size_bytes and not settings.resolution and not settings.fps \
            and settings.target_bytes() > source.size_bytes:
        return replace(settings, target_size=source.size_bytes * 0.999 / UNITS.get(settings.target_unit, MB)), True
    return settings, False


def _fit(stem):
    """At most 120 bytes: room for the codec, size and target added to it, within every file system's 255 bytes."""
    from . import media
    return media.fit_bytes(stem, 120)


def _stem(name):
    stem = os.path.splitext(os.path.basename(str(name or "video")))[0]
    return _fit(re.sub(r"[^\w\-. \[\]()]+", "_", stem)[:80].strip()) or "video"
