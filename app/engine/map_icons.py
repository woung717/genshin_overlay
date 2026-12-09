"""Native game-map icon detection (waypoints, statues, ...).

The map UI draws its own icons on top of the terrain.  Finding those icons lets
the app pair HoYoLAB points with the game's anchors (pin tip / statue base)
instead of trusting the overlay position.

Templates are cropped from a clean game capture and stored as BGRA PNGs.  The
alpha channel is the matching mask; it keeps map terrain out of the correlation
so a white waypoint does not match every snow field.  When a template has no
useful alpha, a brightness/saturation mask is generated instead.

Only ``cv2`` and ``numpy`` are used.  Loading is deliberately non-fatal: a
missing config or template makes ``detect`` return an empty list instead of
raising, because icon detection must never break location tracking.
"""
from __future__ import annotations

from dataclasses import dataclass
import json
import math
from pathlib import Path
from typing import Iterable, Sequence

import cv2
import numpy as np

#: Maximum number of icons of one kind accepted from a single frame.  More than
#: this is treated as a pathological match flood and the whole frame is dropped.
MAX_ICONS_PER_KIND = 20

#: Template-match peaks closer than this (in reference-pixel space) are merged.
NMS_RADIUS_PX = 24.0

#: Correlation is computed on a downscaled frame for speed.  Icon anchors are
#: converted back to capture pixels, so this only limits sub-pixel precision.
MAX_DETECT_WIDTH = 1024.0

#: Reject locations whose masked image patch is nearly flat.  Without this a
#: uniform snow/UI patch makes the NCC denominator collapse and yields 1.0.
MIN_PATCH_VARIANCE = 0.5

_NCC_EPSILON = 1e-9
_MIN_MASK_COVERAGE = 0.05


@dataclass
class MapIcon:
    """One detected native map icon in capture pixels."""

    kind: str
    #: Pin tip for waypoints, base (bottom centre) for statues.
    x: float
    y: float
    confidence: float


@dataclass
class _Template:
    kind: str
    gray: np.ndarray
    mask: np.ndarray  # float32, 0..1
    anchor: tuple[float, float]
    threshold: float


class MapIconDetector:
    """Load ``map_icons.json`` + PNG templates and match them in a frame.

    ``loaded`` maps kind -> ``"ok"`` / ``"missing"`` / ``"invalid"`` and
    ``available`` is true when at least one usable template was loaded.
    """

    def __init__(self, template_dir, config_path=None, reference_width=3456):
        self.template_dir = Path(template_dir)
        self.config_path = Path(config_path) if config_path is not None else self.template_dir / "map_icons.json"
        self.reference_width = max(1, int(reference_width))
        self.loaded: dict[str, str] = {}
        self.config_loaded = False
        self.reason = ""
        self.last_error = ""
        self.last_detect_ms = 0.0
        self._templates: dict[str, _Template] = {}
        self._scaled_cache: dict[tuple[str, int, int], tuple[np.ndarray, np.ndarray]] = {}
        self._load()

    @property
    def available(self) -> bool:
        return bool(self._templates)

    # ------------------------------------------------------------------ load
    def _load(self):
        if not self.config_path.exists():
            self.reason = f"config missing: {self.config_path}"
            return
        try:
            data = json.loads(self.config_path.read_text(encoding="utf-8"))
        except Exception as exc:  # malformed JSON must not break the engine
            self.reason = f"config invalid: {type(exc).__name__}: {exc}"
            return
        if not isinstance(data, dict):
            self.reason = "config invalid: root is not an object"
            return
        self.config_loaded = True
        try:
            configured_width = int(data.get("reference_width", self.reference_width))
            if configured_width > 0:
                self.reference_width = configured_width
        except (TypeError, ValueError):
            pass
        icons = data.get("icons")
        if not isinstance(icons, dict):
            self.reason = "config invalid: icons is not an object"
            return
        for kind, entry in icons.items():
            if not isinstance(kind, str) or not isinstance(entry, dict):
                self.loaded[str(kind)] = "invalid"
                continue
            filename = entry.get("file")
            if not isinstance(filename, str) or not filename:
                self.loaded[kind] = "invalid"
                continue
            path = Path(filename)
            if not path.is_absolute():
                path = self.template_dir / path
            try:
                image = self._imread(path)
            except Exception:
                image = None
            if image is None:
                self.loaded[kind] = "missing"
                continue
            try:
                template = self._make_template(kind, entry, image)
            except Exception:
                template = None
            if template is None:
                self.loaded[kind] = "invalid"
                continue
            self._templates[kind] = template
            self.loaded[kind] = "ok"
        if not self._templates:
            self.reason = self.reason or "no usable templates"

    @staticmethod
    def _imread(path: Path):
        try:
            raw = np.fromfile(str(path), dtype=np.uint8)
        except OSError:
            return None
        if raw.size == 0:
            return None
        return cv2.imdecode(raw, cv2.IMREAD_UNCHANGED)

    def _make_template(self, kind: str, entry: dict, image: np.ndarray):
        if image.ndim == 2:
            bgr = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)
            alpha = None
        elif image.ndim == 3 and image.shape[2] == 2:
            bgr = cv2.cvtColor(image[..., 0], cv2.COLOR_GRAY2BGR)
            alpha = image[..., 1]
        elif image.ndim == 3 and image.shape[2] >= 3:
            bgr = image[..., :3]
            alpha = image[..., 3] if image.shape[2] >= 4 else None
        else:
            return None
        if bgr.shape[0] < 4 or bgr.shape[1] < 4:
            return None

        anchor = entry.get("anchor")
        if not isinstance(anchor, (list, tuple)) or len(anchor) != 2:
            return None
        try:
            anchor_xy = (float(anchor[0]), float(anchor[1]))
        except (TypeError, ValueError):
            return None

        try:
            threshold = float(entry.get("threshold", 0.84))
        except (TypeError, ValueError):
            threshold = 0.84
        threshold = min(0.999, max(0.0, threshold))

        mask = self._build_mask(bgr, alpha)
        if mask is None:
            return None
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        return _Template(
            kind=kind,
            gray=gray,
            mask=mask.astype(np.float32) / 255.0,
            anchor=anchor_xy,
            threshold=threshold,
        )

    @staticmethod
    def _build_mask(bgr: np.ndarray, alpha: np.ndarray | None):
        if alpha is not None:
            coverage = float((alpha >= 64).mean())
            if coverage >= _MIN_MASK_COVERAGE:
                return ((alpha >= 64).astype(np.uint8) * 255)
        # Fallback for templates without alpha: bright or saturated pixels are
        # icon pixels; flat terrain is usually darker/less saturated than the UI.
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        saturation = hsv[..., 1]
        value = hsv[..., 2]
        mask = ((value >= 170) | ((saturation >= 90) & (value >= 120))).astype(np.uint8) * 255
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        if float((mask > 0).mean()) < _MIN_MASK_COVERAGE:
            mask[:] = 255
        return mask

    # ---------------------------------------------------------------- detect
    def detect(self, frame_bgr, *, capture_width=None, mask_rects=(), now=None) -> list[MapIcon]:
        """Return native map icons found in ``frame_bgr`` (capture pixels).

        ``capture_width`` selects template scaling (the frame is expected to
        have the same width).  Rectangles in ``mask_rects`` (UI panels) hide
        any icon whose template box overlaps them.  ``now`` is accepted for
        caller-side throttling symmetry and is not needed internally.
        """
        try:
            return self._detect(frame_bgr, capture_width=capture_width, mask_rects=mask_rects)
        except Exception as exc:  # detection is best-effort; never break tracking
            self.last_error = f"{type(exc).__name__}: {exc}"
            return []

    def _detect(self, frame_bgr, *, capture_width=None, mask_rects=()) -> list[MapIcon]:
        started = cv2.getTickCount()
        if not self._templates or frame_bgr is None:
            return []
        frame = np.asarray(frame_bgr)
        if frame.ndim == 3:
            frame_gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        elif frame.ndim == 2:
            frame_gray = frame
        else:
            return []
        height, width = frame_gray.shape[:2]
        try:
            width = int(capture_width) if capture_width is not None else width
        except (TypeError, ValueError):
            width = frame_gray.shape[1]
        if width <= 0 or height <= 0:
            return []

        scale = width / float(self.reference_width)
        work_scale = min(1.0, MAX_DETECT_WIDTH / float(width))
        full_f32 = frame_gray.astype(np.float32)
        full_sq = None
        if work_scale < 1.0:
            full_sq = full_f32 * full_f32
            work_height = max(1, int(round(height * work_scale)))
            work_width = max(1, int(round(frame_gray.shape[1] * work_scale)))
            if (work_width, work_height) != (frame_gray.shape[1], frame_gray.shape[0]):
                frame_gray = cv2.resize(
                    frame_gray, (work_width, work_height), interpolation=cv2.INTER_AREA
                )
            frame_f32 = frame_gray.astype(np.float32)
            frame_sq = frame_f32 * frame_f32
        else:
            frame_f32 = full_f32
            frame_sq = full_f32 * full_f32
        frame_h, frame_w = frame_f32.shape[:2]

        rects = list(_normalise_rects(mask_rects))
        icons: list[MapIcon] = []
        for kind, template in self._templates.items():
            tw = max(6, int(round(template.gray.shape[1] * scale * work_scale)))
            th = max(6, int(round(template.gray.shape[0] * scale * work_scale)))
            if tw > frame_w or th > frame_h:
                continue
            scaled = self._scaled(template, tw, th)
            if scaled is None:
                continue
            scaled_gray, scaled_mask = scaled
            response = self._masked_ncc(frame_f32, frame_sq, scaled_gray, scaled_mask)
            if response.size == 0:
                continue
            threshold = template.threshold
            candidates = _peaks(response, threshold, limit=2000)
            if not candidates:
                continue
            nms_radius = NMS_RADIUS_PX * scale * work_scale
            kept = _nms(candidates, nms_radius)
            if len(kept) > MAX_ICONS_PER_KIND:
                # Flood guard: one bad frame should not produce dozens of snaps.
                return []
            anchor_x, anchor_y = template.anchor
            cap_tw = max(6, int(round(template.gray.shape[1] * scale)))
            cap_th = max(6, int(round(template.gray.shape[0] * scale)))
            for px, py, score in kept:
                cap_x0 = px / work_scale
                cap_y0 = py / work_scale
                if work_scale < 1.0:
                    refined = self._refine(
                        full_f32, full_sq, template, scale,
                        cap_x0, cap_y0, threshold,
                    )
                    if refined is not None:
                        cap_x0, cap_y0, score = refined
                cap_x1 = cap_x0 + cap_tw
                cap_y1 = cap_y0 + cap_th
                if any(_overlaps(cap_x0, cap_y0, cap_x1, cap_y1, rect) for rect in rects):
                    continue
                icons.append(MapIcon(
                    kind=kind,
                    x=cap_x0 + anchor_x * scale,
                    y=cap_y0 + anchor_y * scale,
                    confidence=float(min(1.0, max(0.0, score))),
                ))
        icons.sort(key=lambda icon: icon.confidence, reverse=True)
        self.last_detect_ms = (cv2.getTickCount() - started) * 1000.0 / cv2.getTickFrequency()
        return icons

    def _refine(self, frame_f32, frame_sq, template: _Template, scale,
                x0: float, y0: float, threshold: float):
        """Re-match a downscaled candidate on a small full-resolution ROI.

        Returns ``(top_left_x, top_left_y, score)`` or ``None``.  The refined
        peak must still clear the threshold; otherwise the caller keeps the
        coarse candidate rather than dropping a possibly valid icon.
        """
        width = max(6, int(round(template.gray.shape[1] * scale)))
        height = max(6, int(round(template.gray.shape[0] * scale)))
        frame_h, frame_w = frame_f32.shape[:2]
        if width > frame_w or height > frame_h:
            return None
        scaled = self._scaled(template, width, height)
        if scaled is None:
            return None
        scaled_gray, scaled_mask = scaled
        margin = 4
        rx0 = max(0, int(math.floor(x0 - margin)))
        ry0 = max(0, int(math.floor(y0 - margin)))
        rx1 = min(frame_w, int(math.ceil(x0 + width + margin)))
        ry1 = min(frame_h, int(math.ceil(y0 + height + margin)))
        if rx1 - rx0 < width or ry1 - ry0 < height:
            return None
        response = self._masked_ncc(
            frame_f32[ry0:ry1, rx0:rx1],
            frame_sq[ry0:ry1, rx0:rx1],
            scaled_gray,
            scaled_mask,
        )
        if response.size == 0:
            return None
        _, score, _, location = cv2.minMaxLoc(response)
        if not np.isfinite(score) or float(score) < threshold:
            return None
        return (float(rx0 + location[0]), float(ry0 + location[1]), float(score))

    def _scaled(self, template: _Template, width: int, height: int):
        key = (template.kind, width, height)
        cached = self._scaled_cache.get(key)
        if cached is not None:
            return cached
        if len(self._scaled_cache) > 32:
            self._scaled_cache.clear()
        gray = template.gray
        mask = template.mask
        if (width, height) != (gray.shape[1], gray.shape[0]):
            gray = cv2.resize(gray, (width, height), interpolation=cv2.INTER_AREA)
            mask = cv2.resize(mask, (width, height), interpolation=cv2.INTER_NEAREST)
        mask = (mask >= 0.5).astype(np.float32)
        if float(mask.mean()) < _MIN_MASK_COVERAGE:
            return None
        entry = (gray.astype(np.float32), mask)
        self._scaled_cache[key] = entry
        return entry

    @staticmethod
    def _masked_ncc(frame_f32: np.ndarray, frame_sq: np.ndarray,
                    template: np.ndarray, mask: np.ndarray) -> np.ndarray:
        """Masked zero-mean normalised cross-correlation.

        ``cv2.matchTemplate`` only supports masks for TM_SQDIFF and
        TM_CCORR_NORMED; the latter is dominated by the large white areas of
        the icons.  Expanding the masked CCOEFF formula lets us compute the
        exact masked NCC with three fast TM_CCORR passes instead:

        numerator   = sum(T*I) - sum(T)*sum(I)/K
        denominator = sqrt((sum(T^2)-sum(T)^2/K) * (sum(I^2)-sum(I)^2/K))
        """
        count = float(mask.sum())
        if count < 4.0:
            return np.empty((0, 0), dtype=np.float32)
        masked_template = template * mask
        template_sum = float(masked_template.sum())
        template_var = float((masked_template * masked_template).sum()) - template_sum * template_sum / count
        if template_var <= _NCC_EPSILON:
            return np.empty((0, 0), dtype=np.float32)
        cross = cv2.matchTemplate(frame_f32, masked_template, cv2.TM_CCORR)
        image_sum = cv2.matchTemplate(frame_f32, mask, cv2.TM_CCORR)
        image_sq_sum = cv2.matchTemplate(frame_sq, mask, cv2.TM_CCORR)
        numerator = cross - template_sum * image_sum / count
        image_var = image_sq_sum - image_sum * image_sum / count
        denominator = np.sqrt(np.maximum(template_var, _NCC_EPSILON)
                              * np.maximum(image_var, _NCC_EPSILON))
        response = np.clip(numerator / denominator, -1.0, 1.0).astype(np.float32)
        response[image_var < MIN_PATCH_VARIANCE * count] = -1.0
        return response


def _normalise_rects(rects: Iterable):
    for rect in (() if rects is None else rects):
        try:
            if isinstance(rect, dict):
                x = float(rect["x"])
                y = float(rect["y"])
                w = float(rect["width"])
                h = float(rect["height"])
            else:
                x, y, w, h = (float(v) for v in tuple(rect)[:4])
        except (KeyError, TypeError, ValueError):
            continue
        if w > 0 and h > 0:
            yield (x, y, w, h)


def _overlaps(x0, y0, x1, y1, rect) -> bool:
    rx, ry, rw, rh = rect
    return x0 < rx + rw and x1 > rx and y0 < ry + rh and y1 > ry


def _peaks(response: np.ndarray, threshold: float, limit: int = 2000):
    """Local maxima above ``threshold``, sorted by score."""

    dilated = cv2.dilate(response, np.ones((3, 3), np.uint8))
    ys, xs = np.where((response >= threshold) & (response >= dilated - 1e-9))
    if len(xs) == 0:
        return []
    scores = response[ys, xs]
    order = np.argsort(-scores)[:limit]
    return [(float(xs[i]), float(ys[i]), float(scores[i])) for i in order]


def _nms(candidates: Sequence[tuple[float, float, float]], radius: float):
    if not candidates:
        return []
    radius_sq = max(1.0, radius) ** 2
    kept = []
    for x, y, score in candidates:
        if all((x - kx) ** 2 + (y - ky) ** 2 >= radius_sq for kx, ky, _ in kept):
            kept.append((x, y, score))
    return kept
