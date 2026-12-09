"""검증된 미니맵 장소 키프레임 캐시(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import sys
import pathlib

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from minimap_place_cache import (  # noqa: E402
    MinimapPlaceCache,
    place_candidates_consistent,
)


def _texture(seed: int = 7, size: int = 240) -> np.ndarray:
    rng = np.random.default_rng(seed)
    noise = rng.integers(0, 256, (size // 2, size // 2), dtype=np.uint8)
    texture = cv2.resize(noise, (size, size), interpolation=cv2.INTER_CUBIC)
    for _ in range(60):
        point = rng.integers(0, size, 2)
        cv2.circle(
            texture,
            (int(point[0]), int(point[1])),
            int(rng.integers(5, 23)),
            int(rng.integers(0, 256)),
            -1,
        )
    return texture


def _add(cache: MinimapPlaceCache, texture: np.ndarray, x: float = 1000.0, y: float = 2000.0, **overrides):
    values = dict(
        center_atlas=(x, y),
        scale=0.833,
        capture_width=1920,
        map_id=2,
        floor_id=None,
        source="calibration",
        inliers=74,
        score=0.87,
        rotation=0.0004,
    )
    values.update(overrides)
    return cache.add_crop(texture, **values)


def test_add_and_match_same_frame():
    texture = _texture()
    cache = MinimapPlaceCache()
    entry = _add(cache, texture)
    assert entry is not None
    assert len(cache.entries) == 1
    assert len(entry.keypoints) >= 80

    result = cache.match(texture, map_id=2, capture_width=1920)
    assert result is not None
    assert result["cache_id"] == entry.id
    assert result["map_id"] == 2 and result["floor_id"] is None
    assert result["x"] == pytest.approx(1000.0, abs=0.5)
    assert result["y"] == pytest.approx(2000.0, abs=0.5)
    assert result["scale"] == pytest.approx(0.833, abs=0.01)
    assert result["zoom_factor"] == pytest.approx(1.0, abs=0.02)
    assert result["inliers"] >= 100


def test_match_shifted_frame_moves_the_atlas_center_opposite():
    texture = _texture()
    cache = MinimapPlaceCache()
    _add(cache, texture)

    shifted = cv2.warpAffine(
        texture, np.float32([[1, 0, 12], [0, 1, -7]]), (texture.shape[1], texture.shape[0]),
        borderMode=cv2.BORDER_REFLECT,
    )
    result = cache.match(shifted, map_id=2, capture_width=1920)
    assert result is not None
    scale = result["scale"]
    assert result["x"] == pytest.approx(1000.0 - 12 * scale, abs=1.0)
    assert result["y"] == pytest.approx(2000.0 + 7 * scale, abs=1.0)
    assert result["center_shift"][0] == pytest.approx(12, abs=1.5)
    assert result["center_shift"][1] == pytest.approx(-7, abs=1.5)


def test_rejects_different_terrain():
    cache = MinimapPlaceCache()
    _add(cache, _texture(7))
    assert cache.match(_texture(99), map_id=2, capture_width=1920) is None
    assert cache.last_reason in ("no_match", "low_inliers")


def test_matches_2x_zoom_and_returns_the_2x_scale():
    texture = _texture()
    cache = MinimapPlaceCache()
    _add(cache, texture)
    # 1× 키프레임만 있어도 2× 현재 프레임은 SIFT 배율로 복원할 수 있다.
    # 이때 반환 배율은 1× 저장값이 아니라 현재 2× 레벨이어야 마커가 퍼진다.
    zoomed = cv2.resize(texture[60:180, 60:180], (240, 240), interpolation=cv2.INTER_CUBIC)
    result = cache.match(zoomed, map_id=2, capture_width=1920)
    assert result is not None
    assert result["entry_zoom_level"] == 1
    assert result["zoom_level"] == 2
    assert result["zoom_factor"] == pytest.approx(2.0, abs=0.02)
    assert result["scale"] == pytest.approx(0.833 / 2, abs=0.005)
    assert result["scale_1920"] == pytest.approx(0.833 / 2, abs=0.005)
    assert result["x"] == pytest.approx(1000.0, abs=1.5)
    assert result["y"] == pytest.approx(2000.0, abs=1.5)


def test_matches_shifted_2x_frame_uses_the_2x_scale_for_position():
    texture = _texture()
    cache = MinimapPlaceCache()
    _add(cache, texture)
    zoomed = cv2.resize(texture[60:180, 60:180], (240, 240), interpolation=cv2.INTER_CUBIC)
    shifted = cv2.warpAffine(
        zoomed, np.float32([[1, 0, 12], [0, 1, -7]]), (240, 240),
        borderMode=cv2.BORDER_REFLECT,
    )
    result = cache.match(shifted, map_id=2, capture_width=1920)
    assert result is not None
    assert result["scale"] == pytest.approx(0.833 / 2, abs=0.005)
    assert result["center_shift"][0] == pytest.approx(12, abs=1.5)
    assert result["center_shift"][1] == pytest.approx(-7, abs=1.5)
    assert result["x"] == pytest.approx(1000.0 - 12 * (0.833 / 2), abs=1.0)
    assert result["y"] == pytest.approx(2000.0 + 7 * (0.833 / 2), abs=1.0)


def test_matches_3x_keyframe_at_the_same_zoom_level():
    texture = _texture()
    zoomed = cv2.resize(texture[60:180, 60:180], (240, 240), interpolation=cv2.INTER_CUBIC)
    cache = MinimapPlaceCache()
    entry = _add(cache, zoomed, scale=0.833 / 3)
    assert entry is not None and entry.zoom_level == 3

    result = cache.match(zoomed, map_id=2, capture_width=1920)
    assert result is not None
    assert result["cache_id"] == entry.id
    assert result["entry_zoom_level"] == 3
    assert result["zoom_level"] == 3
    assert result["scale"] == pytest.approx(0.833 / 3, abs=0.003)
    assert result["scale_1920"] == pytest.approx(0.833 / 3, abs=0.003)
    assert result["x"] == pytest.approx(1000.0, abs=0.5)
    assert result["y"] == pytest.approx(2000.0, abs=0.5)


def test_same_place_zoom_levels_prefer_the_same_level_keyframe():
    texture = _texture()
    zoomed = cv2.resize(texture[60:180, 60:180], (240, 240), interpolation=cv2.INTER_CUBIC)
    cache = MinimapPlaceCache()
    assert _add(cache, texture) is not None
    second = _add(cache, zoomed, scale=0.833 / 2)
    assert second is not None
    assert len(cache.entries) == 2

    result = cache.match(zoomed, map_id=2, capture_width=1920)
    assert result is not None
    # 같은 장소에 1×/2× 키프레임이 모두 있어도 현재 레벨 키프레임을 쓴다.
    assert result["cache_id"] == second.id
    assert result["zoom_level"] == 2
    assert result["scale"] == pytest.approx(0.833 / 2, abs=0.005)


def test_match_survives_capture_resolution_change():
    texture = _texture()
    cache = MinimapPlaceCache()
    _add(cache, texture)
    bigger = cv2.resize(texture, (480, 480), interpolation=cv2.INTER_CUBIC)
    result = cache.match(bigger, map_id=2, capture_width=3840)
    assert result is not None
    assert result["x"] == pytest.approx(1000.0, abs=1.0)
    assert result["y"] == pytest.approx(2000.0, abs=1.0)
    assert result["scale"] == pytest.approx(0.833 / 2, abs=0.01)
    assert result["scale_1920"] == pytest.approx(0.833, abs=0.02)


def test_dedupe_same_place_keeps_one_entry():
    texture = _texture()
    cache = MinimapPlaceCache()
    _add(cache, texture, x=1000.0, y=2000.0)
    assert len(cache.entries) == 1
    # 24 atlas px/2% 이내는 같은 장소로 본다.
    assert _add(cache, texture, x=1005.0, y=2003.0, scale=0.838) is None
    assert len(cache.entries) == 1


def test_identical_terrain_at_two_places_is_rejected_as_ambiguous():
    left = _texture(7)
    right = _texture(99)
    # 화면 반은 왼쪽 지형, 반은 오른쪽 지형을 담아 두 캐시 장소에 동시에 맞는다.
    query = np.zeros_like(left)
    query[:, :120] = left[:, :120]
    query[:, 120:] = right[:, 120:]
    cache = MinimapPlaceCache()
    _add(cache, left, x=1000.0, y=2000.0)
    _add(cache, right, x=2000.0, y=3000.0)
    assert cache.match(query, map_id=2, capture_width=1920) is None
    assert cache.last_reason == "ambiguous"
    assert cache.last_candidates == 2


def test_candidates_must_confirm_the_same_place():
    first = {"cache_id": "a", "map_id": 2, "floor_id": None, "x": 1000.0, "y": 2000.0, "scale": 0.833}
    same = {**first, "x": 1003.0, "y": 1997.0, "scale": 0.835}
    # 같은 장소의 다른 배율 키프레임이 뽑혀도 위치·배율이 같으면 같은 장소다.
    other_level = {**first, "cache_id": "b", "zoom_level": 2, "entry_zoom_level": 1}
    other_place = {**first, "cache_id": "c", "x": 1200.0}
    other_map = {**first, "map_id": 3}
    moved_far = {**first, "x": 1020.0}
    wrong_scale = {**first, "scale": 0.86}
    assert place_candidates_consistent(first, first) is True
    assert place_candidates_consistent(first, same) is True
    assert place_candidates_consistent(first, other_level) is True
    assert place_candidates_consistent(first, other_place) is False
    assert place_candidates_consistent(first, other_map) is False
    assert place_candidates_consistent(first, moved_far) is False
    assert place_candidates_consistent(first, wrong_scale) is False
    assert place_candidates_consistent(first, None) is False


def test_lru_prunes_oldest_entries():
    clock = {"now": 1.0}
    cache = MinimapPlaceCache(max_entries=2, clock=lambda: clock["now"])
    _add(cache, _texture(1), x=1000.0, y=1000.0)
    clock["now"] = 2.0
    _add(cache, _texture(2), x=3000.0, y=3000.0)
    clock["now"] = 3.0
    _add(cache, _texture(3), x=5000.0, y=5000.0)
    assert len(cache.entries) == 2
    centers = {(round(e.atlas_x), round(e.atlas_y)) for e in cache.entries}
    assert (1000, 1000) not in centers


def test_tracking_keyframe_skips_absolute_quality_gates():
    cache = MinimapPlaceCache()
    entry = _add(cache, _texture(), source="tracking", inliers=0, score=0.0, rotation=0.0)
    assert entry is not None
    assert entry.source == "tracking"
    # 추적 키프레임은 같은 장소의 보정 키프레임을 덮지 않는다.
    calibration = _add(cache, _texture(), x=1002.0, y=2001.0)
    assert calibration is not None
    assert len(cache.entries) == 1
    assert cache.entries[0].source == "calibration"
    assert _add(cache, _texture(), source="tracking", inliers=0, score=0.0, rotation=0.0) is None


def test_calibration_keyframe_replaces_tracking_at_same_place():
    cache = MinimapPlaceCache()
    assert _add(cache, _texture(), source="tracking", inliers=0, score=0.0, rotation=0.0) is not None
    calibration = _add(cache, _texture(), x=1001.0, y=1999.0)
    assert calibration is not None
    assert calibration.source == "calibration"
    assert len(cache.entries) == 1


def test_max_bytes_prunes_oldest_entries():
    clock = {"now": 1.0}
    cache = MinimapPlaceCache(max_entries=10, max_bytes=350_000, clock=lambda: clock["now"])
    _add(cache, _texture(1), x=1000.0, y=1000.0)
    clock["now"] = 2.0
    _add(cache, _texture(2), x=3000.0, y=3000.0)
    clock["now"] = 3.0
    _add(cache, _texture(3), x=5000.0, y=5000.0)
    assert len(cache.entries) < 3
    assert all(cache._entry_bytes(entry) <= cache.max_bytes for entry in cache.entries)


def test_replace_entries_drops_stale_index():
    cache = MinimapPlaceCache()
    entry = _add(cache, _texture())
    assert cache.match(_texture(), map_id=2, capture_width=1920) is not None
    cache.replace_entries([])
    assert cache.match(_texture(), map_id=2, capture_width=1920) is None
    assert cache.last_reason == "no_entries"
    replaced = _add(cache, _texture(), source="tracking", inliers=0, score=0.0, rotation=0.0)
    assert replaced is not None and replaced.id != entry.id


def test_add_rejects_failed_quality_gates():
    texture = _texture()
    cache = MinimapPlaceCache()
    assert _add(cache, texture, inliers=10) is None
    assert _add(cache, texture, score=0.2) is None
    assert _add(cache, texture, rotation=np.deg2rad(4)) is None
    assert _add(cache, texture, map_id=0) is None
    assert cache.entries == []


def test_match_without_entries_reports_no_entries():
    cache = MinimapPlaceCache()
    assert cache.match(_texture(), map_id=2, capture_width=1920) is None
    assert cache.last_reason == "no_entries"


FIXTURE_ROOT = pathlib.Path(__file__).resolve().parents[3] / "research/fixtures/live-2026-12-08"


def test_live_fixture_sequence_recovers_atlas_pose_within_budget():
    """실제 1× 미니맵 시퀀스에서 lost 복구 위치 오차를 측정한다."""
    pose_path = FIXTURE_ROOT / "truth/minimap_pose.json"
    if not pose_path.exists():
        pytest.skip("live-2026-12-08 fixture 없음")
    import json

    pose = json.loads(pose_path.read_text(encoding="utf-8"))
    calibrations = pose.get("calibrations", {})
    circle = pose["frames"][0]["formula_circle"]
    radius = int(round(circle["radius"]))
    cx, cy = int(round(circle["x"])), int(round(circle["y"]))
    capture_width = float(pose["crop"]["source_width"])
    cache = MinimapPlaceCache()
    added = 0
    for frame in pose["frames"]:
        calibration = calibrations.get(frame["id"])
        if not calibration or not calibration.get("ok"):
            continue
        image = cv2.imread(str(FIXTURE_ROOT / frame["file"]))
        assert image is not None
        crop = image[cy - radius:cy + radius, cx - radius:cx + radius]
        if _add(
            cache, crop,
            x=float(calibration["anchor"][0]), y=float(calibration["anchor"][1]),
            scale=float(calibration["scale"]), capture_width=capture_width,
            inliers=int(calibration["inliers"]), score=float(calibration["score"]),
            rotation=float(calibration.get("rotation", 0.0)),
        ):
            added += 1
    assert added >= 1

    base = calibrations["world_15.50"]
    base_x, base_y = map(float, base["anchor"])
    base_scale = float(base["scale"])
    errors: list[float] = []
    attempts = 0
    for index, frame in enumerate(pose["sequence"]):
        if index % 8:
            continue
        image = cv2.imread(str(FIXTURE_ROOT / frame["file"]))
        assert image is not None
        crop = image[cy - radius:cy + radius, cx - radius:cx + radius]
        attempts += 1
        result = cache.match(
            crop, map_id=pose["map_id"], floor_id=pose["floor_id"],
            capture_width=capture_width,
        )
        if result is None:
            continue
        expected_x = base_x - float(frame["truth_dx"]) * base_scale
        expected_y = base_y - float(frame["truth_dy"]) * base_scale
        errors.append(((result["x"] - expected_x) ** 2 + (result["y"] - expected_y) ** 2) ** 0.5)

    assert len(errors) >= attempts * 0.9
    errors.sort()
    p95 = errors[min(len(errors) - 1, int(round(0.95 * (len(errors) - 1))))]
    assert p95 <= 8.0
