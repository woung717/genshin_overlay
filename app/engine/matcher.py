"""SIFT localization and bounded optical flow in atlas pixel coordinates.

NPZ descriptors are validated float32 SIFT data, never pickled objects. A match
must cover both axes of the screen: a minimap-sized coincidence is not a map.
Floor IDs are resolved from each floor image, never the first overlapping rect.
"""
from __future__ import annotations

import json
import copy
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import math
import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np
from detector import make_mask

# Floor references are rendered only to disambiguate overlapping layers, so a
# small image is enough. SIFT allocates large pyramid buffers proportional to
# the input image; 480px keeps the retained peak low without losing the tested
# floor signatures. Env overrides are read in FloorResolver.__init__ so tests
# and benchmarks can configure them after import.
FLOOR_REFERENCE_MAX_SIDE = 480
FLOOR_CACHE_MAX_ENTRIES = 12
FLOOR_CACHE_MAX_BYTES = 96 << 20


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default
# Close map zoom magnifies the atlas art several times over the 1280px query,
# so SIFT matches the native-scale index poorly and fit_pairs rejects the low
# inlier ratio. Retry SIFT on smaller queries only after the base attempt fails.
FALLBACK_QUERY_FACTORS = (0.5625, 0.4, 0.28125, 0.2)


def load_index(path):
    with np.load(path, allow_pickle=False) as data:
        # npz members are fresh arrays. astype(float32) would copy the whole
        # descriptor block (150MB across both indexes) for no reason.
        pts = np.asarray(data["pts"], dtype=np.float32)
        des = np.asarray(data["des"], dtype=np.float32)
        stamp = np.array(data["stamp"], copy=True)
    if pts.ndim != 2 or pts.shape[1] != 2 or des.shape != (len(pts), 128) or len(pts) < 2:
        raise ValueError(f"invalid SIFT index: {path}")
    if not np.isfinite(pts).all() or not np.isfinite(des).all():
        raise ValueError("non-finite SIFT index")
    return stamp, pts, des


def train(des, checks=16):
    # checks=64 대비 knnMatch가 지배 비용(전역 매칭 중앙값 133→69ms)인데,
    # 2026-12-08 녹화 표본 7프레임에서 pose 중심은 동일하고 인라이어는
    # 10~15%만 줄었다(게이트 12개 대비 수백 개). 같은 위치의 두 번째
    # 이웃을 더 자주 반환해 비율 테스트가 거르는 구조라 오pose보다
    # 미매칭 쪽으로 실패한다. FloorResolver 참조 트리만 Ambiguity 판정
    # 정밀도를 위해 64를 유지한다.
    flann = cv2.FlannBasedMatcher(dict(algorithm=1, trees=4), dict(checks=checks))
    flann.add([np.ascontiguousarray(des, dtype=np.float32)])
    flann.train()
    return flann


def fit_pairs(src, dst, width, height, *, min_inliers=12, min_spread=.20):
    if len(src) < min_inliers:
        return None
    a, keep = cv2.estimateAffinePartial2D(np.float32(src), np.float32(dst), method=cv2.RANSAC,
                                        ransacReprojThreshold=4, maxIters=2500, confidence=.999)
    if a is None or keep is None:
        return None
    good = keep.ravel().astype(bool)
    n = int(good.sum())
    if n < min_inliers or n / len(src) < .45:
        return None
    s = math.hypot(a[0, 0], a[1, 0])
    if not .08 <= s <= 16 or abs(math.degrees(math.atan2(a[1, 0], a[0, 0]))) > 8:
        return None
    source, target = np.asarray(src)[good].reshape(-1, 2), np.asarray(dst)[good].reshape(-1, 2)
    spread = np.ptp(source, axis=0) / np.array([width, height])
    if np.min(spread) < min_spread:
        return None
    error = np.linalg.norm(cv2.transform(source.reshape(-1, 1, 2), a).reshape(-1, 2) - target, axis=1)
    if float(np.median(error)) > 3:
        return None
    center = cv2.transform(np.float32([[[width / 2, height / 2]]]), a)[0, 0]
    return {"affine": a.ravel().tolist(), "zoom": 1 / s, "inliers": n,
            "ratio": n / len(src), "center_atlas": center.tolist(),
            "rotation": math.degrees(math.atan2(float(a[1, 0]), float(a[0, 0]))),
            "spread": spread.tolist(), "error": float(np.median(error)),
            "_src": source, "_dst": target}


class FloorResolver:
    def __init__(self, floors_path, images_path, sift, *, max_entries=None, max_bytes=None, max_side=None):
        # UTF-8을 명시한다. Windows 기본 로캘(cp949 등)이 한글 층 이름을
        # 디코딩하다 실패하면 캡처/엔진 구성 전체가 중단된다.
        self.floors = json.loads(Path(floors_path).read_text(encoding="utf-8")) if Path(floors_path).exists() else []
        self.images_path, self.sift = Path(images_path), sift
        self.cache = OrderedDict()
        self._cache_bytes = 0
        env_entries = _env_int("GENSHIN_OVERLAY_FLOOR_CACHE_ENTRIES", FLOOR_CACHE_MAX_ENTRIES)
        env_bytes = _env_int("GENSHIN_OVERLAY_FLOOR_CACHE_BYTES", FLOOR_CACHE_MAX_BYTES)
        env_side = _env_int("GENSHIN_OVERLAY_FLOOR_MAX_SIDE", FLOOR_REFERENCE_MAX_SIDE)
        self.max_entries = max(1, env_entries if max_entries is None else int(max_entries))
        self.max_bytes = max(1, env_bytes if max_bytes is None else int(max_bytes))
        self.max_side = max(64, env_side if max_side is None else int(max_side))

    def _resize_reference(self, img):
        """Bound the image passed to SIFT.

        Floor images are high-resolution source art. A 1000-4000px PNG makes
        OpenCV allocate hundreds of MB of SIFT pyramid buffers per reference,
        which the allocator retains. The rect mapping below scales keypoints
        back to atlas coordinates, so resolution is not part of the contract.
        """
        h, w = img.shape[:2]
        longest = max(h, w)
        if longest <= self.max_side:
            return img
        scale = self.max_side / float(longest)
        size = (max(1, round(w * scale)), max(1, round(h * scale)))
        return cv2.resize(img, size, interpolation=cv2.INTER_AREA)

    @staticmethod
    def _estimate_bytes(pts, des):
        # FLANN keeps its own descriptor copy plus KD-tree nodes. This is only
        # an eviction budget, so a conservative 2x descriptor estimate is fine.
        return int(pts.nbytes + des.nbytes * 2)

    def _store(self, fid, result, nbytes):
        if fid in self.cache:
            _, old = self.cache.pop(fid)
            self._cache_bytes -= old
        self.cache[fid] = (result, nbytes)
        self._cache_bytes += nbytes
        while len(self.cache) > self.max_entries or self._cache_bytes > self.max_bytes:
            if len(self.cache) <= 1:
                break
            _, (_, old) = self.cache.popitem(last=False)
            self._cache_bytes -= old

    def _reference(self, floor):
        fid = floor["id"]
        hit = self.cache.get(fid)
        if hit is not None:
            self.cache.move_to_end(fid)
            return hit[0]
        img = cv2.imread(str(self.images_path / f"{fid}.png"), cv2.IMREAD_UNCHANGED)
        result = None
        nbytes = 0
        if img is not None and img.ndim == 3:
            img = self._resize_reference(img)
            mask = np.uint8(img[:, :, 3] > 120) * 255 if img.shape[2] == 4 else None
            if mask is not None:
                mask = cv2.erode(mask, np.ones((3, 3), np.uint8))
            gray = cv2.cvtColor(img[:, :, :3], cv2.COLOR_BGR2GRAY)
            kp, des = self.sift.detectAndCompute(gray, mask)
            if des is not None and len(kp) >= 8:
                x0, y0, x1, y1 = floor["rect"]
                pts = np.float32([[x0 + k.pt[0] * (x1 - x0) / img.shape[1],
                                   y0 + k.pt[1] * (y1 - y0) / img.shape[0]] for k in kp])
                result = (pts, train(des, checks=64))
                nbytes = self._estimate_bytes(pts, des)
        self._store(fid, result, nbytes)
        return result

    def clear(self):
        self.cache.clear()
        self._cache_bytes = 0

    def stats(self):
        return {"entries": len(self.cache), "bytes": self._cache_bytes,
                "max_entries": self.max_entries, "max_bytes": self.max_bytes,
                "max_side": self.max_side}

    def resolve(self, query_pts, query_des, hint, width, height, floor_id=None):
        if query_des is None or hint is None:
            return None
        center = hint["center_atlas"]
        # Only spatially plausible floors, but rect membership is not evidence of
        # which overlapping layer is visible. Verify unique PNG features next.
        candidates = [f for f in self.floors if f["rect"][0] - 200 <= center[0] <= f["rect"][2] + 200 and
                      f["rect"][1] - 200 <= center[1] <= f["rect"][3] + 200 and
                      (floor_id is None or f["id"] == floor_id)]
        winners = []
        for f in candidates:
            ref = self._reference(f)
            if ref is None:
                continue
            pts, tree = ref
            pairs = [m for pair in tree.knnMatch(query_des, k=2) if len(pair) == 2 for m, n in [pair] if m.distance < .68 * n.distance]
            if len(pairs) < 8:
                continue
            src = np.float32([query_pts[m.queryIdx] for m in pairs])
            dst = np.float32([pts[m.trainIdx] for m in pairs])
            result = fit_pairs(src, dst, width, height, min_inliers=8, min_spread=.035)
            if result is None:
                continue
            # PNG fit must agree with the global atlas alignment, not just find
            # a similar little motif somewhere else on the image.
            if np.linalg.norm(np.array(result["center_atlas"]) - center) > 20:
                continue
            result.update(floor_id=f["id"], group_id=f["group_id"])
            winners.append(result)
        winners.sort(key=lambda r: (r["inliers"], r["ratio"]), reverse=True)
        if not winners:
            return None
        if len(winners) > 1 and winners[0]["inliers"] < winners[1]["inliers"] * 1.3 + 3:
            return {"ambiguous": True, "candidates": [r["floor_id"] for r in winners]}
        return winners[0]


class AtlasMatcher:
    def __init__(self, map_index_path, floor_index_path=None, max_features=4000, *, regions=None, enable_flow=True, background_reanchor=True):
        self.stamp, self.map_pts, self.map_des = load_index(map_index_path)
        self.surface_tree = train(self.map_des)
        self.floor_pts = self.floor_des = self.floor_tree = None
        self.floor_rect = None
        self.floor_resolver = None
        self.regions = regions or []
        self.enable_flow = enable_flow
        self.background_reanchor = background_reanchor and enable_flow
        # Floor descriptors are only needed to build a second anchor tree. The
        # production engine disables flow/reanchor, so keeping 100MB of raw
        # descriptors resident there has no purpose.
        self._keep_floor_des = bool(self.background_reanchor)
        self.sift = cv2.SIFT_create(nfeatures=max_features)
        self.floor_index_path = Path(floor_index_path) if floor_index_path and Path(floor_index_path).exists() else None
        self._floor_index_lock = threading.Lock()
        self._floor_index_wanted = False
        self._floor_release_epoch = 0
        self._floor_warm_future = None
        if self.floor_index_path is not None:
            base = self.floor_index_path.parent
            self.floor_resolver = FloorResolver(base / "floors.json", base / "hoyolab/floors", self.sift)
        self._anchor_worker = None
        self._pending_anchor = None
        self._anchor_matcher = None
        # 지도 전역 인덱스와 층 인덱스는 서로 독립이다. 첫 인식(수백 ms)에서
        # 두 FLANN/RANSAC을 병렬로 돌려 첫 마커 표시를 앞당긴다.
        self._index_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="atlas-index")
        self.reanchor_count = 0
        self._epoch = 0
        self.reset()

    def localize_minimap(
        self,
        gray,
        *,
        expected: tuple[float, float],
        expected_scale: float,
        mask=None,
        search_radius: float = 200.0,
        min_inliers: int = 18,
        ratio_test: float = 0.75,
        max_scale_error: float = 0.18,
        min_spread: float = 0.08,
    ):
        """미니맵 크롭을 atlas 특징점 인덱스와 국소 매칭해 절대 위치를 구한다.

        현재 추적 위치(expected) 주변의 atlas 특징점만 후보로 남겨, 지형이
        비슷한 먼 장소로 튀는 오매칭을 막는다. 성공하면 미니맵 크롭 중심의
        atlas 좌표와 측정 배율을 돌려준다.
        """
        if gray is None or getattr(gray, "size", 0) == 0 or self.surface_tree is None:
            return None
        if not all(math.isfinite(float(v)) for v in (*expected, expected_scale)) or expected_scale <= 0:
            return None
        keypoints, descriptors = self.sift.detectAndCompute(gray, mask)
        if descriptors is None or len(keypoints) < 12:
            return None
        try:
            pairs = self.surface_tree.knnMatch(descriptors, k=2)
        except cv2.error:
            return None
        ex, ey = float(expected[0]), float(expected[1])
        radius = max(24.0, float(search_radius))
        src, dst = [], []
        for pair in pairs:
            if len(pair) != 2:
                continue
            first, second = pair
            if first.distance >= ratio_test * second.distance:
                continue
            train_index = int(first.trainIdx)
            if train_index < 0 or train_index >= len(self.map_pts):
                continue
            ax, ay = self.map_pts[train_index]
            if math.hypot(float(ax) - ex, float(ay) - ey) > radius:
                continue
            query_index = int(first.queryIdx)
            if query_index < 0 or query_index >= len(keypoints):
                continue
            src.append(keypoints[query_index].pt)
            dst.append((float(ax), float(ay)))
        if len(src) < max(10, int(min_inliers)):
            return None
        result = fit_pairs(
            np.float32(src), np.float32(dst),
            int(gray.shape[1]), int(gray.shape[0]),
            min_inliers=min_inliers, min_spread=min_spread,
        )
        if result is None:
            return None
        scale = 1.0 / float(result["zoom"])
        if not math.isfinite(scale) or scale <= 0:
            return None
        if abs(scale / float(expected_scale) - 1.0) > float(max_scale_error):
            return None
        cx, cy = (float(v) for v in result["center_atlas"])
        shift = (cx - ex, cy - ey)
        if math.hypot(*shift) > radius:
            return None
        return {
            "x": cx, "y": cy, "scale": scale, "shift": shift,
            "inliers": int(result["inliers"]), "score": float(result["ratio"]),
            "rotation": float(result["rotation"]),
        }

    def ensure_floor_index(self, epoch=None):
        """Load the floor index once, on first use or background warmup.

        The 100MB descriptor block and its FLANN tree are only useful while a
        map is open. Loading on demand keeps idle engine memory near the map
        index alone; release_floor_index() drops it again when capture stops.
        """
        if self.floor_index_path is None:
            return False
        if epoch is not None and epoch != self._floor_release_epoch:
            return False
        self._floor_index_wanted = True
        if self.floor_tree is not None:
            return True
        with self._floor_index_lock:
            if epoch is not None and epoch != self._floor_release_epoch:
                return False
            if not self._floor_index_wanted:
                return False
            if self.floor_tree is not None:
                return True
            _, pts, des = load_index(self.floor_index_path)
            tree = train(des)
            rect = (*pts.min(0).tolist(), *pts.max(0).tolist())
            self.floor_pts = pts
            self.floor_des = des if self._keep_floor_des else None
            self.floor_tree = tree
            self.floor_rect = rect
        return True

    def warm_floor_index(self):
        """Start loading the floor index without blocking the match worker."""
        if self.floor_index_path is None or self.floor_tree is not None:
            return
        if self._index_pool is None:
            return
        self._floor_index_wanted = True
        if self._floor_warm_future is None or self._floor_warm_future.done():
            epoch = self._floor_release_epoch
            self._floor_warm_future = self._index_pool.submit(self.ensure_floor_index, epoch)

    def release_floor_index(self):
        """Drop the floor index and all floor reference trees."""
        self._floor_index_wanted = False
        self._floor_release_epoch += 1
        with self._floor_index_lock:
            self.floor_tree = None
            self.floor_pts = None
            self.floor_des = None
            self.floor_rect = None
            if self.floor_resolver is not None:
                self.floor_resolver.clear()
        self._local = None

    def release_caches(self):
        """Drop per-map caches while keeping the indexes for the next map.

        Floor references are intentionally kept: they are bounded to 12 small
        (480px) trees by FloorResolver, and rebuilding them on every map open
        would trade a small, already-paid memory peak for avoidable CPU.
        """
        self._local = None
        self._anchor_matcher = None

    def memory_stats(self):
        return {
            "floor_index_loaded": self.floor_tree is not None,
            "floor_index_descriptors_kept": self.floor_des is not None,
            "floor_resolver": self.floor_resolver.stats() if self.floor_resolver is not None else None,
            "local_index": self._local is not None,
            "anchor_matcher": self._anchor_matcher is not None,
        }

    def reset(self):
        self._epoch += 1
        self.prev_affine = self.prev_atlas_center = None
        self._flow = None
        self._local = None
        self._last_anchor = 0

    def _match_index(self, qp, des, pts, tree, w, h):
        pairs = [m for pair in tree.knnMatch(des, k=2) if len(pair) == 2 for m, n in [pair] if m.distance < .72 * n.distance]
        if len(pairs) < 12:
            return None
        # One reference feature cannot create many independent correspondences.
        unique = {}
        for m in pairs:
            if m.trainIdx not in unique or m.distance < unique[m.trainIdx].distance:
                unique[m.trainIdx] = m
        pairs = list(unique.values())
        return fit_pairs(np.float32([qp[m.queryIdx] for m in pairs]),
                         np.float32([pts[m.trainIdx] for m in pairs]), w, h)

    def _map_id(self, result):
        center = result["center_atlas"]
        inside = [int(r["map_id"]) for r in self.regions if r["rect"][0] <= center[0] <= r["rect"][2] and r["rect"][1] <= center[1] <= r["rect"][3]]
        return inside[0] if len(inside) == 1 else None

    def _follow(self, gray, mask, now):
        self.last_flow_failure = None
        def fail(reason):
            self.last_flow_failure=reason
            return None
        if not self._flow or now - self._last_anchor >= (2.0 if self.background_reanchor else .8):
            return fail("anchor_expired")
        prev, source, atlas, last = self._flow
        if prev.shape != gray.shape or len(source) < 24 or last.get("floor_id") is not None:
            return fail("insufficient_points_or_layer")
        nxt, st1, _ = cv2.calcOpticalFlowPyrLK(prev, gray, source.reshape(-1, 1, 2), None, winSize=(21, 21), maxLevel=3)
        if nxt is None:
            return fail("forward_flow_failed")
        back, st2, _ = cv2.calcOpticalFlowPyrLK(gray, prev, nxt, None, winSize=(21, 21), maxLevel=3)
        if back is None:
            return fail("backward_flow_failed")
        nxt = nxt.reshape(-1, 2)
        good = st1.ravel().astype(bool) & st2.ravel().astype(bool) & (np.linalg.norm(source - back.reshape(-1, 2), axis=1) < 1)
        ix = np.clip(np.round(nxt[:, 0]).astype(int), 0, gray.shape[1] - 1)
        iy = np.clip(np.round(nxt[:, 1]).astype(int), 0, gray.shape[0] - 1)
        # A layer toggle can leave background topology in place but change
        # appearance. Do not carry a surface pose through such a transition.
        old_ix = np.clip(np.round(source[:, 0]).astype(int), 0, prev.shape[1] - 1)
        old_iy = np.clip(np.round(source[:, 1]).astype(int), 0, prev.shape[0] - 1)
        if good.sum() and np.median(np.abs(gray[iy[good], ix[good]].astype(float) - prev[old_iy[good], old_ix[good]].astype(float))) > 20:
            return fail("appearance_changed")
        good &= (nxt[:, 0] >= 0) & (nxt[:, 0] < gray.shape[1]) & (nxt[:, 1] >= 0) & (nxt[:, 1] < gray.shape[0]) & (mask[iy, ix] != 0)
        if good.sum() < 24:
            return fail("too_few_consistent_points")
        result = fit_pairs(nxt[good], atlas[good], gray.shape[1], gray.shape[0], min_inliers=24)
        if result is None:
            return fail("fit_rejected")
        result.update(map_id=last.get("map_id"), floor_id=None, layer_known=last.get("layer_known", True), mode="flow")
        return result

    def _recover_motion(self, gray, mask, now):
        # LK has a limited motion radius. Match adjacent screenshots, not the
        # entire atlas, when a fast drag/zoom jumps beyond that radius.
        if not self._flow or now-self._last_anchor>=2 or self.last_flow_failure not in (
                'too_few_consistent_points','fit_rejected','forward_flow_failed','backward_flow_failed','appearance_changed'):
            return None
        prev,_,_,last=self._flow
        if prev.shape!=gray.shape or last.get('floor_id') is not None:return None
        orb=cv2.ORB_create(nfeatures=1800,fastThreshold=12)
        before,des_before=orb.detectAndCompute(prev,mask)
        after,des_after=orb.detectAndCompute(gray,mask)
        if des_before is None or des_after is None:return None
        pairs=cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(des_after,des_before,k=2)
        unique={}
        for pair in pairs:
            if len(pair)==2 and pair[0].distance<.72*pair[1].distance:
                m=pair[0]
                if m.trainIdx not in unique or m.distance<unique[m.trainIdx].distance:unique[m.trainIdx]=m
        current=np.float32([after[m.queryIdx].pt for m in unique.values()])
        previous=np.float32([before[m.trainIdx].pt for m in unique.values()])
        pose=fit_pairs(current,previous,gray.shape[1],gray.shape[0],min_inliers=24)
        if pose is None:return None
        p,q=pose['_src'],pose['_dst']
        x=np.clip(np.round(p[:,0]).astype(int),0,gray.shape[1]-1);y=np.clip(np.round(p[:,1]).astype(int),0,gray.shape[0]-1)
        px=np.clip(np.round(q[:,0]).astype(int),0,gray.shape[1]-1);py=np.clip(np.round(q[:,1]).astype(int),0,gray.shape[0]-1)
        if np.median(np.abs(gray[y,x].astype(float)-prev[py,px].astype(float)))>20:return None
        atlas=cv2.transform(q.reshape(-1,1,2),np.array(last['affine']).reshape(2,3)).reshape(-1,2)
        result=fit_pairs(p,atlas,gray.shape[1],gray.shape[0],min_inliers=24)
        if result is not None:
            result.update(map_id=last.get('map_id'),floor_id=None,layer_known=last.get('layer_known',True),mode='flow')
        return result

    def match(self, frame_bgr, exclusions=(), *, floor_hint=None, surface_only=False, now=None):
        now = time.monotonic() if now is None else now
        h, w = frame_bgr.shape[:2]
        qscale = min(1, 1280 / w)
        query = cv2.resize(frame_bgr, (round(w * qscale), round(h * qscale))) if qscale < 1 else frame_bgr
        gray = cv2.createCLAHE(clipLimit=2, tileGridSize=(8, 8)).apply(cv2.cvtColor(query, cv2.COLOR_BGR2GRAY))
        full_mask = make_mask(frame_bgr.shape, exclusions)
        mask = cv2.resize(full_mask, (gray.shape[1], gray.shape[0]), interpolation=cv2.INTER_NEAREST)
        self.last_flow_failure=None
        self._accept_anchor(now)
        result = self._follow(gray, mask, now) if self.enable_flow and floor_hint is None else None
        if result is None and self.enable_flow and floor_hint is None:
            result=self._recover_motion(gray,mask,now)
        if result is None:
            # Overlap the one-time floor-index load with the SIFT query instead
            # of paying both serially on the first map open.
            floor_load = None
            if self.floor_resolver is not None and not surface_only and self.floor_tree is None and self._index_pool is not None:
                self._floor_index_wanted = True
                floor_load = self._index_pool.submit(self.ensure_floor_index, self._floor_release_epoch)
            # Try the base 1280px query first; only failures pay for the smaller
            # fallback queries that align SIFT features with the native atlas.
            queries = [(gray, mask)]
            base_qw, base_qh = gray.shape[1], gray.shape[0]
            seen_sizes = {(base_qw, base_qh)}
            for factor in FALLBACK_QUERY_FACTORS:
                tw, th = round(base_qw * factor), round(base_qh * factor)
                if tw < 64 or th < 64 or (tw, th) in seen_sizes:
                    continue
                seen_sizes.add((tw, th))
                scaled = cv2.resize(query, (tw, th), interpolation=cv2.INTER_AREA)
                scaled_gray = cv2.createCLAHE(clipLimit=2, tileGridSize=(8, 8)).apply(
                    cv2.cvtColor(scaled, cv2.COLOR_BGR2GRAY))
                scaled_mask = cv2.resize(full_mask, (tw, th), interpolation=cv2.INTER_NEAREST)
                queries.append((scaled_gray, scaled_mask))
            for attempt_gray, attempt_mask in queries:
                kp, des = self.sift.detectAndCompute(attempt_gray, attempt_mask)
                if des is None or len(kp) < 12:
                    continue
                qp = np.float32([k.pt for k in kp])
                des = np.ascontiguousarray(des, dtype=np.float32)
                if floor_load is not None:
                    try:
                        floor_load.result()
                    except Exception:
                        pass
                    floor_load = None

                def match_map():
                    found = None
                    if self._local is not None:
                        pts, tree = self._local
                        found = self._match_index(qp, des, pts, tree, attempt_gray.shape[1], attempt_gray.shape[0])
                    if found is None:
                        found = self._match_index(qp, des, self.map_pts, self.surface_tree,
                                                 attempt_gray.shape[1], attempt_gray.shape[0])
                    return found

                if self.floor_tree and not surface_only:
                    # 전역 지도/층 후보는 같은 query descriptor를 읽기만 하므로
                    # 병렬 실행해도 결과가 같다. 층 판별이 지도 인식보다 오래
                    # 걸려도 첫 표시가 그만큼 늦어지지 않는다.
                    map_future = self._index_pool.submit(match_map)
                    floor_future = self._index_pool.submit(
                        self._match_index, qp, des, self.floor_pts, self.floor_tree,
                        attempt_gray.shape[1], attempt_gray.shape[0])
                    attempt_result, floor = map_future.result(), floor_future.result()
                else:
                    attempt_result, floor = match_map(), None
                hint = floor or attempt_result
                resolved = self.floor_resolver.resolve(qp, des, hint, attempt_gray.shape[1], attempt_gray.shape[0], floor_hint) if self.floor_resolver and not surface_only else None
                if floor_hint is not None:
                    if not resolved or resolved.get("ambiguous"):
                        continue
                    attempt_result = resolved
                elif resolved and not resolved.get("ambiguous"):
                    # Keep the screen-wide pose; localized floor strokes only identify
                    # its layer, rather than replacing a well-constrained full fit.
                    attempt_result = dict(hint, floor_id=resolved["floor_id"], group_id=resolved["group_id"], layer_known=True)
                elif resolved and resolved.get("ambiguous"):
                    continue
                elif attempt_result is None and floor is not None:
                    continue  # underground-like, unidentified floor
                if attempt_result is None:
                    continue
                result, gray, mask = attempt_result, attempt_gray, attempt_mask
                result.setdefault("floor_id", None)
                result.setdefault("layer_known", True)
                result["map_id"] = self._map_id(result)
                result["mode"] = "sift"
                self._epoch += 1
                self._last_anchor = now
                center = np.array(result["center_atlas"])
                # Local search is only an optimization; failure retries global in this
                # same frame. Margin follows current view size, not a fixed region.
                radius = max(gray.shape) / result["zoom"] * 1.5
                keep = (np.abs(self.map_pts - center) < radius).all(axis=1)
                self._local = (self.map_pts[keep], train(self.map_des[keep])) if keep.sum() >= 32 else None
                break
            else:
                self.reset()
                return None
        if result["mode"]=="flow" and len(result["_src"])<160:
            # Absolute SIFT points disappear at viewport edges during a pan.
            # Replenish before the next LK step, inside the verified map hull.
            hull_mask=np.zeros_like(mask)
            hull=cv2.convexHull(result["_src"].astype(np.float32)).astype(np.int32)
            cv2.fillConvexPoly(hull_mask,hull,255)
            hull_mask=cv2.bitwise_and(hull_mask,mask)
            fresh=cv2.goodFeaturesToTrack(gray,maxCorners=320,qualityLevel=.015,minDistance=12,mask=hull_mask)
            if fresh is not None and len(fresh)>=128:
                source=fresh.reshape(-1,2)
                transform=np.array(result["affine"]).reshape(2,3)
                target=cv2.transform(source.reshape(-1,1,2),transform).reshape(-1,2)
                result["_src"]=source
                result["_dst"]=target.astype(np.float32)
        self._flow = (gray, result["_src"], result["_dst"], result.copy())
        # Convert query-local coordinates back to full capture pixels once.
        affine = np.array(result["affine"]).reshape(2, 3)
        sx, sy = gray.shape[1] / w, gray.shape[0] / h
        # cv2.resize maps pixel centers, including the half-pixel offset. Rounded
        # output height can differ from sx on a Retina/non-16:9 input.
        affine[:, 2] += affine[:, :2] @ np.array([(sx - 1) / 2, (sy - 1) / 2])
        affine[:, 0] *= sx
        affine[:, 1] *= sy
        result = {k: v for k, v in result.items() if not k.startswith("_")}
        result["affine"] = affine.ravel().tolist()
        result["zoom"] /= math.sqrt(sx * sy)
        result["center_atlas"] = (affine[:, :2] @ np.array([w / 2, h / 2]) + affine[:, 2]).tolist()
        if self.background_reanchor and result['mode']=='flow' and now-self._last_anchor >= .6 and self._pending_anchor is None:
            # Dedicated SIFT instance/state; the fast LK path never waits on it.
            if self._anchor_worker is None:
                self._anchor_worker=ThreadPoolExecutor(max_workers=1,thread_name_prefix='atlas-anchor')
            # Index construction is done once on the anchor worker, not per frame.
            snapshot=frame_bgr.copy()
            def reacquire():
                if self._anchor_matcher is None:
                    anchor=copy.copy(self)
                    anchor.enable_flow=anchor.background_reanchor=False
                    anchor._anchor_worker=anchor._pending_anchor=anchor._anchor_matcher=None
                    anchor.sift=cv2.SIFT_create(nfeatures=4000)
                    anchor.surface_tree=train(anchor.map_des)
                    if anchor.floor_des is not None:anchor.floor_tree=train(anchor.floor_des)
                    if anchor.floor_resolver is not None:
                        anchor.floor_resolver=copy.copy(anchor.floor_resolver)
                        anchor.floor_resolver.sift=anchor.sift
                        anchor.floor_resolver.cache=OrderedDict()
                        anchor.floor_resolver._cache_bytes=0
                    anchor.reset()
                    self._anchor_matcher=anchor
                return self._anchor_matcher.match(snapshot,exclusions,floor_hint=floor_hint,surface_only=surface_only,now=now)
            self._pending_anchor=(self._epoch,affine.copy(),self._anchor_worker.submit(reacquire),now)
        self.prev_affine = affine
        self.prev_atlas_center = tuple(result["center_atlas"])
        return result

    def _accept_anchor(self, now):
        pending=self._pending_anchor
        if pending is None or not pending[2].done():return
        self._pending_anchor=None
        self.last_anchor_failure=None
        epoch,reference,future,started=pending
        try: anchor=future.result()
        except Exception: return
        if epoch!=self._epoch or not self._flow or now-started>1.5:
            self.last_anchor_failure="stale";return
        prev,source,atlas,last=self._flow
        if not anchor:
            # A background search miss is not evidence that the observed motion
            # is wrong. Keep valid flow within its existing bounded deadline.
            self.last_anchor_failure="no_anchor";return
        if anchor.get('map_id')!=last.get('map_id') or anchor.get('floor_id')!=last.get('floor_id'):
            self.last_anchor_failure="map_or_floor_changed"
            self.reset();return
        correction=np.vstack([np.array(anchor['affine']).reshape(2,3),[0,0,1]]) @ np.linalg.inv(np.vstack([reference,[0,0,1]]))
        # Rebase atlas correspondences, not the old screenshot pose. Thus a late
        # anchor cannot pull pins back to the position before the current drag.
        corrected=cv2.transform(atlas.reshape(-1,1,2),correction[:2]).reshape(-1,2).astype(np.float32)
        self._flow=(prev,source,corrected,last)
        self._last_anchor=now
        self.reanchor_count += 1

    def close(self):
        self.release_floor_index()
        self.release_caches()
        self._anchor_matcher=None
        self.reset()
        if self._anchor_worker:
            self._anchor_worker.shutdown(wait=False,cancel_futures=True)
            self._anchor_worker=None
        if getattr(self, "_index_pool", None):
            self._index_pool.shutdown(wait=False,cancel_futures=True)
            self._index_pool=None

    def match_floor(self, frame_bgr):
        # Compatibility for old callers. A blank frame cannot identify a layer.
        result = self.match(frame_bgr)
        return result if result and result.get("floor_id") is not None else None
