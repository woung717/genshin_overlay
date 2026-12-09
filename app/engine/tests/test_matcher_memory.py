"""Memory/caching contracts for atlas and floor localization.

Floor reference preparation used to keep SIFT-sized image buffers and up to 32
FLANN trees for the whole session. These tests pin the bounded cache, the
downscaled SIFT input, and the lazy floor-index lifecycle that the engine uses
to release memory while the map is closed.
"""
import json
from types import SimpleNamespace

import cv2
import numpy as np

import matcher as matcher_mod
from matcher import AtlasMatcher, FloorResolver


class SpySift:
    def __init__(self):
        self.shapes = []

    def detectAndCompute(self, gray, mask):
        self.shapes.append(gray.shape)
        kp = [cv2.KeyPoint(8, 8, 4) for _ in range(12)]
        des = np.arange(12 * 128, dtype=np.float32).reshape(12, 128)
        return kp, des


def test_floor_reference_is_downscaled_and_cache_is_bounded(tmp_path):
    floors = []
    for fid in (1, 2, 3):
        img = np.zeros((300, 500, 4), np.uint8)
        img[:, :, 3] = 255
        cv2.circle(img, (100 + fid * 20, 100), 18, (40 * fid, 90, 200, 255), -1)
        cv2.imwrite(str(tmp_path / f"{fid}.png"), img)
        floors.append({"id": fid, "group_id": fid, "rect": [1000, 1000, 2000, 1600]})
    (tmp_path / "floors.json").write_text(json.dumps(floors), encoding="utf-8")

    sift = SpySift()
    resolver = FloorResolver(tmp_path / "floors.json", tmp_path, sift,
                             max_entries=2, max_bytes=1 << 20, max_side=64)
    try:
        for floor in floors:
            resolver._reference(floor)
        # SIFT only ever sees the bounded reference image.
        assert sift.shapes and max(max(shape) for shape in sift.shapes) <= 64
        stats = resolver.stats()
        assert stats["entries"] == 2
        assert stats["max_entries"] == 2
        assert stats["max_bytes"] == 1 << 20
        assert stats["max_side"] == 64
        assert stats["bytes"] > 0
        resolver.clear()
        assert resolver.stats()["entries"] == 0
        assert resolver.stats()["bytes"] == 0
    finally:
        resolver.clear()


def test_atlas_floor_index_is_lazy_and_releasable(monkeypatch, tmp_path):
    map_path = tmp_path / "map.npz"
    floor_path = tmp_path / "floor.npz"
    map_path.write_bytes(b"")
    floor_path.write_bytes(b"")
    calls = []

    def fake_load(path):
        calls.append(str(path))
        if str(path) == str(floor_path):
            return np.array([7], dtype=np.int64), np.ones((5, 2), np.float32), np.zeros((5, 128), np.float32)
        return np.array([1], dtype=np.int64), np.ones((8, 2), np.float32), np.zeros((8, 128), np.float32)

    def fake_train(des):
        return SimpleNamespace(n=len(des))

    monkeypatch.setattr(matcher_mod, "load_index", fake_load)
    monkeypatch.setattr(matcher_mod, "train", fake_train)

    m = AtlasMatcher(map_path, floor_path, enable_flow=False, background_reanchor=False)
    try:
        assert [path for path in calls] == [str(map_path)]
        assert m.floor_tree is None and m.floor_pts is None and m.floor_resolver is not None
        assert m.ensure_floor_index() is True
        assert str(floor_path) in calls
        assert m.floor_tree is not None and m.floor_pts is not None
        # Production config disables reanchor, so the raw 100MB descriptor
        # block is not kept after the FLANN tree owns it.
        assert m.floor_des is None
        assert m.memory_stats()["floor_index_loaded"] is True
        epoch = m._floor_release_epoch
        m.release_floor_index()
        assert m.floor_tree is None and m.floor_pts is None and m.floor_rect is None
        assert m.floor_resolver.stats()["entries"] == 0
        # A warmup future queued before release must not repopulate the index.
        assert m.ensure_floor_index(epoch) is False
        assert m.floor_tree is None
    finally:
        m.close()

    # Reanchor needs the descriptors to build its anchor tree, so that mode
    # deliberately keeps them.
    m = AtlasMatcher(map_path, floor_path, enable_flow=True, background_reanchor=True)
    try:
        m.ensure_floor_index()
        assert m.floor_des is not None
    finally:
        m.close()
