"""미니맵 HUD 기하와 지형 이동 추적 테스트(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import sys
import pathlib

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from minimap_tracker import MAX_BLANK_FRAMES, MAX_FAILURES, MinimapTracker, minimap_circle  # noqa: E402


def _frame_with_texture(texture: np.ndarray, dx: float, dy: float, w: int = 1920, h: int = 1080) -> np.ndarray:
    circle = minimap_circle(w, h)
    r = int(round(circle["radius"]))
    x0 = int(round(circle["x"])) - r
    y0 = int(round(circle["y"])) - r
    frame = np.zeros((h, w, 3), np.uint8)
    matrix = np.float32([[1, 0, dx], [0, 1, dy]])
    moved = cv2.warpAffine(texture, matrix, (r * 2, r * 2), borderMode=cv2.BORDER_REFLECT)
    frame[y0:y0 + r * 2, x0:x0 + r * 2] = moved
    # 고정 HUD(플레이어 화살표·아이콘)는 프레임 사이에 움직이지 않는다.
    center = (x0 + r, y0 + r)
    cv2.circle(frame, center, max(6, int(r * .18)), (230, 230, 230), -1)
    cv2.circle(frame, (x0 + int(r * .28), y0 + int(r * .25)), max(6, int(r * .2)), (120, 90, 60), -1)
    cv2.circle(frame, (x0 + int(r * 1.7), y0 + int(r * .3)), max(6, int(r * .18)), (220, 220, 220), -1)
    return frame


def _texture(size: int = 400) -> np.ndarray:
    rng = np.random.default_rng(7)
    noise = rng.integers(0, 256, (size // 2, size // 2, 3), dtype=np.uint8)
    texture = cv2.resize(noise, (size, size), interpolation=cv2.INTER_CUBIC)
    for _ in range(40):
        p = rng.integers(0, size, 2)
        cv2.circle(texture, (int(p[0]), int(p[1])), int(rng.integers(6, 24)), tuple(int(v) for v in rng.integers(0, 256, 3)), -1)
    return texture


def test_minimap_geometry_matches_measured_1080p_hud():
    c = minimap_circle(1920, 1080)
    assert 160 <= c["x"] <= 180
    assert 118 <= c["y"] <= 132
    assert 95 <= c["radius"] <= 105


def test_minimap_geometry_scales_with_width_on_a_tall_window():
    # 3456×2234 Retina 실측: 원은 height가 아니라 16:9 폭 기준으로 커진다.
    c = minimap_circle(3456, 2234)
    assert c["x"] == pytest.approx(302.4, abs=2)
    assert c["y"] == pytest.approx(225.0, abs=2)
    assert c["radius"] == pytest.approx(180.0, abs=2)


def test_tracker_accumulates_translational_minimap_movement():
    texture = _texture()
    tracker = MinimapTracker()
    # warmup 2 frames + 기준 프레임. 이후 한 프레임당 (6,-4)씩 지형이 이동한다.
    states = [tracker.step(_frame_with_texture(texture, 0, 0)) for _ in range(3)]
    assert states[-1]["visible"] is True
    assert states[-1]["lost"] is False
    state = tracker.step(_frame_with_texture(texture, 6, -4))
    assert state["lost"] is False
    assert state["dx"] == pytest.approx(6, abs=1.5)
    assert state["dy"] == pytest.approx(-4, abs=1.5)
    state = tracker.step(_frame_with_texture(texture, 12, -8))
    assert state["dx"] == pytest.approx(12, abs=2.5)
    assert state["dy"] == pytest.approx(-8, abs=2.5)


def test_reset_starts_a_new_tracking_session_for_anchor_rebasing():
    tracker = MinimapTracker()
    tracker.step(_frame_with_texture(_texture(), 0, 0))
    first = tracker.session
    tracker.reset()
    assert tracker.session == first + 1
    assert tracker.dx == 0 and tracker.dy == 0
    # 이미 비어 있는 상태를 반복 reset해도 세션이 매 프레임 바뀌지 않는다.
    tracker.reset()
    assert tracker.session == first + 1
    # 지도 닫힘 경계는 상태가 비어 있어도 앱 재기준화를 위해 강제로 올린다.
    tracker.reset(force_session=True)
    assert tracker.session == first + 2


def test_black_or_absent_minimap_is_hidden_without_claiming_a_position():
    tracker = MinimapTracker()
    state = tracker.step(np.zeros((1080, 1920, 3), np.uint8))
    assert state["visible"] is False
    assert state["lost"] is False


def test_long_minimap_absence_invalidates_the_old_anchor():
    # 텔레포트 로딩처럼 미니맵이 잠시 사라졌다가 다른 장소에서 돌아오는 경우.
    tracker = MinimapTracker()
    for _ in range(MAX_BLANK_FRAMES):
        state = tracker.step(np.zeros((1080, 1920, 3), np.uint8))
    assert state["visible"] is False
    assert state["lost"] is True
    # 이후 미니맵이 돌아와도 큰 지도 재개방 전에는 위치를 주장하지 않는다.
    frame = _frame_with_texture(_texture(), 0, 0)
    state = tracker.step(frame)
    assert state["visible"] is True
    assert state["lost"] is True


def test_repeated_flow_failures_eventually_mark_tracking_lost():
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(_frame_with_texture(texture, 0, 0))
    # 실제 화면에서 특징점이 사라지는 상황을 모사한다.
    tracker._flow_delta = lambda gray, mask, radius: None  # type: ignore[method-assign]
    state = {}
    for _ in range(MAX_FAILURES):
        state = tracker.step(_frame_with_texture(texture, 0, 0))
    assert state.get("lost") is True


def test_resume_after_minimize_keeps_anchor_and_rebases_tracking_frame():
    """최소화 복귀 첫 프레임은 이전 화면과 비교하지 않고 같은 세션으로 잇는다."""
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(_frame_with_texture(texture, 0, 0))
    tracker.step(_frame_with_texture(texture, 6, -4))
    dx, dy, session = tracker.dx, tracker.dy, tracker.session
    assert tracker.prev_gray is not None

    tracker.resume()
    assert tracker.session == session
    assert tracker.dx == pytest.approx(dx) and tracker.dy == pytest.approx(dy)
    assert tracker.prev_gray is None

    # 복귀 직후 화면이 크게 바뀌어도(로딩/검은 화면) 점프로 누적하지 않는다.
    state = tracker.step(_frame_with_texture(texture, 240, -180))
    assert state["visible"] is True and state["lost"] is False
    assert state["dx"] == pytest.approx(dx, abs=.01) and state["dy"] == pytest.approx(dy, abs=.01)
    assert tracker.session == session

    # 유효 프레임 뒤에 로딩 화면으로 크게 점프해도 유예 동안은 끊기지 않는다.
    tracker.step(_frame_with_texture(texture, 0, 0))
    tracker.step(_frame_with_texture(texture, 0, 0))
    state = tracker.step(_frame_with_texture(texture, 260, 200))
    assert state["visible"] is True and state["lost"] is False
    # 로딩 화면의 특징점이 일부 작은 이동으로 잡혀도 큰 점프로 끊기지는 않는다.
    assert abs(state["dx"] - dx) < 10 and abs(state["dy"] - dy) < 10


def test_resume_tolerates_long_black_screen_without_hiding_markers(monkeypatch):
    """복귀 직후 몇 초간 이어지는 검은 화면도 마커를 숨기지 않는다."""
    clock = [100.0]
    monkeypatch.setattr('minimap_tracker.time.monotonic', lambda: clock[0])
    tracker = MinimapTracker()
    tracker.visible = True
    tracker.resume()  # 105초까지 재개 유예
    for _ in range(20):  # 4초 동안 검은 화면
        clock[0] += 0.2
        state = tracker.step(np.zeros((1080, 1920, 3), np.uint8))
        assert state["visible"] is True and state["lost"] is False
    # 유예가 끝난 뒤에도 계속 검은 화면이면 평소처럼 숨긴다.
    clock[0] = 106.0
    state = tracker.step(np.zeros((1080, 1920, 3), np.uint8))
    assert state["visible"] is False and state["lost"] is False
