"""큰 지도 플레이어 마커 검출 테스트(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import pathlib
import sys

import cv2
import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from player_marker import find_player_marker  # noqa: E402


def _bgr(h: int, s: int, v: int) -> tuple[int, int, int]:
    pixel = np.uint8([[[h, s, v]]])
    return tuple(int(x) for x in cv2.cvtColor(pixel, cv2.COLOR_HSV2BGR)[0, 0])


def _marker_frame(w: int = 1920, h: int = 1080) -> tuple[np.ndarray, tuple[int, int]]:
    # 밝은 얼음 지형과 비슷한 청록 배경. 마커의 어두운 원판이 없으면 검출되면 안 된다.
    frame = np.full((h, w, 3), _bgr(95, 45, 225), np.uint8)
    rng = np.random.default_rng(11)
    noise = rng.integers(-12, 13, (h, w, 1), dtype=np.int16)
    frame = np.clip(frame.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    cx, cy = int(w * 0.62), int(h * 0.42)
    radius = max(12, int(round(w * 0.0148)))
    cv2.circle(frame, (cx, cy), int(radius * 1.25), _bgr(35, 150, 150), -1)  # 금빛 테두리
    cv2.circle(frame, (cx, cy), int(radius * 1.08), _bgr(100, 40, 25), -1)   # 어두운 원판
    arrow = np.array([
        [cx - int(radius * .55), cy - int(radius * .15)],
        [cx + int(radius * .65), cy],
        [cx - int(radius * .55), cy + int(radius * .15)],
        [cx - int(radius * .20), cy],
    ], np.int32)
    cv2.fillPoly(frame, [arrow], _bgr(95, 190, 235))
    return frame, (cx, cy)


def test_finds_player_marker_on_bright_map():
    frame, (cx, cy) = _marker_frame()
    found = find_player_marker(frame, work_width=960)
    assert found is not None
    assert abs(found["x"] - cx) <= 4
    assert abs(found["y"] - cy) <= 4
    assert found["score"] >= .55


def test_prefers_player_marker_over_waypoint_icon():
    frame, (cx, cy) = _marker_frame()
    # 어두운 테두리가 없는 작은 웨이포인트 아이콘.
    wx, wy = int(cx * .45), int(cy * 1.2)
    rr = max(8, int(round(frame.shape[1] * 0.006)))
    diamond = np.array([[wx, wy - rr], [wx + rr, wy], [wx, wy + rr], [wx - rr, wy]], np.int32)
    cv2.fillPoly(frame, [diamond], _bgr(95, 170, 230))
    found = find_player_marker(frame, work_width=960)
    assert found is not None
    assert abs(found["x"] - cx) <= 4 and abs(found["y"] - cy) <= 4


def _glow_marker_frame(cx: int, cy: int, w: int = 1920, h: int = 1080) -> np.ndarray:
    # 현재 인게임 스타일: 어두운 원판 없이 밝은 청록 화살표 + 옅은 발광.
    frame = np.full((h, w, 3), _bgr(95, 45, 225), np.uint8)
    rng = np.random.default_rng(17)
    noise = rng.integers(-10, 11, (h, w, 1), dtype=np.int16)
    frame = np.clip(frame.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    radius = max(12, int(round(w * 0.0148)))
    glow = np.array([
        [cx - int(radius * .95), cy - int(radius * .85)],
        [cx + int(radius * 1.25), cy - int(radius * .15)],
        [cx + int(radius * .35), cy + int(radius * .20)],
        [cx + int(radius * .80), cy + int(radius * .95)],
        [cx - int(radius * .95), cy + int(radius * .85)],
    ], np.int32)
    cv2.fillPoly(frame, [glow], _bgr(92, 55, 250))
    arrow = np.array([
        [cx - int(radius * .70), cy - int(radius * .55)],
        [cx + int(radius * .85), cy],
        [cx - int(radius * .70), cy + int(radius * .55)],
        [cx - int(radius * .20), cy],
    ], np.int32)
    cv2.fillPoly(frame, [arrow], _bgr(92, 170, 245))
    return frame


def test_finds_glow_arrow_player_marker_off_center():
    cx, cy = 480, 756  # 지도가 플레이어 중심으로 열리지 않은 경우
    frame = _glow_marker_frame(cx, cy)
    found = find_player_marker(frame, work_width=960)
    assert found is not None
    assert found["style"] == "glow"
    assert abs(found["x"] - cx) <= 6
    assert abs(found["y"] - cy) <= 6
    assert found["score"] >= .55


def test_rejects_desaturated_star_without_the_saturated_arrow():
    # 웨이포인트 별은 청록빛이지만 채도가 낮다. 마커로 오인하면 안 된다.
    frame = np.full((1080, 1920, 3), _bgr(95, 45, 225), np.uint8)
    cx, cy = 900, 500
    radius = 34
    for i in range(8):
        angle = i * np.pi / 4
        px = int(cx + radius * np.cos(angle))
        py = int(cy + radius * np.sin(angle))
        cv2.circle(frame, (px, py), 9, _bgr(102, 55, 250), -1)
    cv2.circle(frame, (cx, cy), 13, _bgr(102, 45, 255), -1)
    assert find_player_marker(frame, work_width=960) is None


def test_small_map_ui_anchor_is_not_mistaken_for_a_detail_panel():
    # 실제 큰 지도 자동 검출은 닫기·톱니 같은 작은 UI 사각형도 masked_regions로
    # 돌려준다. 이를 오른쪽 패널로 넘기면 그 x부터 화면 끝까지 지워져 중앙의
    # 플레이어 화살표가 사라진다.
    cx, cy = 960, 540
    frame = _glow_marker_frame(cx, cy)
    gear = {"x": 50, "y": 1000, "width": 91, "height": 80}
    found = find_player_marker(frame, panel_rect=gear, work_width=960)
    assert found is not None
    assert found["style"] == "glow"
    assert abs(found["x"] - cx) <= 6 and abs(found["y"] - cy) <= 6


def test_real_detail_panel_still_masks_its_icons():
    # 진짜 오른쪽 상세 패널은 기존처럼 지도가 아니므로 가린다.
    frame = _glow_marker_frame(1600, 540)
    panel = {"x": 1344, "y": 0, "width": 576, "height": 1080}
    assert find_player_marker(frame, panel_rect=panel, work_width=960) is None


def test_returns_none_without_a_marker():
    frame = np.full((1080, 1920, 3), _bgr(95, 45, 225), np.uint8)
    assert find_player_marker(frame, work_width=960) is None


def test_rejects_a_cyan_waypoint_without_the_gold_player_ring():
    frame = np.full((1080, 1920, 3), _bgr(95, 45, 225), np.uint8)
    cx, cy = 950, 500
    radius = 30
    cv2.circle(frame, (cx, cy), radius + 3, _bgr(100, 40, 25), -1)  # 어두운 원판만 있음
    diamond = np.array([[cx, cy - radius], [cx + radius, cy], [cx, cy + radius], [cx - radius, cy]], np.int32)
    cv2.fillPoly(frame, [diamond], _bgr(95, 190, 235))
    assert find_player_marker(frame, work_width=960) is None
