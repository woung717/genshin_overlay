"""FrameGate: 정지 프레임 절전 힌트의 계약 테스트(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from frame_gate import FrameGate  # noqa: E402


def _frame(value: int = 48, *, w: int = 1920, h: int = 1080, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    base = np.full((h, w, 3), value, np.uint8)
    # Coarse terrain so a small camera move changes many sampled pixels.
    for _ in range(80):
        x, y = rng.integers(0, w), rng.integers(0, h)
        cv2_rect(base, x, y, int(rng.integers(20, 200)), int(rng.integers(10, 90)), int(rng.integers(0, 255)))
    return base


def cv2_rect(frame, x, y, w, h, value):
    x1, y1 = min(frame.shape[1], x + w), min(frame.shape[0], y + h)
    frame[y:y1, x:x1] = value


def test_first_frame_is_always_considered_changed():
    gate = FrameGate()
    assert gate.update(_frame()) is True
    assert gate.has_previous


def test_identical_frames_are_static():
    gate = FrameGate()
    frame = _frame()
    gate.update(frame)
    assert gate.update(frame.copy()) is False
    assert gate.last_diff < 0.01


def test_visible_change_crosses_the_gate():
    gate = FrameGate()
    first = _frame()
    gate.update(first)
    moved = np.roll(first, 120, axis=1)
    assert gate.update(moved) is True
    assert gate.last_diff > gate.threshold


def test_resolution_change_is_treated_as_a_new_scene():
    gate = FrameGate()
    gate.update(_frame(w=1920, h=1080))
    assert gate.update(_frame(w=1280, h=720)) is True


def test_tiny_animation_noise_stays_below_threshold():
    gate = FrameGate()
    first = _frame()
    gate.update(first)
    noisy = first.copy()
    # A few dozen scattered bright pixels emulate UI particles.
    rng = np.random.default_rng(9)
    for _ in range(60):
        x, y = int(rng.integers(0, noisy.shape[1])), int(rng.integers(0, noisy.shape[0]))
        noisy[y:y + 3, x:x + 3] = 255
    assert gate.update(noisy) is False


def test_reset_forgets_the_previous_frame():
    gate = FrameGate()
    gate.update(_frame())
    gate.reset()
    assert gate.update(_frame()) is True
