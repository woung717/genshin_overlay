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


def test_recovers_when_minimap_is_zoomed_out_relative_to_big_map():
    """1× 미니맵이 축소된 큰 지도보다 픽셀 밀도가 낮은 경우(배율 비 ~2배)도 맞춘다."""
    big = _map_texture(1800)
    radius = 180
    cx = cy = 300
    true_scale = 1.5  # atlas px / minimap px
    linear = 0.75      # atlas px / big-map px -> minimap pixel scale ratio ~2x
    player = (900.0, 900.0)
    affine = [linear, 0.0, 100.0, 0.0, linear, 100.0]
    k = true_scale / linear  # minimap px -> big map px = 2.0
    model = np.array([[k, 0, player[0] - k * radius],
                      [0, k, player[1] - k * radius]], np.float64)
    mini = cv2.warpAffine(big, model, (radius * 2, radius * 2), flags=cv2.WARP_INVERSE_MAP)
    frame = np.zeros_like(big)
    frame[cy - radius:cy + radius, cx - radius:cx + radius] = mini

    cal = MinimapCalibrator()
    assert cal.set_reference(
        frame_bgr=big, affine=affine, zoom=1 / linear, map_id=2, floor_id=None,
        player={"x": player[0], "y": player[1], "radius": 28.0, "score": .9},
        panel_rect=None, captured_at=1,
    )
    result = cal.calibrate(frame, {"x": cx, "y": cy, "radius": radius}, dx=0, dy=0)
    assert result is not None and result["ok"] is True, result
    assert abs(result["scale"] - true_scale) / true_scale < 0.03
    assert result["inliers"] >= 14


def test_recovers_3x_zoomed_minimap_when_big_map_is_zoomed_out():
    """3× 확대 미니맵 + 축소된 큰 지도(zoom 2.30) 조합도 보정한다.

    실제 실패 로그: 미니맵 scale≈0.278, 큰 지도 affine 선형 배율≈0.435
    (zoom 2.30). 미니맵 크롭이 플레이어 주변 큰 지도 영역의 일부만 담으므로
    좁은 크롭과 사다리 배율 프리스케일이 필요하다.
    """
    big = _map_texture(1920)[:1241, :1920]
    h, w = big.shape[:2]
    radius = 100
    cx, cy = 168, 125
    player = (960.0, 620.0)
    linear = 1.0 / 2.30  # atlas px / big-map capture px
    affine = [linear, 0.0, 0.0, 0.0, linear, 0.0]
    true_scale = 0.833 / 3.0
    k = true_scale / linear
    model = np.array([[k, 0, player[0] - k * radius],
                      [0, k, player[1] - k * radius]], np.float64)
    mini = cv2.warpAffine(big, model, (radius * 2, radius * 2), flags=cv2.WARP_INVERSE_MAP)
    frame = np.zeros_like(big)
    frame[cy - radius:cy + radius, cx - radius:cx + radius] = mini

    cal = MinimapCalibrator()
    assert cal.set_reference(
        frame_bgr=big, affine=affine, zoom=2.30, map_id=2, floor_id=None,
        player={"x": player[0], "y": player[1], "radius": 28.4, "score": .9},
        panel_rect=None, captured_at=1,
    )
    result = cal.calibrate(frame, {"x": cx, "y": cy, "radius": radius}, dx=0, dy=0)
    assert result is not None and result["ok"] is True, result
    assert abs(result["scale"] - true_scale) / true_scale < 0.03
    assert abs(result["anchor_x"] - player[0] * linear) < 4
    assert abs(result["anchor_y"] - player[1] * linear) < 4
    assert result["inliers"] >= 14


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


class _FakeClock:
    """테스트용 단조 시계: now를 직접 옮긴다."""

    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


def _set_reference(cal, big, player=None):
    cal.set_reference(
        frame_bgr=big, affine=[2.0, 0.0, 0.0, 0.0, 2.0, 0.0], zoom=0.5, map_id=2,
        floor_id=None, player=player, panel_rect=None, captured_at=1,
    )


def test_retry_budget_spends_attempts_with_spacing_not_per_frame():
    """첫 시도는 즉시, 이후 시도는 간격을 두고, 간격 미달 호출은 예산을 쓰지 않는다."""
    big = _map_texture()
    clock = _FakeClock()
    cal = MinimapCalibrator(max_attempts=3, retry_interval=0.8, clock=clock)
    _set_reference(cal, big, player={"x": 700.0, "y": 650.0, "radius": 28.0, "score": .9})
    frame = np.zeros_like(big)  # 특징점 없는 미니맵 → 지형 일치 실패(재시도 가능)
    circle = {"x": 300, "y": 300, "radius": 180}

    first = cal.calibrate(frame, circle, dx=0, dy=0)
    assert first is not None and first["ok"] is False
    assert cal.attempts == 1 and cal.has_reference

    # 간격(0.8s) 미달의 연속 호출은 시도하지 않는다: 결과 None, 예산 불변.
    clock.now += 0.1
    assert cal.calibrate(frame, circle) is None
    clock.now += 0.2
    assert cal.calibrate(frame, circle) is None
    assert cal.attempts == 1 and cal.has_reference

    # 간격이 지나면 다시 시도한다.
    clock.now += 0.55
    second = cal.calibrate(frame, circle)
    assert second is not None and second["ok"] is False
    assert cal.attempts == 2 and cal.has_reference

    # 예산 소진(3회) 시 마지막 실패를 돌려주고 기준을 비운다.
    clock.now += 1.0
    third = cal.calibrate(frame, circle)
    assert third is not None and third["ok"] is False
    assert cal.attempts == 3 and not cal.has_reference


def test_permanent_failure_drops_reference_without_spending_budget():
    """기준으로는 절대 성공 못 하는 실패(해상도 변경)는 1회에 즉시 기준을 비운다."""
    big = _map_texture()
    clock = _FakeClock()
    cal = MinimapCalibrator(max_attempts=8, retry_interval=0.8, clock=clock)
    _set_reference(cal, big)
    small = np.zeros((600, 600, 3), np.uint8)
    result = cal.calibrate(small, {"x": 300, "y": 300, "radius": 180})
    assert result is not None and result["ok"] is False
    assert "해상도" in result["reason"]
    assert not cal.has_reference  # 재시도 예산을 쓰지 않고 바로 폐기
    assert cal.attempts == 1


def test_set_reference_resets_spacing_for_immediate_first_attempt():
    """새 기준(플레이어 확보 등)은 시도 시각도 초기화해 즉시 첫 시도를 허용한다."""
    big = _map_texture()
    clock = _FakeClock()
    cal = MinimapCalibrator(max_attempts=8, retry_interval=60.0, clock=clock)
    _set_reference(cal, big)
    frame = np.zeros_like(big)
    circle = {"x": 300, "y": 300, "radius": 180}
    first = cal.calibrate(frame, circle)
    assert first is not None and first["ok"] is False

    # 같은 기준으로는 간격(60s) 미달이라 다음 시도가 막혀 있고,
    assert cal.calibrate(frame, circle) is None
    # 새 기준을 잡으면 시도 시각이 초기화되어 즉시 다시 시도한다.
    _set_reference(cal, big, player={"x": 700.0, "y": 650.0, "radius": 28.0, "score": .9})
    second = cal.calibrate(frame, circle)
    assert second is not None and second["ok"] is False
    assert cal.attempts == 1  # attempts는 새 기준 기준으로 다시 센다.


def test_accepts_untracked_movement_during_map_close_with_large_delta():
    """지도가 닫힌 뒤 hold 동안 걸은 거리는 LK에 없어 delta가 커진다.

    지형은 여전히 같은 큰 지도 기준 안에 있으므로, 측정된 현재 플레이어
    중심을 받아들여야 한다. 예전에는 마커 반경 1.25배 제한 때문에 실패해
    옛 앵커가 남았다.
    """
    big = _map_texture()
    affine = [2.0, 0.0, 100.0, 0.0, 2.0, 100.0]
    player = (700.0, 650.0)
    target = (player[0] + 300.0, player[1] - 250.0)
    radius = 180
    cx, cy = 300, 300
    true_scale = 1.5
    k = true_scale / 2.0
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
    result = cal.calibrate(frame, {"x": cx, "y": cy, "radius": radius}, dx=0, dy=0)
    assert result is not None and result["ok"] is True, result
    assert abs(result["anchor_x"] - (target[0] * 2 + 100)) < 5
    assert abs(result["anchor_y"] - (target[1] * 2 + 100)) < 5
    # 추적되지 않은 이동량이 delta로 남아 앱이 측정 중심을 선택하게 한다.
    assert result["delta"] is not None and result["delta"] > 100



def test_max_attempts_override_ends_close_verification_early():
    """지도 닫힘 확인 경로는 전체 예산(8회) 대신 지정한 4회에서 결론을 낸다."""
    big = _map_texture()
    clock = _FakeClock()
    cal = MinimapCalibrator(max_attempts=8, retry_interval=0.0, clock=clock)
    _set_reference(cal, big)
    frame = np.zeros_like(big)
    circle = {"x": 300, "y": 300, "radius": 180}
    for _ in range(3):
        result = cal.calibrate(frame, circle, max_attempts=4)
        assert result is not None and result["ok"] is False
        assert cal.has_reference
    result = cal.calibrate(frame, circle, max_attempts=4)
    assert result is not None and result["ok"] is False
    assert not cal.has_reference
