"""엔진 프레임 루프의 장소 캐시 쓰기·조회·ack 통합(합성 프레임)."""
from __future__ import annotations

import asyncio
import hashlib
import json
import math
import sys
import pathlib
from types import SimpleNamespace

import cv2
import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from engine_main import Engine  # noqa: E402
from minimap_place_cache import MinimapPlaceCache  # noqa: E402
from minimap_place_store import MinimapPlaceStore  # noqa: E402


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


def test_tracking_path_writes_keyframes_with_interval_and_dedupe():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        engine._minimap_anchor = {
            "x": 1000.0, "y": 2000.0, "scale": 0.833, "map_id": 2,
            "floor_id": None, "source": "auto", "scale_verified": True,
            "dx": 0.0, "dy": 0.0, "session": 5,
        }
        engine._minimap_anchor_track_valid = True
        mm = {"visible": True, "lost": False, "warmup": 0}
        entry = engine._maybe_add_minimap_place_from_tracking(
            mm, capture_width=1920, now=100.0,
        )
        assert entry is not None and entry.source == "tracking"
        assert entry.atlas_x == 1000.0 and entry.atlas_y == 2000.0
        # 2초/80 atlas px 이내는 SIFT를 다시 돌리지 않는다.
        assert engine._maybe_add_minimap_place_from_tracking(
            mm, capture_width=1920, now=101.0,
        ) is None
        # 같은 장소에서 시간이 지나도 dedupe되어 새 항목이 생기지 않는다.
        assert engine._maybe_add_minimap_place_from_tracking(
            mm, capture_width=1920, now=103.0,
        ) is None
        assert len(engine.minimap_places.entries) == 1
        # 80 atlas px 이상 이동하면 경로 키프레임 후보를 만든다.
        engine.minimap.dx = -200.0
        moved = engine._maybe_add_minimap_place_from_tracking(
            mm, capture_width=1920, now=103.1,
        )
        assert moved is not None
        assert moved.atlas_x == 1000.0 + 200.0 * 0.833
        assert len(engine.minimap_places.entries) == 2
    finally:
        _close(engine)


def test_tracking_path_skips_manual_place_and_unverified_scale():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        mm = {"visible": True, "lost": False, "warmup": 0}
        base = {
            "x": 1000.0, "y": 2000.0, "scale": 0.833, "map_id": 2,
            "floor_id": None, "dx": 0.0, "dy": 0.0, "session": 5,
            "scale_verified": True,
        }
        for source, verified in (("manual", True), ("place", True), ("auto", False)):
            engine._minimap_anchor = {**base, "source": source, "scale_verified": verified}
            engine._minimap_anchor_track_valid = True
            assert engine._maybe_add_minimap_place_from_tracking(
                mm, capture_width=1920, now=100.0,
            ) is None
        assert engine.minimap_places.entries == []
    finally:
        _close(engine)


def test_map_anchor_writes_last_world_frame_before_map_open():
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        engine.frame_size = [1920, 1080]
        engine._minimap_close_guard = {"gray": texture}
        entry = engine._add_minimap_place_from_map_anchor({
            "x": 1200.0, "y": 2200.0, "scale": 0.833, "map_id": 2,
            "floor_id": None, "source": "player", "scale_verified": True,
        })
        assert entry is not None
        assert entry.atlas_x == 1200.0 and entry.atlas_y == 2200.0
        assert entry.source == "tracking"
    finally:
        _close(engine)


def test_unattached_app_can_restore_from_cache_without_lost(tmp_path):
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        entry = engine.minimap_places.add_crop(
            texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
            map_id=2, floor_id=None, source="calibration",
            inliers=74, score=0.87, rotation=0.0004,
        )
        assert entry is not None
        engine._minimap_anchor_known = True
        engine._minimap_anchor = None
        mm = {"visible": True, "lost": False, "warmup": 0}
        assert engine._minimap_place_poll(mm, 1, capture_width=1920, now=100.0) is None
        assert engine._minimap_place_candidate is not None
        place = engine._minimap_place_poll(mm, 1, capture_width=1920, now=100.7)
        assert place is not None and place["cache_id"] == entry.id
    finally:
        _close(engine)


def test_enable_toggle_loads_and_clears_the_disk_cache(tmp_path):
    from minimap_place_store import MinimapPlaceStore

    texture = _texture()
    seed = MinimapPlaceCache()
    entry = seed.add_crop(
        texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
        map_id=2, floor_id=None, source="calibration",
        inliers=74, score=0.87, rotation=0.0004,
    )
    assert entry is not None
    store = MinimapPlaceStore(tmp_path, "stamp-test")
    assert store.save(seed.entries, data_ids=(entry.id,))

    engine = Engine()
    try:
        engine._minimap_place_stamp = "stamp-test"
        engine._minimap_place_dir = str(tmp_path)
        engine.minimap_places_store = MinimapPlaceStore(tmp_path, "stamp-test")
        engine._minimap_place_enabled = False
        engine._set_minimap_place_enabled(True)
        assert engine._minimap_place_loaded is True
        assert [item.id for item in engine.minimap_places.entries] == [entry.id]
        engine._set_minimap_place_enabled(False)
        assert engine.minimap_places.entries == []
        assert engine._minimap_place_loaded is False
    finally:
        _close(engine)


def test_anchor_command_records_tracking_baseline_for_path_writes():
    engine = _engine_with_cache(_texture())
    try:
        engine.minimap.dx, engine.minimap.dy = 12.0, -4.0
        asyncio.run(engine.handle_command({
            "v": 2, "type": "app.minimap_anchor", "anchored": True,
            "enabled": True, "map_id": 2, "floor_id": None,
            "x": 1000.0, "y": 2000.0, "scale": 0.833,
            "scale_verified": True, "source": "auto",
        }, None))
        anchor = engine._minimap_anchor
        assert anchor is not None
        assert anchor["dx"] == 12.0 and anchor["dy"] == -4.0
        assert anchor["session"] == engine.minimap.session
        assert anchor["scale_verified"] is True
        assert engine._minimap_anchor_track_valid is True
        assert engine._minimap_anchor_player() == (1000.0, 2000.0)
        engine.minimap.dx += 100.0
        assert abs(engine._minimap_anchor_player()[0] - (1000.0 - 100.0 * 0.833)) < 1e-9
    finally:
        _close(engine)


def test_configure_loads_the_disk_cache_for_the_current_atlas_stamp(tmp_path):
    from minimap_place_store import MinimapPlaceStore

    base = pathlib.Path(__file__).resolve().parents[2] / "game-data"
    stamp = np.array([7, 8, 9], np.uint8)
    index = tmp_path / "map.npz"
    np.savez(
        index,
        stamp=stamp,
        pts=np.float32([[10000.0, 4500.0], [10010.0, 4510.0]]),
        des=np.random.default_rng(3).random((2, 128), dtype=np.float32),
    )
    catalog = tmp_path / "regions.json"
    catalog.write_text(json.dumps({"regions": []}), encoding="utf-8")
    stamp_hash = hashlib.sha1(stamp.tobytes()).hexdigest()

    texture = _texture()
    seed = MinimapPlaceCache()
    entry = seed.add_crop(
        texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
        map_id=2, floor_id=None, source="calibration",
        inliers=74, score=0.87, rotation=0.0004,
    )
    assert entry is not None
    places = tmp_path / "places"
    assert MinimapPlaceStore(places, stamp_hash).save(seed.entries, data_ids=(entry.id,))

    engine = Engine(capture_factory=lambda _: SimpleNamespace(close=lambda: None))
    try:
        engine._configure({
            "template_dir": str(base / "templates"),
            "index_paths": {"map": str(index)},
            "map_regions_path": str(catalog),
            "minimap_place_cache": True,
            "minimap_place_dir": str(places),
        })
        assert engine._minimap_place_stamp == stamp_hash
        assert engine._minimap_place_loaded is True
        assert [item.id for item in engine.minimap_places.entries] == [entry.id]
    finally:
        if engine.matcher:
            engine.matcher.close()
        _close(engine)


def test_clear_minimap_places_removes_memory_and_disk_keyframes(tmp_path):
    texture = _texture()
    engine = _engine_with_cache(texture)
    try:
        entry = engine.minimap_places.add_crop(
            texture, center_atlas=(1000.0, 2000.0), scale=0.833, capture_width=1920,
            map_id=2, floor_id=None, source="calibration",
            inliers=74, score=0.87, rotation=0.0004,
        )
        assert entry is not None
        engine._minimap_place_dir = str(tmp_path)
        engine._minimap_place_stamp = "stamp-a"
        engine.minimap_places_store = MinimapPlaceStore(tmp_path, "stamp-a")
        assert engine.minimap_places_store.save(engine.minimap_places.entries, data_ids=(entry.id,))
        assert (tmp_path / "index.json").exists()

        assert engine._clear_minimap_places("manual") == 1
        assert engine.minimap_places.entries == []
        assert engine.minimap_places.last_reason == "manual"
        assert not (tmp_path / "index.json").exists()
        assert engine.minimap_places_store.load() == []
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
            {"anchored": True, "x": 1.0, "y": 1.0, "scale": 1.0, "scale_verified": "yes"},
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
