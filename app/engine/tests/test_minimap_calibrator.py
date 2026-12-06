"""큰 지도↔미니맵 지형 일치 자동 보정 테스트(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import pathlib
import sys

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from minimap_calibrator import MinimapCalibrator  # noqa: E402


def _map_texture(size: int = 1200) -> np.ndarray:
    rng = np.random.default_rng(23)
    base = rng.integers(40, 210, (size // 8, size // 8), dtype=np.uint8)
    gray = cv2.resize(base, (size, size), interpolation=cv2.INTER_CUBIC)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)
    img = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    for i in range(24):
        x0, y0 = rng.integers(0, size, 2).tolist()
        x1, y1 = rng.integers(0, size, 2).tolist()
        cv2.line(img, (int(x0), int(y0)), (int(x1), int(y1)), tuple(int(v) for v in rng.integers(20, 240, 3)), int(rng.integers(2, 7)))
    for i in range(18):
        p = rng.integers(20, size - 20, 2).tolist()
        cv2.circle(img, (int(p[0]), int(p[1])), int(rng.integers(8, 40)), tuple(int(v) for v in rng.integers(20, 240, 3)), -1)
    return img


@pytest.mark.parametrize("floor_id", [None, 349])
def test_recovers_minimap_scale_and_player_anchor_from_big_map_image(floor_id):
    big = _map_texture()
    size = big.shape[0]
    player = (700.0, 650.0)
    affine = [2.0, 0.0, 100.0, 0.0, 2.0, 100.0]  # big map capture px -> atlas, 2 atlas px/px
    radius = 180
    cx, cy = 300, 300
    true_scale = 1.5  # atlas px / minimap px
    k = true_scale / 2.0  # minimap px -> big map px
    model = np.array([[k, 0, player[0] - k * radius], [0, k, player[1] - k * radius]], np.float64)
    mini = cv2.warpAffine(big, model, (radius * 2, radius * 2), flags=cv2.WARP_INVERSE_MAP)
    frame = np.zeros_like(big)
    frame[cy - radius:cy + radius, cx - radius:cx + radius] = mini

    cal = MinimapCalibrator()
    assert cal.set_reference(
        frame_bgr=big, affine=affine, zoom=0.5, map_id=2, floor_id=floor_id,
        player={"x": player[0], "y": player[1], "radius": 28.0, "score": .9},
        panel_rect=None, captured_at=1,
    )
    result = cal.calibrate(frame, {"x": cx, "y": cy, "radius": radius}, dx=0, dy=0)
    assert result is not None and result["ok"] is True, result
    assert abs(result["scale"] - true_scale) / true_scale < 0.03
    assert abs(result["anchor_x"] - (player[0] * 2 + 100)) < 4
    assert abs(result["anchor_y"] - (player[1] * 2 + 100)) < 4
    assert result["inliers"] >= 14
    assert result["map_id"] == 2 and result["floor_id"] == floor_id
    # 성공한 기준 프레임은 즉시 비워 같은 세션에서 두 번 적용하지 않는다.
    assert cal.reference is None


def test_accepts_a_calibration_frame_after_the_player_moved():
    """지도를 닫고 조금 걸은 뒤에도 추적 이동량으로 중심 검증을 맞춘다."""
    big = _map_texture()
    size = big.shape[0]
    player = (700.0, 650.0)
    affine = [2.0, 0.0, 100.0, 0.0, 2.0, 100.0]
    radius = 180
    cx, cy = 300, 300
    true_scale = 1.5
    k = true_scale / 2.0
    dx, dy = 100.0, -70.0
    # 추적된 지형 이동량(dx,dy)만큼 플레이어는 반대 방향으로 움직였다.
    target = (player[0] - dx * k, player[1] - dy * k)
    model = np.array([[k, 0, target[0] - k * radius], [0, k, target[1] - k * radius]], np.float64)
    mini = cv2.warpAffine(big, model, (radius * 2, radius * 2), flags=cv2.WARP_INVERSE_MAP)
    frame = np.zeros_like(big)
    frame[cy - radius:cy + radius, cx - radius:cx + radius] = mini

    cal = MinimapCalibrator()
    assert cal.set_reference(
        frame_bgr=big, affine=affine, zoom=0.5, map_id=2, floor_id=None,
        player={"x": player[0], "y": player[1], "radius": 28.0, "score": .9},
        panel_rect=None, captured_at=1,
    )
    result = cal.calibrate(frame, {"x": cx, "y": cy, "radius": radius}, dx=dx, dy=dy)
    assert result is not None and result["ok"] is True, result
    assert abs(result["scale"] - true_scale) / true_scale < 0.03
    assert abs(result["anchor_x"] - (target[0] * 2 + 100)) < 5
    assert abs(result["anchor_y"] - (target[1] * 2 + 100)) < 5
    # 플레이어 마커 기대 위치도 이동량을 반영하므로 delta는 작아야 한다.
    assert result["delta"] is not None and result["delta"] < 4


def test_fails_cleanly_when_minimap_has_no_features():
    big = _map_texture()
    cal = MinimapCalibrator()
    cal.set_reference(
        frame_bgr=big, affine=[2.0, 0.0, 0.0, 0.0, 2.0, 0.0], zoom=0.5, map_id=2,
        floor_id=None, player=None, panel_rect=None, captured_at=1,
    )
    frame = np.zeros_like(big)
    result = cal.calibrate(frame, {"x": 300, "y": 300, "radius": 180}, dx=0, dy=0)
    assert result is not None and result["ok"] is False
    assert "특징점" in result["reason"]
