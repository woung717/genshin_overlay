"""미니맵 정지 게이트: 정지 프레임은 광류를 생략하고, 이동 프레임에서 재개한다."""
from __future__ import annotations

import pathlib
import sys

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from minimap_tracker import (  # noqa: E402
    STATIONARY_DIFF_THRESHOLD,
    MinimapTracker,
    minimap_circle,
)


def _texture(size: int = 400) -> np.ndarray:
    rng = np.random.default_rng(7)
    noise = rng.integers(0, 256, (size // 2, size // 2, 3), dtype=np.uint8)
    texture = cv2.resize(noise, (size, size), interpolation=cv2.INTER_CUBIC)
    for _ in range(40):
        p = rng.integers(0, size, 2)
        cv2.circle(texture, (int(p[0]), int(p[1])), int(rng.integers(6, 24)),
                   tuple(int(v) for v in rng.integers(0, 256, 3)), -1)
    return texture


def _frame_with_texture(texture: np.ndarray, dx: float, dy: float,
                        w: int = 1920, h: int = 1080) -> np.ndarray:
    circle = minimap_circle(w, h)
    r = int(round(circle["radius"]))
    x0 = int(round(circle["x"])) - r
    y0 = int(round(circle["y"])) - r
    frame = np.zeros((h, w, 3), np.uint8)
    matrix = np.float32([[1, 0, dx], [0, 1, dy]])
    moved = cv2.warpAffine(texture, matrix, (r * 2, r * 2), borderMode=cv2.BORDER_REFLECT)
    frame[y0:y0 + r * 2, x0:x0 + r * 2] = moved
    center = (x0 + r, y0 + r)
    cv2.circle(frame, center, max(6, int(r * .15)), (240, 242, 148), -1)
    cv2.circle(frame, (x0 + int(r * .28), y0 + int(r * .25)),
               max(6, int(r * .2)), (120, 90, 60), -1)
    return frame


def _warm(tracker: MinimapTracker, texture: np.ndarray) -> None:
    frame = _frame_with_texture(texture, 0, 0)
    for _ in range(3):
        state = tracker.step(frame)
    assert state["warmup"] == 0 and state["visible"] is True


def test_stationary_frames_skip_flow_after_warmup_and_keep_state():
    texture = _texture()
    frame = _frame_with_texture(texture, 0, 0)
    tracker = MinimapTracker()
    _warm(tracker, texture)
    tracker.dx, tracker.dy = 4.5, -2.5

    calls = []
    real_flow = tracker._flow_delta

    def counting_flow(gray, mask, radius):
        calls.append(1)
        return real_flow(gray, mask, radius)

    tracker._flow_delta = counting_flow  # type: ignore[method-assign]
    for _ in range(5):
        state = tracker.step(frame)
        assert state["stationary"] is True
        assert state["flow_ok"] is True
        assert state["visible"] is True and state["lost"] is False
        assert state["pedestal"] is True
        assert state["dx"] == pytest.approx(4.5)
        assert state["dy"] == pytest.approx(-2.5)
        assert state["reason"] == "미니맵 정지"
    assert calls == []  # LK/phaseCorrelate 후보 자체가 호출되지 않는다
    assert tracker.failures == 0


def test_stationary_gate_does_not_call_opencv_optical_flow(monkeypatch):
    texture = _texture()
    frame = _frame_with_texture(texture, 0, 0)
    tracker = MinimapTracker()
    _warm(tracker, texture)

    def forbidden(*_args, **_kwargs):
        raise AssertionError("정지 프레임에서 광류가 호출되면 안 된다")

    monkeypatch.setattr(cv2, "calcOpticalFlowPyrLK", forbidden)
    monkeypatch.setattr(cv2, "goodFeaturesToTrack", forbidden)
    monkeypatch.setattr(cv2, "phaseCorrelate", forbidden)
    state = tracker.step(frame)
    assert state["stationary"] is True


def test_first_moved_frame_resumes_lk_and_accumulates():
    texture = _texture()
    tracker = MinimapTracker()
    _warm(tracker, texture)
    tracker.dx, tracker.dy = 5.0, -3.0

    calls = []
    real_flow = tracker._flow_delta

    def counting_flow(gray, mask, radius):
        calls.append(1)
        return real_flow(gray, mask, radius)

    tracker._flow_delta = counting_flow  # type: ignore[method-assign]
    assert tracker.step(_frame_with_texture(texture, 0, 0))["stationary"] is True
    moved = tracker.step(_frame_with_texture(texture, 7, -5))
    assert len(calls) == 1
    assert moved["stationary"] is False
    assert moved["flow_ok"] is True and moved["visible"] is True
    assert moved["dx"] == pytest.approx(12.0, abs=2.5)
    assert moved["dy"] == pytest.approx(-8.0, abs=2.5)
    # 다음 프레임도 정지하면 다시 광류를 생략한다.
    still = tracker.step(_frame_with_texture(texture, 7, -5))
    assert still["stationary"] is True and len(calls) == 1


def test_stationary_threshold_and_reset_hold_rebase_clear_thumbnail():
    texture = _texture()
    frame = _frame_with_texture(texture, 0, 0)
    tracker = MinimapTracker()
    assert tracker.stationary_threshold == STATIONARY_DIFF_THRESHOLD == 1.2
    _warm(tracker, texture)
    assert tracker._prev_thumb is not None

    tracker.resume()
    assert tracker._prev_thumb is None
    _warm(tracker, texture)
    tracker.hold(reason="지도 여는 중")
    assert tracker._prev_thumb is None
    _warm(tracker, texture)
    tracker.rebase_after_correction()
    assert tracker._prev_thumb is None
    _warm(tracker, texture)
    tracker.reset()
    assert tracker._prev_thumb is None and tracker._last_stationary is False
    assert _first_step_is_not_stationary(tracker, frame)


def _first_step_is_not_stationary(tracker: MinimapTracker, frame: np.ndarray) -> bool:
    state = tracker.step(frame)
    return state["stationary"] is False and tracker._prev_thumb is not None


def test_shape_change_rebuilds_thumbnail_without_stationary_skip():
    texture = _texture()
    tracker = MinimapTracker()
    _warm(tracker, texture)
    assert tracker.step(_frame_with_texture(texture, 0, 0))["stationary"] is True
    # 해상도 변경 → 기준 프레임 재설정 경로. 같은 텍스처라도 정지로 오인하지 않는다.
    smaller = cv2.resize(_frame_with_texture(texture, 0, 0, 1280, 720), (1280, 720))
    state = tracker.step(smaller)
    assert state["stationary"] is False
    assert state["reason"] == "미니맵 추적 시작"


def test_clean_gray_is_preserved_when_map_open_transition_has_no_pedestal():
    """지도 열림 애니메이션 프레임이 닫힘 검증용 정상 월드 가드를 덮어쓰지 않는다."""
    texture = _texture()
    tracker = MinimapTracker()
    world = _frame_with_texture(texture, 0, 0)
    for _ in range(3):
        tracker.step(world)
    clean = tracker.last_clean_gray
    assert clean is not None and tracker._last_pedestal_hit is True

    # 받침이 없는 전환 프레임(미니맵 일부가 다른 지형/UI로 덮임). std는 유지된다.
    transition = world.copy()
    h, w = transition.shape[:2]
    circle = minimap_circle(w, h)
    cx, cy, r = int(circle["x"]), int(circle["y"]), int(circle["radius"])
    transition[cy - 40:cy + 40, cx - 40:cx + 40] = transition[
        cy - 40 + 50:cy + 40 + 50, cx - 40 + 50:cx + 40 + 50
    ]
    tracker.step(transition)
    assert tracker._last_pedestal_hit is False
    assert tracker.last_gray is not None
    assert tracker.last_clean_gray is clean  # 정상 월드 프레임 가드 보존
    # 리셋(지도 닫힘)과 재개에서는 정리한다.
    tracker.resume()
    assert tracker.last_clean_gray is None
    tracker.step(world)
    tracker.reset()
    assert tracker.last_clean_gray is None


def test_stationary_does_not_hide_hud_absence_gate(monkeypatch):
    texture = _texture()
    tracker = MinimapTracker()
    _warm(tracker, texture)
    frame = _frame_with_texture(texture, 0, 0)
    # 받침을 지워 HUD 부재를 만들고, 받침 미검출만으로는 바로 숨기지 않는
    # 기존 HUD/페이몬 게이트가 정지 경로에서도 그대로 동작해야 한다.
    h, w = frame.shape[:2]
    circle = minimap_circle(w, h)
    cv2.circle(frame, (int(round(circle["x"])), int(round(circle["y"]))),
               int(round(circle["radius"] * .35)), (90, 90, 90), -1)
    tracker._hud_last_hit_at = __import__("time").monotonic()
    state = tracker.step(frame)
    # 받침 미검출 첫 프레임은 tolerant하게 유지되지만 stationary 표시는 정직하게 false
    # 여도 되고(프레임 변경), HUD 게이트 상태는 유지된다.
    assert state["hud"] is True
