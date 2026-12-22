"""Shared scene-cut detection: histogram helpers + detector single-frame close."""
from __future__ import annotations

import pathlib
import sys

import cv2
import numpy as np
import pytest

APP = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from detector import (  # noqa: E402
    MapUiDetector,
    bhattacharyya_distance,
    rgb_hist64,
)

TEMPLATES = APP / "game-data" / "templates"
ATLAS = APP / "game-data" / "teyvat_full_map.png"
requires_assets = pytest.mark.skipif(
    not (TEMPLATES.exists() and ATLAS.exists()), reason="game-data 자산이 없다")


def _dark(w=160, h=120):
    return np.full((h, w, 3), (20, 40, 80), np.uint8)


def _bright(w=160, h=120):
    return np.full((h, w, 3), (230, 210, 30), np.uint8)


def test_histogram_identical_frames_zero_distance():
    frame = np.random.default_rng(1).integers(0, 256, (96, 128, 3), dtype=np.uint8)
    h1 = rgb_hist64(frame)
    h2 = rgb_hist64(frame.copy())
    assert h1.shape == (64,)
    assert h1.sum() == pytest.approx(1.0)
    assert bhattacharyya_distance(h1, h2) == pytest.approx(0.0, abs=1e-12)


def test_histogram_disjoint_colors_high_distance():
    h1 = rgb_hist64(_dark())
    h2 = rgb_hist64(_bright())
    d = bhattacharyya_distance(h1, h2)
    assert d >= 0.4
    assert d == pytest.approx(1.0, abs=1e-6)
    # symmetric and bounded
    assert bhattacharyya_distance(h2, h1) == pytest.approx(d)
    assert 0.0 <= bhattacharyya_distance(h1, h1) <= 1.0


def test_histogram_accepts_bgra_and_grayscale():
    bgr = np.random.default_rng(2).integers(0, 256, (64, 64, 3), dtype=np.uint8)
    alpha = np.random.default_rng(3).integers(0, 256, (64, 64, 1), dtype=np.uint8)
    bgra = np.concatenate([bgr, alpha], axis=2)
    assert np.allclose(rgb_hist64(bgr), rgb_hist64(bgra), atol=1e-12)

    gray = np.random.default_rng(4).integers(0, 256, (64, 64), dtype=np.uint8)
    gray_hist = rgb_hist64(gray)
    assert gray_hist.sum() == pytest.approx(1.0)
    assert np.count_nonzero(gray_hist) >= 2
    assert bhattacharyya_distance(gray_hist, rgb_hist64(gray)) == pytest.approx(0.0)
    # 3-channel replication has the same coarse distribution as 2D gray.
    replicated = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    assert np.allclose(gray_hist, rgb_hist64(replicated), atol=1e-12)


def test_histogram_and_distance_handle_empty_or_invalid_safely():
    assert np.array_equal(rgb_hist64(None), np.zeros(64))
    assert np.array_equal(rgb_hist64(np.zeros((0, 0, 3), np.uint8)), np.zeros(64))
    assert np.array_equal(rgb_hist64(np.zeros((0, 16), np.uint8)), np.zeros(64))
    tiny = rgb_hist64(np.full((1, 1, 3), 200, np.uint8))
    assert tiny.sum() == pytest.approx(1.0)
    assert bhattacharyya_distance(rgb_hist64(_dark()), rgb_hist64(_dark())) == 0.0
    assert bhattacharyya_distance(None, None) == 0.0
    assert bhattacharyya_distance([], []) == 0.0
    assert bhattacharyya_distance(np.ones(4), np.ones(8)) == 0.0
    # Negative/malformed products clamp instead of producing NaN.
    assert bhattacharyya_distance([-1.0, 2.0], [1.0, -2.0]) == pytest.approx(1.0)
    assert 0.0 <= bhattacharyya_distance([1.0], [1.0]) <= 1.0


def _open_detector_state(det, frame):
    det.is_open = True
    det.open_streak = 4
    det.close_streak = 2
    det.neutral_streak = 1
    det.strong_open_streak = 3
    det._lock = (1600, 900, 0.833)
    det._hits = {"map_close": (1600, 900, 10, 10, 50, 50),
                 "world_compass": (1600, 900, 20, 20, 12, 12)}
    det._hit_scales = {"map_close": 0.833}
    det._scene_hist = rgb_hist64(frame)


def test_detect_scene_cut_resets_in_one_frame_and_preserves_lock():
    det = MapUiDetector(str(TEMPLATES))
    frame_a, frame_b = _dark(), _bright()
    _open_detector_state(det, frame_a)
    d = det.detect(frame_b)
    assert d["map_open"] is False
    assert d["method"] == "scene_cut"
    assert d["score"] == 0.0
    assert d["open_frames"] == 0 and d["close_frames"] == 0
    assert d["menu_open"] is False
    assert d["masked_regions"] == [] and d["evidence"] == {}
    assert d.get("scene_cut") is True
    assert det.is_open is False
    assert det.open_streak == det.close_streak == det.neutral_streak == 0
    assert det.strong_open_streak == 0
    assert det._hits == {} and det._hit_scales == {}
    assert det._scene_hist is None
    assert det._lock == (1600, 900, 0.833)


def test_quick_close_scene_cut_works_without_cached_anchors():
    det = MapUiDetector(str(TEMPLATES))
    frame_a, frame_b = _dark(), _bright()
    _open_detector_state(det, frame_a)
    det._hits.clear()
    det._hit_scales.clear()
    assert det.quick_close(frame_b) is True
    assert det.last_quick_close_scene_cut is True
    assert det.is_open is False
    assert det.close_streak == det.open_streak == 0
    assert det._hits == {}
    assert det._lock == (1600, 900, 0.833)
    # reset() must clear scene-cut histogram state as well.
    assert det._scene_hist is None


def test_reset_clears_scene_hist_and_lock_is_kept():
    det = MapUiDetector(str(TEMPLATES))
    det._lock = (1600, 900, 0.833)
    det._scene_hist = rgb_hist64(_dark())
    det.is_open = True
    det.reset()
    assert det._scene_hist is None
    assert det._lock == (1600, 900, 0.833)
    assert det.is_open is False


def test_quick_close_does_not_scene_cut_when_map_anchors_still_visible():
    """확대/축소로 히스토그램이 크게 변해도 지도 앵커가 남아 있으면 닫지 않는다."""
    det = MapUiDetector(str(TEMPLATES))
    frame_a, frame_b = _dark(), _bright()
    _open_detector_state(det, frame_a)
    shape = det._prep_shape(frame_a)
    det._hits["map_close"] = (*shape, 10, 10, 50, 50)
    checks = []
    det._quick_close_checks = lambda *a, **k: checks.append(1) or False
    assert det.quick_close(frame_b) is False
    assert det.is_open is True
    assert det.last_quick_close_scene_cut is False
    assert checks == [1]
    # 앵커가 사라진 장면 전환이면 기존처럼 즉시 닫는다.
    det._quick_close_checks = lambda *a, **k: True
    assert det.quick_close(frame_a) is True
    assert det.last_quick_close_scene_cut is True
    assert det.is_open is False


def test_opening_map_from_closed_world_never_scene_cuts():
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    # Open from a world frame: first frame stores the histogram, never compares
    # against a previous closed/world frame.
    closed = np.full((240, 420, 3), 24, np.uint8)
    d0 = det.detect(closed)
    assert d0["method"] != "scene_cut" and d0["map_open"] is False
    # No templates in a synthetic frame -> still not scene-cut when already closed.
    det.is_open = False
    det._scene_hist = rgb_hist64(closed)  # even stale hist is ignored while closed
    d1 = det.detect(_bright(420, 240))
    assert d1["method"] != "scene_cut"


def test_gradual_changes_below_threshold_do_not_trigger_cut():
    det = MapUiDetector(str(TEMPLATES))
    # Spatially varied frames so a 5% blend changes only a small fraction of the
    # coarse histogram per step (a solid-color frame jumps bins all at once).
    rng = np.random.default_rng(123)
    start = rng.integers(0, 256, (240, 320, 3), dtype=np.uint8)
    end = np.random.default_rng(456).integers(0, 256, (240, 320, 3), dtype=np.uint8)
    _open_detector_state(det, start)
    max_step = 0.0
    for step in range(1, 21):
        alpha = step / 20.0
        cur = cv2.addWeighted(start, 1.0 - alpha, end, alpha, 0)
        distance = det._scene_cut_distance(cur)
        max_step = max(max_step, distance)
        assert distance < det.scene_cut_threshold
        assert det.quick_close(cur) is False
        assert det.last_quick_close_scene_cut is False
        assert det.is_open is True
        # Non-cut open quick_close refreshes the reference histogram.
        assert np.allclose(det._scene_hist, rgb_hist64(cur))
    assert max_step < det.scene_cut_threshold
    # A sudden jump after a gradual pan still cuts immediately.
    sudden = np.zeros((240, 320, 3), np.uint8)
    sudden[:, :] = (20, 220, 20)  # BGR green, distinct bin distribution
    assert det.quick_close(sudden) is True
    assert det.last_quick_close_scene_cut is True


@requires_assets
def test_fixture_open_map_scene_cut_and_quick_close_before_anchors():
    from fixture_source import FixtureSource

    fixture = FixtureSource(str(pathlib.Path(__file__).resolve().parents[1]),
                            str(ATLAS), str(TEMPLATES), None)
    open_frame = fixture.make_frame({"scene": "map_open", "w": 1920, "h": 1080,
                                     "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    cut_frame = np.full((1080, 1920, 3), 200, np.uint8)
    cut_frame[:, :960] = (20, 30, 40)

    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    opened = det.detect(open_frame)
    assert opened["map_open"] is True and opened["method"] != "scene_cut"
    assert det._scene_hist is not None
    assert bhattacharyya_distance(det._scene_hist, rgb_hist64(cut_frame)) >= det.scene_cut_threshold

    # Detect cuts in one frame with the scene_cut payload.
    d = det.detect(cut_frame)
    assert d["map_open"] is False and d["method"] == "scene_cut"
    assert d["score"] == 0.0 and d["evidence"] == {} and d["masked_regions"] == []
    assert det._lock is not None  # scale lock preserved through the cut

    # Re-open, then force quick_close with no cached anchors to prove the
    # scene-cut check runs before anchor cache checks.
    for _ in range(2):
        assert det.detect(open_frame)["map_open"] is True
    det._hits.clear()
    det._hit_scales.clear()
    assert det.quick_close(cut_frame) is True
    assert det.last_quick_close_scene_cut is True
    assert det.is_open is False


@requires_assets
def test_fixture_map_content_noise_with_strong_anchors_is_not_scene_cut():
    from fixture_source import FixtureSource

    fixture = FixtureSource(str(pathlib.Path(__file__).resolve().parents[1]),
                            str(ATLAS), str(TEMPLATES), None)
    open_frame = fixture.make_frame({"scene": "map_open", "w": 1920, "h": 1080,
                                     "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    noise_frame = fixture.make_frame({"scene": "map_open", "w": 1920, "h": 1080,
                                      "content": "noise", "seed": 31337})
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    assert det.detect(open_frame)["map_open"] is True
    # Strong map anchors remain -> abrupt atlas content change is not a map exit.
    d = det.detect(noise_frame)
    assert d["method"] != "scene_cut"
    assert d["map_open"] is True
    assert np.allclose(det._scene_hist, rgb_hist64(noise_frame))


def test_engine_quick_close_scene_cut_emits_scene_cut_detection():
    """Engine quick-close branch reports scene_cut without requiring SpyDetector attrs."""
    import time
    from types import SimpleNamespace
    from engine_main import Engine

    class CutDetector:
        has_lock = True
        is_open = True
        close_frames_required = 5
        open_streak = 1
        close_streak = 0
        last_quick_close_scene_cut = True

        def quick_close(self, frame_bgr, exclusions=()):
            return True

        def precheck(self, frame_bgr, exclusions=()):
            return True

        def detect(self, *args, **kwargs):
            raise AssertionError("full detect must not run on a quick close frame")

        def reset(self):
            pass

    e = Engine()
    e.source = "window"
    e.detector = CutDetector()
    e.map_open = True
    e.matcher = SimpleNamespace(reset=lambda: None, match=lambda *a, **k: None)
    e.motion = SimpleNamespace(reset=lambda: None)
    e.capture = SimpleNamespace(
        capture=lambda: (np.zeros((240, 320, 3), np.uint8), None),
        state=SimpleNamespace(message=lambda: {"ok": True}),
        provider=SimpleNamespace(),
    )
    e._last_preview_at = time.monotonic()
    e._last_detection = {
        "map_open": True, "method": "template_close", "score": 0.9,
        "open_frames": 4, "close_frames": 0, "menu_open": True,
        "masked_regions": [{"x": 1, "y": 2, "width": 3, "height": 4}],
        "evidence": {"map_close": {"score": 0.9, "rect": None}},
    }
    try:
        packet = e._process([], None, False)
        d = packet["detection"]
        assert d["map_open"] is False
        assert d["method"] == "scene_cut" and d["score"] == 0.0
        assert d["masked_regions"] == [] and d["evidence"] == {}
        assert d["menu_open"] is False and d.get("scene_cut") is True
        assert e.detector.is_open is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)
