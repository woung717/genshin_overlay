"""Pure-numpy scRGB linear HDR helpers.

Windows advanced color / HDR game captures arrive as linear scRGB
``R16G16B16A16_FLOAT`` where ``1.0`` corresponds to 80 nits and the SDR desktop
white sits at ``sdr_white_nits / 80.0``.  Per channel the SDR conversion is:

1. scale linear scRGB by ``80 / sdr_white_nits``
2. keep ``[0, 0.85]`` strictly linear (SDR UI / minimap colors stay 1:1)
3. smooth Reinhard shoulder above 0.85:
   ``0.85 + 0.15 * d / (d + 0.15)`` with ``d = scaled - 0.85``
4. clamp to ``[0, 1]`` and apply the IEC 61966-2-1 sRGB OETF

NaN / Inf / negative inputs are sanitized to finite values.  The vectorized
RGBA16F converters accept either a float numpy array of shape ``(H, W, 4)`` or
raw little-endian RGBA16F bytes with an explicit row pitch.
"""
from __future__ import annotations

import math

import numpy as np

# Windows SDR content brightness default/clamp range in nits.
DEFAULT_SDR_WHITE_NITS = 80.0
MIN_SDR_WHITE_NITS = 80.0
MAX_SDR_WHITE_NITS = 1000.0
# Compatibility aliases matching the reference terminology.
DEFAULT_SDR_WHITE_LEVEL_NITS = DEFAULT_SDR_WHITE_NITS
MIN_SDR_WHITE_LEVEL_NITS = MIN_SDR_WHITE_NITS
MAX_SDR_WHITE_LEVEL_NITS = MAX_SDR_WHITE_NITS

SDR_LINEAR_KNEE = 0.85
SDR_HEADROOM = 1.0 - SDR_LINEAR_KNEE  # 0.15
_MAX_F16 = 65504.0


def sanitize_sdr_white_nits(value) -> float:
    """Clamp caller/display-provided white level to [80, 1000] nits; invalid -> 80."""
    try:
        nits = float(value)
    except (TypeError, ValueError):
        return DEFAULT_SDR_WHITE_NITS
    if not math.isfinite(nits) or nits <= 0.0:
        return DEFAULT_SDR_WHITE_NITS
    return float(min(MAX_SDR_WHITE_NITS, max(MIN_SDR_WHITE_NITS, nits)))


def sdr_white_level_from_windows_raw(raw_level) -> float:
    """Convert Windows ``DISPLAYCONFIG_SDR_WHITE_LEVEL.SDRWhiteLevel`` raw value.

    Windows stores the SDR white level in thousandths of 80 nits:
    ``raw * 80 / 1000``.  Zero/invalid returns the 80 nit default; the result is
    clamped to [80, 1000] nits.
    """
    try:
        raw = float(raw_level)
    except (TypeError, ValueError):
        return DEFAULT_SDR_WHITE_NITS
    if not math.isfinite(raw) or raw <= 0.0:
        return DEFAULT_SDR_WHITE_NITS
    nits = raw * DEFAULT_SDR_WHITE_NITS / 1000.0
    return float(min(MAX_SDR_WHITE_NITS, max(MIN_SDR_WHITE_NITS, nits)))


def tonemap_linear_channel(linear_scrgb, sdr_white_nits: float = DEFAULT_SDR_WHITE_NITS):
    """Tonemap linear scRGB channel(s) into linear SDR ``[0, 1]`` (pre-OETF).

    Accepts scalars or arrays and returns a Python float for scalar input.
    Values <= 0 or NaN map to 0; +Inf maps to 1.  The SDR knee is C1-continuous.
    """
    arr = np.asarray(linear_scrgb, dtype=np.float32)
    scalar = arr.ndim == 0
    linear = np.nan_to_num(arr, nan=0.0, posinf=_MAX_F16, neginf=0.0)
    linear = np.maximum(linear, 0.0)
    nits = sanitize_sdr_white_nits(sdr_white_nits)
    inv_scale = np.float32(DEFAULT_SDR_WHITE_NITS / nits)
    with np.errstate(invalid="ignore", divide="ignore", over="ignore"):
        scaled = linear * inv_scale
        knee = np.float32(SDR_LINEAR_KNEE)
        head = np.float32(SDR_HEADROOM)
        d = scaled - knee
        shoulder = knee + head * (d / (d + head))
        mapped = np.where(scaled <= knee, scaled, shoulder)
    mapped = np.where(np.isfinite(mapped), mapped, 0.0)
    mapped = np.clip(mapped, 0.0, 1.0).astype(np.float32)
    return float(mapped) if scalar else mapped


def srgb_oetf(linear):
    """IEC 61966-2-1 linear [0,1] -> sRGB encoded [0,1] (scalar or array)."""
    arr = np.asarray(linear, dtype=np.float32)
    scalar = arr.ndim == 0
    v = np.nan_to_num(arr, nan=0.0, posinf=1.0, neginf=0.0)
    v = np.clip(v, 0.0, 1.0)
    with np.errstate(invalid="ignore", over="ignore"):
        out = np.where(v <= 0.0031308, 12.92 * v,
                       1.055 * np.power(v, 1.0 / 2.4) - 0.055)
    out = np.clip(out, 0.0, 1.0).astype(np.float32)
    return float(out) if scalar else out


def linear_to_srgb_u8(linear):
    """Linear [0,1] -> rounded sRGB uint8 (scalar or array)."""
    encoded = srgb_oetf(linear)
    if isinstance(encoded, float):
        return int(max(0, min(255, round(encoded * 255.0))))
    return np.clip(np.rint(encoded * 255.0), 0, 255).astype(np.uint8)


def tonemap_channel(linear_scrgb, sdr_white_nits: float = DEFAULT_SDR_WHITE_NITS):
    """Tonemap scRGB channel(s) to sRGB-encoded float [0, 1]."""
    return srgb_oetf(tonemap_linear_channel(linear_scrgb, sdr_white_nits))


def tonemap_channel_u8(linear_scrgb, sdr_white_nits: float = DEFAULT_SDR_WHITE_NITS):
    """Tonemap scRGB channel(s) to sRGB uint8."""
    return linear_to_srgb_u8(tonemap_linear_channel(linear_scrgb, sdr_white_nits))


def _rgba16f_to_rgb_float32(source, width=None, height=None, row_pitch=None) -> np.ndarray:
    """Decode a float (H,W,4) array or raw RGBA16F bytes into float32 RGB."""
    if isinstance(source, dict):
        width = source.get("width", source.get("w", width))
        height = source.get("height", source.get("h", height))
        row_pitch = source.get(
            "row_pitch", source.get("pitch", source.get("stride", row_pitch)))
        source = source.get("data", source.get(
            "rgba16f", source.get("bytes", source.get("buffer"))))
        if source is None:
            raise ValueError("RGBA16F packet has no data")

    if isinstance(source, np.ndarray) and source.dtype.kind == "f":
        arr = np.asarray(source, dtype=np.float32)
        if arr.ndim != 3 or arr.shape[2] < 3:
            raise ValueError(f"expected (H, W, 3|4) float frame, got {arr.shape}")
        h, w = int(arr.shape[0]), int(arr.shape[1])
        if width is not None and int(width) != w:
            raise ValueError(f"width {width} != frame width {w}")
        if height is not None and int(height) != h:
            raise ValueError(f"height {height} != frame height {h}")
        return np.ascontiguousarray(arr[..., :3])

    # Raw bytes / uint8 buffer of little-endian IEEE-754 binary16 RGBA pixels.
    if isinstance(source, np.ndarray):
        if source.dtype != np.uint8:
            raise TypeError(f"unsupported RGBA16F source dtype {source.dtype}")
        raw = np.ascontiguousarray(source).tobytes()
    elif isinstance(source, (bytes, bytearray, memoryview)):
        raw = bytes(source)
    else:
        raise TypeError(f"unsupported RGBA16F source type {type(source).__name__}")

    if width is None or height is None:
        raise ValueError("width and height are required for raw RGBA16F bytes")
    w, h = int(width), int(height)
    if w < 0 or h < 0:
        raise ValueError("negative frame dimensions")
    if w == 0 or h == 0:
        return np.zeros((h, w, 3), dtype=np.float32)
    min_row = w * 8
    pitch = min_row if row_pitch is None else int(row_pitch)
    if pitch < min_row:
        raise ValueError(f"row_pitch {pitch} < width*8 ({min_row})")
    required = (h - 1) * pitch + min_row
    if len(raw) < required:
        raise ValueError(
            f"RGBA16F buffer too small: got {len(raw)} bytes, need {required} "
            f"for {w}x{h} pitch={pitch}")
    total = h * pitch
    buf = np.frombuffer(raw, dtype=np.uint8, count=min(len(raw), total))
    if buf.size < total:
        buf = np.pad(buf, (0, total - buf.size))
    rows = buf.reshape(h, pitch)
    # Copy each active row slice into a contiguous pixel buffer before viewing as f16.
    packed = np.ascontiguousarray(rows[:, :min_row]).view("<f2").reshape(h, w, 4)
    return np.ascontiguousarray(packed[..., :3].astype(np.float32))


def _tonemap_rgb_to_srgb_u8(rgb: np.ndarray, sdr_white_nits: float) -> np.ndarray:
    mapped = tonemap_linear_channel(rgb, sdr_white_nits)
    encoded = srgb_oetf(mapped)
    return np.clip(np.rint(encoded * 255.0), 0, 255).astype(np.uint8)


def tonemap_rgba16f_to_bgr(source, width=None, height=None, *,
                           row_pitch=None,
                           sdr_white_nits: float = DEFAULT_SDR_WHITE_NITS) -> np.ndarray:
    """Tonemap scRGB RGBA16F (float array or raw bytes/pitch) to contiguous BGR u8."""
    rgb = _rgba16f_to_rgb_float32(source, width=width, height=height, row_pitch=row_pitch)
    if rgb.size == 0:
        return np.zeros(rgb.shape[:2] + (3,), dtype=np.uint8)
    out = _tonemap_rgb_to_srgb_u8(rgb, sdr_white_nits)
    return np.ascontiguousarray(out[..., ::-1])


def tonemap_rgba16f_to_bgra(source, width=None, height=None, *,
                            row_pitch=None,
                            sdr_white_nits: float = DEFAULT_SDR_WHITE_NITS) -> np.ndarray:
    """Tonemap scRGB RGBA16F (float array or raw bytes/pitch) to contiguous BGRA u8."""
    bgr = tonemap_rgba16f_to_bgr(
        source, width=width, height=height, row_pitch=row_pitch,
        sdr_white_nits=sdr_white_nits)
    if bgr.size == 0:
        return np.zeros(bgr.shape[:2] + (4,), dtype=np.uint8)
    out = np.empty(bgr.shape[:2] + (4,), dtype=np.uint8)
    out[..., :3] = bgr
    out[..., 3] = 255
    return out


# Common alias names.
tonemap_rgba16f_to_bgra8 = tonemap_rgba16f_to_bgra
