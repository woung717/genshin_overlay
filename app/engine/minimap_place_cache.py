"""검증된 미니맵 장소 키프레임 캐시(세션 메모리).

큰 지도 자동 보정이 절대 위치를 검증한 미니맵 크롭만 저장한다. 미니맵 추적이
lost가 되면 현재 크롭을 캐시 키프레임들과 매칭해 앵커를 복구한다. atlas 전체를
주기적으로 스캔하지 않고, 이미 방문해 위치가 검증된 장면만 검색한다.

키프레임은 원본 이미지가 아니라 SIFT keypoints/descriptors와 그 중심의 atlas
좌표·배율만 보관한다. 저장 시점의 capture 폭을 1920px 기준 배율로 함께
정규화해 해상도가 달라져도 zoom 레벨을 판정할 수 있게 한다.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
import secrets
import time

import cv2
import numpy as np

from minimap_tracker import fit_similarity, tracking_mask

# 1× 실측값. atlas px / 1920px capture px.
REFERENCE_SCALE_1920 = 0.833
ZOOM_1X_RANGE = (0.72, 1.30)
ZOOM_2X_RANGE = (0.42, 0.58)
ZOOM_3X_RANGE = (0.28, 0.39)

# 캐시 쓰기 품질 게이트. 자동 보정이 검증한 절대 위치만 저장한다.
ADD_MIN_FEATURES = 80
ADD_MIN_INLIERS = 30
ADD_MIN_SCORE = 0.55
ADD_MAX_ROTATION = math.radians(2.0)

# 캐시 조회 품질 게이트. 2×/3×와 다른 장소를 잘못 적용하지 않도록 보수적으로.
MATCH_MIN_GOOD = 10
MATCH_MIN_INLIERS = 24
MATCH_MAX_REPROJ = 2.0
MATCH_MAX_ROTATION = math.radians(3.0)
MATCH_MIN_SCORE = 0.55
MATCH_ZOOM_RANGE = (0.80, 1.25)
MATCH_MAX_SHIFT_RATIO = 0.60
MATCH_AMBIGUITY_MARGIN = 1.4
MATCH_AMBIGUITY_ABSOLUTE = 4.0

# 같은 장소로 보고 중복 저장을 생략하는 범위.
DEDUPE_ATLAS_PX = 24.0
DEDUPE_SCALE_RATIO = 0.02

# 두 번의 조회 결과가 같은 장소인지 판정하는 범위.
CONFIRM_MAX_ATLAS_PX = 8.0
CONFIRM_MAX_SCALE_RATIO = 0.02

DEFAULT_MAX_ENTRIES = 256
DEFAULT_MAX_BYTES = 64 * 1024 * 1024
RATIO_TEST = 0.75

# 추적 중 경로 키프레임 저장 간격. 정지 상태에서도 2초에 1회, 이동 중에는
# atlas 80px마다 후보를 만든다. dedupe가 같은 장소 반복 저장을 막는다.
TRACK_MIN_INTERVAL_SECONDS = 2.0
TRACK_MIN_ATLAS_PX = 80.0

# 절대 위치가 검증된 앵커 출처. manual은 사용자가 지정한 추정값이고 place는
# 캐시 복원 결과이므로 경로 저장에 쓰지 않는다(자기 강화 방지).
TRACK_WRITE_SOURCES = frozenset(("player", "center", "auto"))


def _finite(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _prepare_gray(crop) -> np.ndarray | None:
    """캐시 저장/조회가 함께 쓰는 전처리. BGR·그레이 입력을 모두 받는다."""
    if crop is None:
        return None
    image = np.asarray(crop)
    if image.size == 0:
        return None
    if image.ndim == 3:
        if image.shape[2] < 3:
            return None
        image = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    elif image.ndim != 2:
        return None
    if min(image.shape[:2]) < 40:
        return None
    blurred = cv2.GaussianBlur(image, (3, 3), 0)
    return cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(blurred)


def _square(gray: np.ndarray | None) -> np.ndarray | None:
    """미니맵 크롭을 가장 큰 짝수 정사각형으로 맞춘다(마스크 크기 일치)."""
    if gray is None or gray.size == 0:
        return None
    h, w = gray.shape[:2]
    size = min(h, w)
    size -= size % 2
    if size < 40:
        return None
    x0, y0 = (w - size) // 2, (h - size) // 2
    return gray[y0:y0 + size, x0:x0 + size]


def _zoom_level(scale_1920: float) -> int | None:
    """1920px 기준 절대 배율을 1×/2×/3× 레벨로 분류한다."""
    if not _finite(scale_1920) or scale_1920 <= 0:
        return None
    ratio = scale_1920 / REFERENCE_SCALE_1920
    for level, (low, high) in ((1, ZOOM_1X_RANGE), (2, ZOOM_2X_RANGE), (3, ZOOM_3X_RANGE)):
        if low <= ratio <= high:
            return level
    return None


def place_candidates_consistent(
    first: dict | None,
    second: dict | None,
    *,
    max_atlas_px: float = CONFIRM_MAX_ATLAS_PX,
    max_scale_ratio: float = CONFIRM_MAX_SCALE_RATIO,
) -> bool:
    """0.6초 간격 두 후보가 같은 캐시 장소·같은 위치·같은 배율인지 확인한다."""
    if not first or not second:
        return False
    if first.get("cache_id") != second.get("cache_id"):
        return False
    if first.get("map_id") != second.get("map_id"):
        return False
    if (first.get("floor_id") or None) != (second.get("floor_id") or None):
        return False
    try:
        dx = float(first["x"]) - float(second["x"])
        dy = float(first["y"]) - float(second["y"])
        scale_a = float(first["scale"])
        scale_b = float(second["scale"])
    except (KeyError, TypeError, ValueError):
        return False
    if not all(math.isfinite(v) for v in (dx, dy, scale_a, scale_b)):
        return False
    if math.hypot(dx, dy) > float(max_atlas_px):
        return False
    if scale_a <= 0 or scale_b <= 0:
        return False
    return abs(scale_b / scale_a - 1.0) <= float(max_scale_ratio)


@dataclass
class PlaceKeyframe:
    """한 번 위치가 검증된 미니맵 장면."""

    id: str
    map_id: int
    floor_id: int | None
    atlas_x: float
    atlas_y: float
    scale: float
    scale_1920: float
    crop_size: int
    zoom_level: int
    keypoints: np.ndarray
    descriptors: np.ndarray
    source: str
    inliers: int
    score: float
    rotation: float
    created_at: int
    last_used_at: int


class MinimapPlaceCache:
    """세션 메모리 키프레임 캐시.

    Phase 0/1 범위에서는 디스크에 저장하지 않는다. 엔진이 재시작되면 캐시도
    비어 있으며, 캐시 매칭으로 복원한 앵커는 다시 쓰지 않는다(자기 강화 방지).
    """

    def __init__(self, *, max_entries: int = DEFAULT_MAX_ENTRIES,
                 max_bytes: int = DEFAULT_MAX_BYTES, clock=time.time) -> None:
        self.entries: list[PlaceKeyframe] = []
        self.max_entries = max(1, int(max_entries))
        self.max_bytes = max(1, int(max_bytes))
        self._clock = clock
        self._sift = None
        self.last_reason = ""
        self.last_candidates = 0
        self._index_dirty = True
        self._flann = None
        self._desc_entry = np.empty(0, np.int32)
        self._desc_local = np.empty(0, np.int32)

    @property
    def has_entries(self) -> bool:
        return bool(self.entries)

    def clear(self, reason: str = "") -> None:
        self.entries.clear()
        self.last_reason = reason
        self.last_candidates = 0
        self._index_dirty = True
        self._flann = None
        self._desc_entry = np.empty(0, np.int32)
        self._desc_local = np.empty(0, np.int32)

    def _sift_detector(self):
        if self._sift is None:
            self._sift = cv2.SIFT_create(nfeatures=500, contrastThreshold=0.01, edgeThreshold=12)
        return self._sift

    def _features(self, gray: np.ndarray):
        size = min(gray.shape[:2])
        mask = tracking_mask(size // 2)
        keypoints, descriptors = self._sift_detector().detectAndCompute(gray, mask)
        if descriptors is None or len(keypoints) == 0:
            return np.empty((0, 2), np.float32), None
        points = np.float32([kp.pt for kp in keypoints]).reshape(-1, 2)
        return points, np.asarray(descriptors, np.float32)

    def _now_ms(self) -> int:
        return int(self._clock() * 1000)

    def _find_dedupe(self, *, map_id: int, floor_id: int | None, atlas_x: float,
                     atlas_y: float, scale_1920: float) -> PlaceKeyframe | None:
        floor = floor_id if isinstance(floor_id, int) and not isinstance(floor_id, bool) and floor_id > 0 else None
        for entry in self.entries:
            if entry.map_id != map_id or (entry.floor_id or None) != floor:
                continue
            if math.hypot(entry.atlas_x - atlas_x, entry.atlas_y - atlas_y) > DEDUPE_ATLAS_PX:
                continue
            if entry.scale_1920 > 0:
                if abs(scale_1920 / entry.scale_1920 - 1.0) > DEDUPE_SCALE_RATIO:
                    continue
            return entry
        return None

    @staticmethod
    def _entry_bytes(entry: PlaceKeyframe) -> int:
        points = len(entry.keypoints) if entry.keypoints is not None else 0
        descriptors = len(entry.descriptors) if entry.descriptors is not None else 0
        return points * 8 + descriptors * 128 * 4 + 2048

    def _prune(self) -> None:
        if not self.entries:
            return
        changed = False
        if len(self.entries) > self.max_entries:
            self.entries.sort(key=lambda e: (e.last_used_at, e.created_at))
            del self.entries[:len(self.entries) - self.max_entries]
            changed = True
        total = sum(self._entry_bytes(entry) for entry in self.entries)
        if total > self.max_bytes:
            self.entries.sort(key=lambda e: (e.last_used_at, e.created_at))
            while len(self.entries) > 1 and total > self.max_bytes:
                removed = self.entries.pop(0)
                total -= self._entry_bytes(removed)
                changed = True
        if changed:
            self._index_dirty = True

    def replace_entries(self, entries) -> None:
        """디스크에서 읽은 키프레임으로 세션 캐시를 교체한다."""
        self.entries = list(entries)
        self._prune()
        self._index_dirty = True
        self._flann = None
        self._desc_entry = np.empty(0, np.int32)
        self._desc_local = np.empty(0, np.int32)

    def add_crop(
        self,
        crop,
        *,
        center_atlas: tuple[float, float],
        scale: float,
        capture_width: float,
        map_id: int,
        floor_id: int | None,
        source: str,
        inliers: int,
        score: float,
        rotation: float,
    ) -> PlaceKeyframe | None:
        """자동 보정이 검증한 절대 위치의 미니맵 크롭을 키프레임으로 저장한다.

        품질 게이트나 1× 범위를 통과하지 못하면 조용히 None을 돌려준다.
        같은 장소의 기존 키프레임이 있으면 품질이 더 좋을 때만 교체한다.
        """
        if not isinstance(map_id, int) or isinstance(map_id, bool) or map_id <= 0:
            return None
        if not _finite(scale) or scale <= 0 or not _finite(capture_width) or capture_width <= 0:
            return None
        if not _finite(center_atlas[0]) or not _finite(center_atlas[1]):
            return None
        source = str(source)
        # tracking 키프레임은 큰 지도 보정 inliers/score가 없다. 대신 호출부가
        # 추적이 정상(lost/warmup 아님)일 때만 넘긴다. 나머지 경로는 기존
        # 절대 위치 품질 게이트를 그대로 적용한다.
        if source != "tracking":
            if not _finite(inliers) or int(inliers) < ADD_MIN_INLIERS:
                return None
            if not _finite(score) or float(score) < ADD_MIN_SCORE:
                return None
            if not _finite(rotation) or abs(float(rotation)) > ADD_MAX_ROTATION:
                return None
        elif not _finite(rotation) or abs(float(rotation)) > ADD_MAX_ROTATION:
            return None
        gray = _square(_prepare_gray(crop))
        if gray is None:
            return None
        scale_1920 = float(scale) * float(capture_width) / 1920.0
        level = _zoom_level(scale_1920)
        if level != 1:
            # Phase 1은 1× 키프레임만 저장한다. 2×/3×는 특징점이 부족하고
            # 기존 상대 추적·큰 지도 보정으로 충분히 복구된다.
            return None
        keypoints, descriptors = self._features(gray)
        if descriptors is None or len(keypoints) < ADD_MIN_FEATURES:
            return None
        now = self._now_ms()
        floor = floor_id if isinstance(floor_id, int) and not isinstance(floor_id, bool) and floor_id > 0 else None
        existing = self._find_dedupe(
            map_id=map_id, floor_id=floor,
            atlas_x=float(center_atlas[0]), atlas_y=float(center_atlas[1]),
            scale_1920=scale_1920,
        )
        if existing is not None:
            existing.last_used_at = now
            # 검증된 보정 키프레임을 추적 키프레임이 덮지 않는다.
            if source == "tracking" and existing.source != "tracking":
                return None
            better = (int(inliers) >= existing.inliers + 6 and float(score) >= existing.score - 0.02)
            if not better:
                return None
            existing.atlas_x = float(center_atlas[0])
            existing.atlas_y = float(center_atlas[1])
            existing.scale = float(scale)
            existing.scale_1920 = scale_1920
            existing.crop_size = int(gray.shape[0])
            existing.zoom_level = level
            existing.keypoints = keypoints
            existing.descriptors = descriptors
            existing.source = str(source)
            existing.inliers = int(inliers)
            existing.score = float(score)
            existing.rotation = float(rotation)
            self._index_dirty = True
            return existing
        entry = PlaceKeyframe(
            id=f"{map_id}:{floor or 0}:{now}:{secrets.token_hex(2)}",
            map_id=map_id,
            floor_id=floor,
            atlas_x=float(center_atlas[0]),
            atlas_y=float(center_atlas[1]),
            scale=float(scale),
            scale_1920=scale_1920,
            crop_size=int(gray.shape[0]),
            zoom_level=level,
            keypoints=keypoints,
            descriptors=descriptors,
            source=str(source),
            inliers=int(inliers),
            score=float(score),
            rotation=float(rotation),
            created_at=now,
            last_used_at=now,
        )
        self.entries.append(entry)
        self._prune()
        self._index_dirty = True
        return entry

    def _ensure_index(self):
        if not self._index_dirty and self._flann is not None:
            return self._flann
        descriptors: list[np.ndarray] = []
        entry_indices: list[np.ndarray] = []
        local_indices: list[np.ndarray] = []
        for index, entry in enumerate(self.entries):
            if entry.descriptors is None or len(entry.descriptors) == 0:
                continue
            descriptors.append(np.asarray(entry.descriptors, np.float32))
            entry_indices.append(np.full(len(entry.descriptors), index, np.int32))
            local_indices.append(np.arange(len(entry.descriptors), dtype=np.int32))
        self._index_dirty = False
        if not descriptors:
            self._flann = None
            self._desc_entry = np.empty(0, np.int32)
            self._desc_local = np.empty(0, np.int32)
            return None
        all_descriptors = np.ascontiguousarray(np.vstack(descriptors), np.float32)
        # SIFT는 float descriptor이므로 KDTree FLANN을 쓴다. 항목이 적을 때는
        # BFMatcher가 더 단순하지만, 캐시 상한(256개)에서는 FLANN이 안전하다.
        flann = cv2.FlannBasedMatcher(dict(algorithm=1, trees=4), dict(checks=32))
        flann.add([all_descriptors])
        flann.train()
        self._flann = flann
        self._desc_entry = np.concatenate(entry_indices)
        self._desc_local = np.concatenate(local_indices)
        return flann

    def _scope_matches(self, entry: PlaceKeyframe, map_id: int | None, floor_id: int | None) -> bool:
        if map_id is not None and entry.map_id != map_id:
            return False
        if floor_id is not None and (entry.floor_id or None) != floor_id:
            return False
        return entry.zoom_level == 1

    def match(
        self,
        gray,
        *,
        map_id: int | None = None,
        floor_id: int | None = None,
        capture_width: float = 1920.0,
    ) -> dict | None:
        """현재 미니맵 크롭을 캐시 키프레임과 매칭해 atlas 위치 후보를 만든다.

        성공 시 cache_id/map_id/floor_id/x/y/scale과 품질 지표를 돌려준다.
        실패 사유는 last_reason에 남는다. 첫 후보를 바로 적용하지 않고
        호출부가 0.6초 뒤 place_candidates_consistent()로 확인한다.
        """
        self.last_reason = ""
        self.last_candidates = 0
        if not self.entries:
            self.last_reason = "no_entries"
            return None
        if not _finite(capture_width) or capture_width <= 0:
            self.last_reason = "no_frame"
            return None
        prepared = _square(_prepare_gray(gray))
        if prepared is None:
            self.last_reason = "no_frame"
            return None
        size = min(prepared.shape[:2])
        keypoints, descriptors = self._features(prepared)
        if descriptors is None or len(keypoints) < 12:
            self.last_reason = "no_match"
            return None
        flann = self._ensure_index()
        if flann is None:
            self.last_reason = "no_entries"
            return None
        try:
            pairs = flann.knnMatch(descriptors, k=2)
        except cv2.error:
            self.last_reason = "no_match"
            return None
        groups: dict[int, list[tuple[int, int]]] = {}
        for pair in pairs:
            if len(pair) != 2:
                continue
            first, second = pair
            if first.distance >= RATIO_TEST * second.distance:
                continue
            train_index = int(first.trainIdx)
            if train_index < 0 or train_index >= len(self._desc_entry):
                continue
            entry_index = int(self._desc_entry[train_index])
            if entry_index < 0 or entry_index >= len(self.entries):
                continue
            entry = self.entries[entry_index]
            if not self._scope_matches(entry, map_id, floor_id):
                continue
            local_index = int(self._desc_local[train_index])
            groups.setdefault(entry_index, []).append((local_index, int(first.queryIdx)))
        candidates: list[dict] = []
        miss_reason = "no_match"
        for entry_index, matches in groups.items():
            if len(matches) < MATCH_MIN_GOOD:
                continue
            entry = self.entries[entry_index]
            src = np.float32([entry.keypoints[local] for local, _ in matches]).reshape(-1, 2)
            dst = np.float32([keypoints[query] for _, query in matches]).reshape(-1, 2)
            result = fit_similarity(
                src, dst,
                center=(size / 2.0, size / 2.0),
                center_ref=(entry.crop_size / 2.0, entry.crop_size / 2.0),
                min_inliers=MATCH_MIN_INLIERS,
                max_reproj=MATCH_MAX_REPROJ,
                max_rotation=MATCH_MAX_ROTATION,
            )
            if result is None:
                miss_reason = "low_inliers"
                continue
            z = float(result["scale"])
            # capture 해상도가 달라지면 프레임 간 배율 z에 해상도 비율이 섞인다.
            # 유효 zoom 레벨은 키프레임 대비 crop 크기 비율로 보정해 판정한다.
            zoom_factor = z * float(entry.crop_size) / float(size)
            if not (MATCH_ZOOM_RANGE[0] <= zoom_factor <= MATCH_ZOOM_RANGE[1]):
                miss_reason = "wrong_zoom"
                continue
            if float(result["score"]) < MATCH_MIN_SCORE:
                miss_reason = "low_score"
                continue
            sx, sy = result["center_shift"]
            if math.hypot(sx, sy) > size * MATCH_MAX_SHIFT_RATIO:
                miss_reason = "large_shift"
                continue
            scale = float(entry.scale) / z
            if not _finite(scale) or scale <= 0:
                continue
            x = float(entry.atlas_x) - float(sx) * scale
            y = float(entry.atlas_y) - float(sy) * scale
            if not (_finite(x) and _finite(y)):
                continue
            candidates.append({
                "cache_id": entry.id,
                "map_id": entry.map_id,
                "floor_id": entry.floor_id,
                "x": x,
                "y": y,
                "scale": scale,
                "scale_1920": scale * float(capture_width) / 1920.0,
                "method": "sift",
                "inliers": int(result["inliers"]),
                "score": float(result["score"]),
                "rotation": float(result["rotation"]),
                "center_shift": (float(sx), float(sy)),
                "reproj": float(result["reproj"]),
                "zoom_factor": zoom_factor,
            })
        self.last_candidates = len(candidates)
        if not candidates:
            self.last_reason = miss_reason
            return None
        candidates.sort(key=lambda c: (c["inliers"], c["score"]), reverse=True)
        best = candidates[0]
        if len(candidates) > 1:
            runner = candidates[1]
            if best["inliers"] < runner["inliers"] * MATCH_AMBIGUITY_MARGIN + MATCH_AMBIGUITY_ABSOLUTE:
                self.last_reason = "ambiguous"
                return None
        now = self._now_ms()
        for entry in self.entries:
            if entry.id == best["cache_id"]:
                entry.last_used_at = now
                break
        self.last_reason = "ok"
        return best
