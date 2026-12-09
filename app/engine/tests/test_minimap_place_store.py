"""미니맵 장소 키프레임 디스크 저장소(합성 프레임, 실캡처 없음)."""
from __future__ import annotations

import json
import math
import pathlib
import sys

import cv2
import numpy as np
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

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


def _entry(cache: MinimapPlaceCache, texture=None, *, x=1000.0, y=2000.0, **overrides):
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
    entry = cache.add_crop(texture if texture is not None else _texture(), **values)
    assert entry is not None
    return entry


def test_round_trip_preserves_pose_and_descriptors(tmp_path):
    cache = MinimapPlaceCache()
    first = _entry(cache, _texture(1), x=1000.0, y=2000.0)
    second = _entry(cache, _texture(2), x=3000.0, y=4000.0, floor_id=349)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.save(cache.entries, data_ids=(first.id, second.id))

    loaded = MinimapPlaceStore(tmp_path, "stamp-a").load()
    assert len(loaded) == 2
    by_id = {entry.id: entry for entry in loaded}
    assert set(by_id) == {first.id, second.id}
    restored = by_id[first.id]
    assert restored.map_id == 2 and restored.floor_id is None
    assert restored.atlas_x == first.atlas_x and restored.atlas_y == first.atlas_y
    assert restored.scale_1920 == first.scale_1920
    assert np.allclose(restored.keypoints, first.keypoints)
    assert np.allclose(restored.descriptors, first.descriptors)


def test_round_trip_preserves_3x_zoom_keyframe(tmp_path):
    texture = _texture()
    zoomed = cv2.resize(texture[60:180, 60:180], (240, 240), interpolation=cv2.INTER_CUBIC)
    cache = MinimapPlaceCache()
    entry = _entry(cache, zoomed, scale=0.833 / 3)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.save(cache.entries, data_ids=(entry.id,))

    loaded = MinimapPlaceStore(tmp_path, "stamp-a").load()
    assert len(loaded) == 1
    assert loaded[0].zoom_level == 3
    assert loaded[0].scale == pytest.approx(0.833 / 3, abs=1e-6)
    assert loaded[0].scale_1920 == pytest.approx(0.833 / 3, abs=1e-6)
    result = MinimapPlaceCache()
    result.replace_entries(loaded)
    matched = result.match(zoomed, map_id=2, capture_width=1920)
    assert matched is not None
    assert matched["zoom_level"] == 3
    assert matched["scale"] == pytest.approx(0.833 / 3, abs=0.003)


def test_metadata_only_save_updates_last_used(tmp_path):
    clock = {"now": 1_800_000_000.0}
    cache = MinimapPlaceCache(clock=lambda: clock["now"])
    entry = _entry(cache)
    store = MinimapPlaceStore(tmp_path, "stamp-a", clock=lambda: clock["now"])
    assert store.save(cache.entries, data_ids=(entry.id,))
    clock["now"] += 120
    entry.last_used_at = int(clock["now"] * 1000)
    assert store.save(cache.entries)
    loaded = MinimapPlaceStore(tmp_path, "stamp-a", clock=lambda: clock["now"]).load()
    assert loaded[0].last_used_at == entry.last_used_at


def test_clear_removes_index_entries_and_stale_cache(tmp_path):
    cache = MinimapPlaceCache()
    entry = _entry(cache)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.save(cache.entries, data_ids=(entry.id,))
    (tmp_path / "stale" / "old").mkdir(parents=True)
    (tmp_path / "stale" / "old" / "index.json").write_text("{}", encoding="utf-8")

    assert store.clear() is True
    assert not (tmp_path / "index.json").exists()
    assert not (tmp_path / "entries").exists()
    assert not (tmp_path / "stale").exists()
    assert not (tmp_path / "index.lock").exists()
    assert store.load() == []


def test_atlas_stamp_change_quarantines_the_cache(tmp_path):
    cache = MinimapPlaceCache()
    entry = _entry(cache)
    assert MinimapPlaceStore(tmp_path, "stamp-a").save(cache.entries, data_ids=(entry.id,))
    assert MinimapPlaceStore(tmp_path, "stamp-b").load() == []
    stale = tmp_path / "stale"
    assert stale.exists() and any(stale.iterdir())
    assert not (tmp_path / "index.json").exists()


def test_corrupt_index_is_quarantined_and_does_not_raise(tmp_path):
    (tmp_path / "entries").mkdir(parents=True)
    (tmp_path / "index.json").write_text("{not json", encoding="utf-8")
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.load() == []
    assert "corrupt" in store.last_error
    assert (tmp_path / "stale").exists()


def test_corrupt_entry_is_skipped(tmp_path):
    cache = MinimapPlaceCache()
    good = _entry(cache, _texture(1), x=1000.0, y=2000.0)
    bad = _entry(cache, _texture(2), x=3000.0, y=4000.0)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.save(cache.entries, data_ids=(good.id, bad.id))
    for path in (tmp_path / "entries").glob("*.npz"):
        if bad.id.replace(":", "_") in path.name:
            path.write_bytes(b"broken")
    loaded = MinimapPlaceStore(tmp_path, "stamp-a").load()
    assert [entry.id for entry in loaded] == [good.id]


def test_expired_entries_are_dropped_on_load(tmp_path):
    clock = {"now": 1_800_000_000.0}
    cache = MinimapPlaceCache(clock=lambda: clock["now"])
    entry = _entry(cache)
    store = MinimapPlaceStore(tmp_path, "stamp-a", ttl_seconds=60, clock=lambda: clock["now"])
    assert store.save(cache.entries, data_ids=(entry.id,))
    clock["now"] += 61
    assert MinimapPlaceStore(tmp_path, "stamp-a", ttl_seconds=60, clock=lambda: clock["now"]).load() == []


def test_entry_and_byte_limits_keep_newest(tmp_path):
    clock = {"now": 1_800_000_000.0}
    cache = MinimapPlaceCache(clock=lambda: clock["now"])
    older = _entry(cache, _texture(1), x=1000.0, y=1000.0)
    clock["now"] += 5
    newer = _entry(cache, _texture(2), x=3000.0, y=3000.0)
    store = MinimapPlaceStore(tmp_path, "stamp-a", max_entries=1, clock=lambda: clock["now"])
    assert store.save(cache.entries, data_ids=(older.id, newer.id))
    loaded = MinimapPlaceStore(tmp_path, "stamp-a", max_entries=1, clock=lambda: clock["now"]).load()
    assert [entry.id for entry in loaded] == [newer.id]


def test_save_is_skipped_while_another_writer_holds_the_lock(tmp_path):
    cache = MinimapPlaceCache()
    entry = _entry(cache)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    (tmp_path / "index.lock").write_text("other", encoding="utf-8")
    assert store.save(cache.entries, data_ids=(entry.id,)) is False
    assert not (tmp_path / "index.json").exists()


def test_store_never_writes_raw_screenshots(tmp_path):
    cache = MinimapPlaceCache()
    entry = _entry(cache)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.save(cache.entries, data_ids=(entry.id,))
    suffixes = {path.suffix for path in tmp_path.rglob("*") if path.is_file()}
    assert suffixes <= {".json", ".npz"}


def test_index_records_only_metadata(tmp_path):
    cache = MinimapPlaceCache()
    entry = _entry(cache)
    store = MinimapPlaceStore(tmp_path, "stamp-a")
    assert store.save(cache.entries, data_ids=(entry.id,))
    raw = json.loads((tmp_path / "index.json").read_text(encoding="utf-8"))
    assert raw["version"] == 1 and raw["atlas_stamp"] == "stamp-a"
    assert raw["entries"][0]["id"] == entry.id
    assert "keypoints" not in raw["entries"][0]
    assert "descriptors" not in raw["entries"][0]


FIXTURE_ROOT = pathlib.Path(__file__).resolve().parents[3] / "research/fixtures/live-2026-12-08"


def test_live_tracking_keyframes_survive_disk_round_trip(tmp_path):
    """경로 저장 키프레임을 디스크에 왕복해도 1× 위치 오차가 유지된다."""
    pose_path = FIXTURE_ROOT / "truth/minimap_pose.json"
    if not pose_path.exists():
        pytest.skip("live-2026-12-08 fixture 없음")
    pose = json.loads(pose_path.read_text(encoding="utf-8"))
    base = pose["calibrations"]["world_15.50"]
    base_x, base_y = map(float, base["anchor"])
    scale = float(base["scale"])
    circle = pose["frames"][0]["formula_circle"]
    radius = int(round(circle["radius"]))
    cx, cy = int(round(circle["x"])), int(round(circle["y"]))
    capture_width = float(pose["crop"]["source_width"])

    def crop_for(frame):
        image = cv2.imread(str(FIXTURE_ROOT / frame["file"]))
        assert image is not None
        return image[cy - radius:cy + radius, cx - radius:cx + radius]

    cache = MinimapPlaceCache()
    for index, frame in enumerate(pose["sequence"]):
        if index % 8:
            continue
        entry = cache.add_crop(
            crop_for(frame),
            center_atlas=(
                base_x - float(frame["truth_dx"]) * scale,
                base_y - float(frame["truth_dy"]) * scale,
            ),
            scale=scale,
            capture_width=capture_width,
            map_id=pose["map_id"],
            floor_id=pose["floor_id"],
            source="tracking",
            inliers=0,
            score=0.0,
            rotation=0.0,
        )
    assert cache.entries

    store = MinimapPlaceStore(tmp_path, "stamp-tracking")
    assert store.save(cache.entries, data_ids={entry.id for entry in cache.entries})
    loaded = MinimapPlaceStore(tmp_path, "stamp-tracking").load()
    assert len(loaded) == len(cache.entries)
    cache.replace_entries(loaded)

    errors: list[float] = []
    attempts = 0
    for index, frame in enumerate(pose["sequence"]):
        if index % 8 == 0:
            continue
        attempts += 1
        result = cache.match(
            crop_for(frame), map_id=pose["map_id"], floor_id=pose["floor_id"],
            capture_width=capture_width,
        )
        if result is None:
            continue
        expected_x = base_x - float(frame["truth_dx"]) * scale
        expected_y = base_y - float(frame["truth_dy"]) * scale
        errors.append(math.hypot(result["x"] - expected_x, result["y"] - expected_y))
    assert len(errors) >= attempts * 0.9
    errors.sort()
    p95 = errors[min(len(errors) - 1, int(round(0.95 * (len(errors) - 1))))]
    assert p95 <= 8.0
