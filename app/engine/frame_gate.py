"""Cheap whole-frame change gate.

The engine runs a low-rate capture loop for the big map, but most of the time the big map is a
static image and the world view is either idle or moving slowly.  A full
``MapUiDetector.detect`` on a 3456px capture costs hundreds of milliseconds
when no map UI is present, and the motion gate still costs 10-20ms per frame.
Both are wasted when consecutive frames are pixel-identical.

This gate reduces the capture to a small strided grayscale image and compares
it with the previous frame.  The comparison is intentionally global: opening
the map, opening a detail panel or dragging the map all change most of the
screen, while weather particles and UI animations change only a few pixels.

The gate is a performance hint, never a correctness input: callers must keep a
periodic full-path safety check (the engine does this every 0.5-4s).
"""
from __future__ import annotations

import cv2
import numpy as np


class FrameGate:
    """Return whether the current frame differs from the previous one."""

    def __init__(self, *, step: int | None = None, threshold: float = 2.0):
        self._fixed_step = step
        self.threshold = float(threshold)
        self._prev: np.ndarray | None = None
        self._shape: tuple[int, int] | None = None
        self.last_diff = float("inf")

    def reset(self) -> None:
        self._prev = None
        self._shape = None
        self.last_diff = float("inf")

    def _signature(self, frame: np.ndarray) -> np.ndarray:
        h, w = frame.shape[:2]
        step = self._fixed_step or max(8, min(h, w) // 90)
        # Strided BGR -> gray.  A full-frame cvtColor would read all 23MB of a
        # 3456x2234 capture; sampling every Nth pixel keeps this well under 1ms.
        return cv2.cvtColor(frame[::step, ::step], cv2.COLOR_BGR2GRAY)

    def update(self, frame: np.ndarray) -> bool:
        """Feed a frame and return True when it changed enough to run heavy work."""
        if frame is None or frame.size == 0:
            self.reset()
            return True
        signature = self._signature(frame)
        shape = signature.shape
        previous = self._prev
        self._prev = signature
        self._shape = shape
        if previous is None or previous.shape != shape:
            self.last_diff = float("inf")
            return True
        diff = float(np.abs(signature.astype(np.int16) - previous.astype(np.int16)).mean())
        self.last_diff = diff
        return diff >= self.threshold

    @property
    def has_previous(self) -> bool:
        return self._prev is not None
