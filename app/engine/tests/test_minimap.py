"""미니맵 HUD 기하와 지형 이동 추적 테스트(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import sys
import pathlib

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from minimap_tracker import (  # noqa: E402
    MAX_BLANK_FRAMES,
    MAX_FAILURES,
    POST_CLOSE_GRACE_SECONDS,
    MinimapScaleChecker,
    MinimapTracker,
    detect_player_center,
    match_close_terrain,
    minimap_circle,
    terrain_shift,
)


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
    # 받침은 실제 HUD 색(밝은 청록 원판)으로 그려 HUD 게이트 검출을 통과시킨다.
    center = (x0 + r, y0 + r)
    cv2.circle(frame, center, max(6, int(r * .15)), (240, 242, 148), -1)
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


def _frame_with_player_base(base: tuple[int, int], *, w: int = 1920, h: int = 1080) -> np.ndarray:
    """공식 원 중심과 다른 위치에 실제 플레이어 받침을 그린 월드 프레임."""
    texture = _texture()
    circle = minimap_circle(w, h)
    r = int(round(circle["radius"]))
    x0 = int(round(circle["x"])) - r
    y0 = int(round(circle["y"])) - r
    frame = np.zeros((h, w, 3), np.uint8)
    frame[y0:y0 + r * 2, x0:x0 + r * 2] = texture[:r * 2, :r * 2]
    # 받침(밝은 청록 원판) + 회전 화살표. 실캡처 색을 그대로 쓴다.
    bx, by = base
    cv2.circle(frame, (bx, by), max(6, int(r * .15)), (240, 242, 148), -1)
    cv2.circle(frame, (bx, by), max(6, int(r * .15)), (255, 255, 255), 2)
    cv2.fillPoly(frame, [np.array([[bx - 14, by - 22], [bx + 6, by - 34], [bx + 4, by - 12]], np.int32)], (219, 214, 32))
    return frame


def test_player_center_detects_the_bright_base_not_the_formula_center():
    frame = _frame_with_player_base((188, 148))
    center = detect_player_center(frame)
    assert center is not None
    assert center[0] == pytest.approx(188, abs=2)
    assert center[1] == pytest.approx(148, abs=2)


def test_player_center_is_none_without_a_player_base():
    assert detect_player_center(np.zeros((1080, 1920, 3), np.uint8)) is None


def _snow_frame(seed: int = 21) -> np.ndarray:
    """설원 미니맵처럼 밝은 청록/흰색 지형만 있는 프레임(플레이어 받침 없음)."""
    rng = np.random.default_rng(seed)
    hsv = np.zeros((300, 300, 3), np.uint8)
    hsv[:, :, 0] = rng.integers(96, 109, (300, 300), dtype=np.uint8)
    hsv[:, :, 1] = rng.integers(30, 96, (300, 300), dtype=np.uint8)
    hsv[:, :, 2] = rng.integers(170, 231, (300, 300), dtype=np.uint8)
    frame = np.zeros((1080, 1920, 3), np.uint8)
    frame[0:300, 0:300] = cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)
    return frame


def test_player_center_ignores_snow_terrain_and_finds_real_arrow_color():
    """설원 청록 지형 전체를 받침으로 오인하지 않고 실제 화살표만 찾는다."""
    snow = _snow_frame()
    assert detect_player_center(snow) is None
    # 실제 캡처에서 관측된 화살표 색(BGR 250,204,94 / HSV 약 99,159,250).
    cv2.circle(snow, (168, 125), 15, (250, 204, 94), -1)
    center = detect_player_center(snow)
    assert center is not None
    assert center[0] == pytest.approx(168, abs=2)
    assert center[1] == pytest.approx(125, abs=2)


def test_tracker_reports_the_detected_player_center_for_mask_only():
    frame = _frame_with_player_base((188, 148))
    tracker = MinimapTracker()
    state = None
    for _ in range(3):
        state = tracker.step(frame)
    assert state is not None
    # 투영 원은 지형 중심(공식)을 유지한다. 플레이어 받침은 마스크에만 쓴다.
    base = minimap_circle(1920, 1080)
    assert state["circle"]["x"] == pytest.approx(base["x"], abs=.5)
    assert state["circle"]["y"] == pytest.approx(base["y"], abs=.5)
    assert state["center"]["x"] == pytest.approx(188, abs=2)
    assert state["center"]["y"] == pytest.approx(148, abs=2)
    assert state["center"]["source"] == "player"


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


def _frame_without_pedestal(texture: np.ndarray) -> np.ndarray:
    """미니맵 영역을 패널 색으로 덮은 프레임 — ESC 메뉴처럼 받침 탐색 영역 전체가 가려진 화면."""
    frame = _frame_with_texture(texture, 0, 0)
    circle = minimap_circle(1920, 1080)
    r = int(round(circle["radius"]))
    span = max(72, int(round(r * 0.85)))  # detect_player_center 탐색 범위와 동일
    cx, cy = int(round(circle["x"])), int(round(circle["y"]))
    frame[max(0, cy - span):cy + span, max(0, cx - span):cx + span] = (70, 60, 90)
    return frame


def test_hud_absence_hides_without_lost_and_resumes(monkeypatch):
    """메뉴 화면(받침 없음)에서는 lost를 만들지 않고 숨기며, 복귀 시 바로 이어진다."""
    clock = [100.0]
    monkeypatch.setattr('minimap_tracker.time.monotonic', lambda: clock[0])
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(4):
        state = tracker.step(_frame_with_texture(texture, 0, 0))
    assert state["visible"] is True and state["hud"] is True and state["lost"] is False

    hudless = _frame_without_pedestal(texture)
    for _ in range(6):
        clock[0] += 0.2
        state = tracker.step(hudless)
    assert state["visible"] is False and state["hud"] is False and state["lost"] is False

    # HUD가 돌아오면 lost 없이 즉시 복귀한다.
    state = tracker.step(_frame_with_texture(texture, 0, 0))
    assert state["visible"] is True and state["hud"] is True and state["lost"] is False


def test_hud_absence_tolerates_brief_pedestal_miss(monkeypatch):
    """짧은 받침 검출 실패(0.5초 미만)로는 숨기지 않는다."""
    clock = [100.0]
    monkeypatch.setattr('minimap_tracker.time.monotonic', lambda: clock[0])
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(_frame_with_texture(texture, 0, 0))
    clock[0] += 0.2
    state = tracker.step(_frame_without_pedestal(texture))
    assert state["visible"] is True and state["lost"] is False
    state = tracker.step(_frame_with_texture(texture, 0, 0))
    assert state["visible"] is True and state["hud"] is True


def test_world_confirmed_pedestal_miss_never_triggers_hud_absence(monkeypatch):
    """전체 검출기가 월드 HUD를 확인한 프레임에서는 받침 미검출로 숨지 않는다."""
    clock = [100.0]
    monkeypatch.setattr('minimap_tracker.time.monotonic', lambda: clock[0])
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(4):
        state = tracker.step(_frame_with_texture(texture, 0, 0), hud_confirmed=True)
    assert state["visible"] is True and state["hud"] is True
    hudless = _frame_without_pedestal(texture)
    for _ in range(12):
        clock[0] += 0.2
        state = tracker.step(hudless, hud_confirmed=True)
        assert state["visible"] is True and state["hud"] is True and state["lost"] is False
    # 전체 검출기가 월드 HUD를 확인하지 못한 화면(메뉴)에서는 같은 받침 미검출이 숨긴다.
    for _ in range(6):
        clock[0] += 0.2
        state = tracker.step(hudless, hud_confirmed=False)
    assert state["visible"] is False and state["hud"] is False and state["lost"] is False


def test_map_close_wait_holds_anchor_through_long_loading_screens(monkeypatch):
    """지도 닫힘 뒤 텔레포트 로딩이 길어도 앵커를 버리지 않고 월드 복귀를 기다린다."""
    clock = [100.0]
    monkeypatch.setattr('minimap_tracker.time.monotonic', lambda: clock[0])
    tracker = MinimapTracker()
    texture = _texture()
    for _ in range(3):
        tracker.step(_frame_with_texture(texture, 0, 0))
    tracker.reset(force_session=True)
    tracker.grace(POST_CLOSE_GRACE_SECONDS)
    blank = np.zeros((1080, 1920, 3), np.uint8)
    art = np.full((1080, 1920, 3), 210, np.uint8)
    art[:400, :600] = (30, 120, 200)
    art[:, ::40] = (60, 60, 60)
    assert detect_player_center(art) is None
    # 기존 2초 유예를 넘겨도 로딩 화면 프레임은 lost/blank로 누적하지 않는다.
    for i in range(40):
        clock[0] += .25
        state = tracker.step(blank if i % 2 == 0 else art, map_close_wait=True)
        assert state["visible"] is False and state["lost"] is False
        assert state["reason"] == "미니맵 준비 중"
        assert state["dx"] == 0 and state["dy"] == 0
    assert clock[0] - 100.0 >= 9.0
    # 실제 월드 미니맵이 돌아오면 같은 추적기 세션으로 바로 재개한다.
    state = tracker.step(_frame_with_texture(texture, 0, 0), map_close_wait=True)
    assert state["visible"] is True and state["lost"] is False
    for _ in range(3):
        state = tracker.step(_frame_with_texture(texture, 0, 0), map_close_wait=True)
    assert state["visible"] is True and state["lost"] is False
    assert state["warmup"] == 0


def test_post_close_grace_tolerates_transition_blackout(monkeypatch):
    """지도 닫힘 직후 검은 전환 프레임이 이어져도 마커를 곧바로 지우지 않는다."""
    clock = [100.0]
    monkeypatch.setattr('minimap_tracker.time.monotonic', lambda: clock[0])
    tracker = MinimapTracker()
    tracker.reset(force_session=True)
    tracker.grace(POST_CLOSE_GRACE_SECONDS)
    tracker.visible = True
    # 유예 동안에는 blank 프레임이 5개를 넘어도 lost로 확정하지 않는다.
    for _ in range(MAX_BLANK_FRAMES + 4):
        clock[0] += 0.2
        state = tracker.step(np.zeros((1080, 1920, 3), np.uint8))
        assert state["visible"] is True and state["lost"] is False
    # 유예가 끝난 뒤에도 계속 검은 화면이면 평소처럼 숨긴다.
    clock[0] = 102.1
    for _ in range(MAX_BLANK_FRAMES):
        state = tracker.step(np.zeros((1080, 1920, 3), np.uint8))
    assert state["visible"] is False and state["lost"] is True


def test_repeated_flow_failures_eventually_mark_tracking_lost():
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(_frame_with_texture(texture, 0, 0))
    # 실제 화면에서 특징점이 사라지는 상황을 모사한다.
    # 동일 프레임은 정지 게이트로 광류를 생략하므로 실패 경로 검증에서는 게이트를 끈다.
    tracker.stationary_threshold = -1.0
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


def test_hold_keeps_track_and_discards_map_open_animation_frames():
    """지도 열림 애니메이션 프레임은 이동량으로 누적하지 않는다."""
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(_frame_with_texture(texture, 0, 0))
    tracker.step(_frame_with_texture(texture, 8, -5))
    dx, dy, session = tracker.dx, tracker.dy, tracker.session

    tracker.hold(reason="지도 여는 중")
    assert tracker.dx == pytest.approx(dx) and tracker.dy == pytest.approx(dy)
    assert tracker.session == session
    assert tracker.prev_gray is None
    assert tracker.reason == "지도 여는 중"

    # 지도 UI가 미니맵을 덮으며 만든 큰 이동은 warmup 프레임에 흡수되고
    # 앱에 전달되는 dx/dy에는 더해지지 않는다.
    state = tracker.step(_frame_with_texture(texture, 80, -70))
    assert state["dx"] == pytest.approx(dx, abs=.01)
    assert state["dy"] == pytest.approx(dy, abs=.01)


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


# --- 동적 배율·위치 보정 ---------------------------------------------------



class _Clock:
    def __init__(self, value: float = 100.0) -> None:
        self.value = value

    def __call__(self) -> float:
        return self.value


def _scale_roi(gray: np.ndarray, z: float) -> np.ndarray:
    h, w = gray.shape[:2]
    matrix = np.float32([[z, 0, w / 2 * (1 - z)], [0, z, h / 2 * (1 - z)]])
    return cv2.warpAffine(gray, matrix, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)


FIXTURE_SEQUENCE = pathlib.Path(__file__).resolve().parents[3] / 'research/fixtures/live-2026-12-08/minimap/sequence'


def _fixture_roi(name: str) -> np.ndarray:
    """3456×2234 실캡처 픽스처의 미니맵 360×360 ROI."""
    path = FIXTURE_SEQUENCE / name
    if not path.exists():
        pytest.skip(f'fixture 없음: {path}')
    image = cv2.imread(str(path))
    # 픽스처는 640×640 미니맵 크롭이다. 3456 기준 원 (302,225,r180)을 쓴다.
    return cv2.cvtColor(image[45:405, 122:482], cv2.COLOR_BGR2GRAY)


def test_fast_guard_does_not_flag_a_stationary_minimap():
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(6):
        tracker.step(_frame_with_texture(texture, 0, 0))
    assert tracker.last_frame_scale == pytest.approx(1.0, abs=.03)
    assert tracker.consume_scale_suspect() is False


def _gray_roi(size: int = 200) -> np.ndarray:
    return cv2.cvtColor(_texture()[:size, :size], cv2.COLOR_BGR2GRAY)


def _frame_with_scaled_texture(texture: np.ndarray, z: float, w: int = 1920, h: int = 1080) -> np.ndarray:
    circle = minimap_circle(w, h)
    r = int(round(circle["radius"]))
    x0 = int(round(circle["x"])) - r
    y0 = int(round(circle["y"])) - r
    frame = np.zeros((h, w, 3), np.uint8)
    frame[y0:y0 + r * 2, x0:x0 + r * 2] = _scale_roi(texture[:r * 2, :r * 2], z)
    center = (x0 + r, y0 + r)
    cv2.circle(frame, center, max(6, int(r * .15)), (240, 242, 148), -1)
    cv2.circle(frame, (x0 + int(r * .28), y0 + int(r * .25)), max(6, int(r * .2)), (120, 90, 60), -1)
    return frame


def test_fast_guard_flags_smooth_zoom_or_lk_fallback():
    texture = _texture()
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(_frame_with_scaled_texture(texture, 1.0))
    # LK가 추적 가능한 완만한 확대. 두 프레임 연속 |log z|가 임계값을 넘거나,
    # LK 대응점이 부족해 phase 보조 경로로 떨어지면 의심으로 표시한다.
    tracker.step(_frame_with_scaled_texture(texture, 1.08))
    tracker.step(_frame_with_scaled_texture(texture, 1.17))
    assert tracker.consume_scale_suspect() is True


def test_fast_guard_estimates_per_frame_scale_from_correspondences():
    tracker = MinimapTracker()
    rng = np.random.default_rng(11)
    src = rng.uniform(40, 160, (120, 2)).astype(np.float32)
    center = np.array([100, 100], np.float32)
    for z in (1.02, 1.08, 1.2):
        dst = (src - center) * z + center
        tracker._update_scale_guard(src, dst)
        assert tracker.last_frame_scale == pytest.approx(z, abs=.01)


def test_scale_checker_ignores_an_unchanged_minimap():
    roi = _gray_roi()
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    assert checker.set_reference(roi, dx=0, dy=0, session=1, map_id=2, floor_id=None)
    clock.value += 2.0
    assert checker.maybe_check(roi, dx=0, dy=0, session=1, map_id=2, floor_id=None, trigger='periodic') is None
    assert checker.last_result is not None
    assert checker.last_result["ok"] is True and checker.last_result["corrected"] is False


def test_scale_checker_detects_position_only_movement():
    roi = _gray_roi()
    moved = cv2.warpAffine(roi, np.float32([[1, 0, 20], [0, 1, -6]]), (200, 200), borderMode=cv2.BORDER_REFLECT)
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    checker.set_reference(roi, dx=0, dy=0, session=1, map_id=2, floor_id=None)
    clock.value += 2.0
    payload = checker.maybe_check(moved, dx=0, dy=0, session=1, map_id=2, floor_id=None, trigger='periodic')
    assert payload is not None
    assert payload["scale_factor"] == pytest.approx(1.0, abs=.02)
    assert payload["center_shift"][0] == pytest.approx(20, abs=2)
    assert payload["center_shift"][1] == pytest.approx(-6, abs=2)


def test_scale_checker_reports_a_synthetic_2x_zoom():
    roi = _gray_roi()
    zoomed = _scale_roi(roi, 2.0)
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    checker.set_reference(roi, dx=0, dy=0, session=1, map_id=2, floor_id=None)
    clock.value += 2.0
    payload = checker.maybe_check(zoomed, dx=0, dy=0, session=1, map_id=2, floor_id=None, trigger='fast_guard')
    assert payload is not None
    assert payload["scale_factor"] == pytest.approx(2.0, abs=.03)
    assert abs(payload["center_shift"][0]) < 2 and abs(payload["center_shift"][1]) < 2
    assert payload["reference_track"] == {"dx": 0.0, "dy": 0.0}


def test_scale_checker_matches_a_real_fixture_second_apart():
    first = _fixture_roi('seq_0001.jpg')
    second = _fixture_roi('seq_0021.jpg')
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    checker.set_reference(first, dx=0, dy=0, session=3, map_id=2, floor_id=None)
    clock.value += 2.0
    payload = checker.maybe_check(second, dx=0, dy=0, session=3, map_id=2, floor_id=None, trigger='periodic')
    assert payload is not None
    assert payload["method"] == 'sift'
    assert payload["scale_factor"] == pytest.approx(1.0, abs=.01)
    assert payload["inliers"] >= 100
    assert payload["reference_session"] == 3


def test_scale_checker_handles_a_real_fixture_3x_zoom_via_orb_fallback():
    first = _fixture_roi('seq_0001.jpg')
    second = _scale_roi(_fixture_roi('seq_0021.jpg'), 3.0)
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    checker.set_reference(first, dx=0, dy=0, session=4, map_id=2, floor_id=None)
    clock.value += 2.0
    payload = checker.maybe_check(second, dx=0, dy=0, session=4, map_id=2, floor_id=None, trigger='fast_guard')
    assert payload is not None
    assert payload["scale_factor"] == pytest.approx(3.0, abs=.05)
    assert payload["inliers"] >= 20
    assert payload["method"] in ('sift', 'orb')


def test_scale_checker_resets_reference_on_shape_or_session_change():
    roi = _gray_roi()
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    checker.set_reference(roi, dx=5, dy=-2, session=1, map_id=2, floor_id=None)
    reference = checker.reference
    clock.value += 2.0
    assert checker.maybe_check(roi, dx=0, dy=0, session=2, map_id=2, floor_id=None) is None
    assert checker.reference is not reference
    assert checker.reference["session"] == 2
    # 프레임 크기가 바뀌어도 이전 기준을 재사용하지 않는다.
    reference = checker.reference
    clock.value += 2.0
    assert checker.maybe_check(roi[:160, :160], dx=0, dy=0, session=2, map_id=2, floor_id=None) is None
    assert checker.reference is not reference


def test_scale_checker_backs_off_when_matching_fails():
    roi = _gray_roi()
    noise = np.random.default_rng(3).integers(0, 256, (200, 200), dtype=np.uint8)
    clock = _Clock()
    checker = MinimapScaleChecker(clock=clock)
    checker.set_reference(roi, dx=0, dy=0, session=1, map_id=2, floor_id=None)
    clock.value += 2.0
    assert checker.maybe_check(noise, dx=0, dy=0, session=1, map_id=2, floor_id=None, trigger='periodic') is None
    assert checker.last_result["ok"] is False
    assert checker.last_result["reason"] == 'match_failed'
    # backoff 전에는 주기 체크를 다시 시도하지 않는다.
    assert checker.maybe_check(noise, dx=0, dy=0, session=1, map_id=2, floor_id=None, trigger='periodic') is None


def test_scale_checker_clear_drops_the_reference():
    roi = _gray_roi()
    checker = MinimapScaleChecker(clock=_Clock())
    checker.set_reference(roi, dx=0, dy=0, session=1, map_id=2, floor_id=None)
    assert checker.has_reference is True
    checker.clear('map_close')
    assert checker.has_reference is False


def test_close_terrain_match_reports_movement_and_rejects_teleport():
    texture = _texture()
    ref = cv2.cvtColor(texture, cv2.COLOR_BGR2GRAY)
    moved = cv2.warpAffine(
        ref, np.float32([[1, 0, 7], [0, 1, -5]]), (ref.shape[1], ref.shape[0]),
        borderMode=cv2.BORDER_REFLECT,
    )
    result = match_close_terrain(ref, moved)
    assert result is not None and result["same"] is True
    assert result["method"] == "sift"
    assert result["inliers"] >= 18
    assert result["center_shift"] == pytest.approx((7, -5), abs=1.5)

    rng = np.random.default_rng(11)
    other = cv2.resize(
        rng.integers(0, 256, (ref.shape[0] // 2, ref.shape[1] // 2), dtype=np.uint8),
        (ref.shape[1], ref.shape[0]), interpolation=cv2.INTER_CUBIC,
    )
    result = match_close_terrain(ref, other)
    assert result is not None and result["same"] is False

    # 크기가 다르면 비교 자체가 불가능하다(해상도 변경 등).
    assert match_close_terrain(ref, ref[:100, :100]) is None


def test_close_terrain_match_accepts_identical_low_texture_frames():
    featureless = np.full((100, 100), 40, np.uint8)
    result = match_close_terrain(featureless, featureless.copy())
    assert result is not None and result["same"] is True
    assert result["method"] == "ncc"
    assert result["center_shift"] == (0.0, 0.0)


def test_terrain_shift_matches_lk_convention():
    """terrain_shift의 center_shift는 LK 누적 dx/dy와 같은 방향 규약이다."""
    texture = _texture()
    ref = cv2.cvtColor(texture, cv2.COLOR_BGR2GRAY)
    moved = cv2.warpAffine(
        ref, np.float32([[1, 0, 12], [0, 1, -7]]), (ref.shape[1], ref.shape[0]),
        borderMode=cv2.BORDER_REFLECT,
    )
    result = terrain_shift(ref, moved)
    assert result is not None
    assert result["center_shift"] == pytest.approx((12, -7), abs=1.5)

    identical = terrain_shift(ref, ref.copy())
    assert identical is not None
    assert identical["center_shift"] == pytest.approx((0.0, 0.0), abs=1.0)

    # 크기가 다르면 비교할 수 없다.
    assert terrain_shift(ref, ref[:100, :100]) is None
    assert terrain_shift(None, ref) is None
