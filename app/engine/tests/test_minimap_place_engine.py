"""엔진 프레임 루프의 장소 캐시 쓰기·조회·ack 통합(합성 프레임)."""
from __future__ import annotations

import asyncio
import math
import sys
import pathlib

import cv2
import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from engine_main import Engine  # noqa: E402
from minimap_place_cache import MinimapPlaceCache  # noqa: E402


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


class _Minimap:
    def __init__(self, gray: np.ndarray):
        self.session = 5
        self.dx = 0.0
        self.dy = 0.0
        self.visible = True
        self.lost = True
        self.failures = 0
        self.last_gray = gray
        self.rebased = []
        self.warmup = 0

    def rebase_after_correction(self, gray=None):
        self.rebased.append(gray is not None)
        self.dx = self.dy = 0.0


def _engine_with_cache(texture: np.ndarray) -> Engine:
    engine = Engine()
    engine._minimap_place_enabled = True
    engine._minimap_map_id = 2
    engine._minimap_floor_id = None
    engine.minimap = _Minimap(texture)
    return engine


def _close(engine: Engine):
    engine._worker.shutdown(wait=False, cancel_futures=True)


def _frame_with_texture(texture: np.ndarray) -> np.ndarray:
    frame = np.zeros((texture.shape[0], 1920, 3), np.uint8)
    frame[:, :texture.shape[1]] = cv2.cvtColor(texture, cv2.COLOR_GRAY2BGR)
    return frame


def test_calibration_success_stores_a_keyframe():
    texture = _texture()
    engine = Engine()
    try:
        engine._minimap_place_enabled = True
        frame = _frame_with_texture(texture)
        engine._add_minimap_place_from_calibration(
            frame,
            {"x": 120.0, "y": 120.0, "radius": 120.0},
            {"ok": True, "map_id": 2, "floor_id": None, "scale": 0.833,
             "anchor_x": 1000.0, "anchor_y": 2000.0,
             "inliers": 74, "score": 0.87, "rotation": 0.0004},
        )
        assert len(engine.minimap_places.entries) == 1
        entry = engine.minimap_places.entries[0]
        assert entry.source == "calibration"
        assert entry.atlas_x == 1000.0 and entry.atlas_y == 2000.0
        assert entry.scale_1920 == 0.833
    finally:
        _close(engine)


def test_place_cache_disabled_skips_calibration_write():
    texture = _texture()
    engine = Engine()
    try:
        engine._minimap_place_enabled = False
        frame = _frame_with_texture(texture)
        engine._add_minimap_place_from_calibration(
            frame,
            {"x": 120.0, "y": 120.0, "radius": 120.0},
            {"ok": True, "map_id": 2, "floor_id": None, "scale": 0.833,
             "anchor_x": 1000.0, "anchor_y": 2000.0,
             "inliers": 74, "score": 0.87, "rotation": 0.0004},
        )
        assert engine.minimap_places.entries == []
    finally:
        _close(engine)


def test_place_lookup_needs_two_consistent_candidates_before_emit():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        entry = engine.minimap_places.add_crop(
            texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
            map_id=2, floor_id=None, source="calibration",
            inliers=74, score=0.87, rotation=0.0004,
        )
        assert entry is not None
        mm = {"visible": True, "lost": True}
        first = engine._minimap_place_poll(mm, 12345, capture_width=1920, now=100.0)
        assert first is None
        assert engine._minimap_place_candidate is not None

        too_soon = engine._minimap_place_poll(mm, 12345, capture_width=1920, now=100.2)
        assert too_soon is None

        place = engine._minimap_place_poll(mm, 12345, capture_width=1920, now=100.7)
        assert place is not None
        assert place["type"] == "engine.minimap.place"
        assert place["cache_id"] == entry.id
        assert place["map_id"] == 2 and place["floor_id"] is None
        assert place["x"] == 1000.0 and place["y"] == 2000.0
        assert place["scale"] == 0.833
        assert place["stable"] is True
        assert place["session"] == 5
        assert place["captured_at"] == 12345
        assert engine._minimap_place_waiting_ack is True
    finally:
        _close(engine)


def test_place_lookup_waits_for_close_verification_and_calibration():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        engine.minimap_places.add_crop(
            texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
            map_id=2, floor_id=None, source="calibration",
            inliers=74, score=0.87, rotation=0.0004,
        )
        mm = {"visible": True, "lost": True}
        engine._minimap_close_pending = True
        assert engine._minimap_place_poll(mm, 1, capture_width=1920, now=100.0) is None
        assert engine._minimap_place_candidate is None

        engine._minimap_close_pending = False
        engine.minimap_calibrator.reference = {"map_id": 2}
        assert engine._minimap_place_poll(mm, 1, capture_width=1920, now=101.0) is None
        assert engine._minimap_place_candidate is None
    finally:
        _close(engine)


def test_place_lookup_skips_manual_anchor():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        engine.minimap_places.add_crop(
            texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
            map_id=2, floor_id=None, source="calibration",
            inliers=74, score=0.87, rotation=0.0004,
        )
        engine._minimap_place_manual = True
        assert engine._minimap_place_poll({"visible": True, "lost": True}, 1,
                                          capture_width=1920, now=100.0) is None
        assert engine._minimap_place_candidate is None
    finally:
        _close(engine)


def test_place_ack_resets_lost_tracking_baseline():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        engine._minimap_place_enabled = True
        engine._minimap_place_waiting_ack = True
        engine.minimap.lost = True
        asyncio.run(engine.handle_command({
            "v": 2, "type": "app.minimap_anchor", "anchored": True,
            "enabled": True, "map_id": 2, "floor_id": None,
            "x": 1000.0, "y": 2000.0, "scale": 0.833, "source": "place",
        }, None))
        assert engine.minimap.lost is False
        assert engine.minimap.dx == 0.0 and engine.minimap.dy == 0.0
        assert engine.minimap.rebased == [True]
        assert engine._minimap_place_waiting_ack is False
        assert engine._minimap_map_id == 2
    finally:
        _close(engine)


def test_place_ack_rejects_invalid_state_without_mutating_tracking():
    engine = _engine_with_cache(_texture())
    try:
        engine.minimap.lost = True
        for command in (
            {"anchored": "yes"},
            {"anchored": True, "x": math.nan, "y": 1.0, "scale": 1.0, "map_id": 2},
            {"anchored": True, "x": 1.0, "y": 1.0, "scale": 0.0, "map_id": 2},
            {"anchored": False, "enabled": "yes"},
            {"anchored": True, "x": 1.0, "y": 1.0, "scale": 1.0, "source": "hack"},
        ):
            try:
                asyncio.run(engine.handle_command({
                    "v": 2, "type": "app.minimap_anchor", **command,
                }, None))
            except ValueError:
                continue
            raise AssertionError(f"invalid command accepted: {command}")
        assert engine.minimap.lost is True
    finally:
        _close(engine)
