"""Map UI evidence, separately from map localization. All images are BGR.

UI anchors must occur in their expected screen regions. A close glyph alone is
not sufficient: it also appears in menus. Overlay exclusions apply to candidate
rectangles, not just a returned description of a mask.
"""
from __future__ import annotations

import math
import os
from collections import OrderedDict

import cv2
import numpy as np


def rgb_hist64(frame) -> np.ndarray:
    """64-bin L1-normalized coarse color histogram (4x4x4) of a BGR/BGRA/gray frame.

    Samples every 8th pixel on each axis so the cost is negligible on 4K frames.
    Colors are quantized by the top two bits of each channel.  The channel order
    (BGR vs RGB) is irrelevant for scene-cut comparisons as long as it is
    consistent between frames.  Empty/short/invalid inputs return a zero
    histogram instead of raising.
    """
    hist = np.zeros(64, dtype=np.float64)
    if frame is None:
        return hist
    arr = np.asarray(frame)
    if arr.ndim < 2 or arr.size == 0:
        return hist
    sample = arr[::8, ::8]
    if sample.size == 0:
        return hist
    if sample.ndim == 2:
        vals = sample
        if vals.dtype != np.uint8:
            vals = np.clip(np.nan_to_num(vals.astype(np.float64), nan=0.0, posinf=255.0, neginf=0.0), 0, 255).astype(np.uint8)
        q = vals.astype(np.uint32) >> 6
        idx = (q << 4) | (q << 2) | q
    elif sample.ndim == 3:
        if sample.shape[2] >= 3:
            vals = sample[..., :3]
            if vals.dtype != np.uint8:
                vals = np.clip(np.nan_to_num(vals.astype(np.float64), nan=0.0, posinf=255.0, neginf=0.0), 0, 255).astype(np.uint8)
            q = vals.astype(np.uint32) >> 6
            idx = (q[..., 2] << 4) | (q[..., 1] << 2) | q[..., 0]
        else:
            vals = sample[..., 0]
            if vals.dtype != np.uint8:
                vals = np.clip(np.nan_to_num(vals.astype(np.float64), nan=0.0, posinf=255.0, neginf=0.0), 0, 255).astype(np.uint8)
            q = vals.astype(np.uint32) >> 6
            idx = (q << 4) | (q << 2) | q
    else:
        return hist
    total = int(idx.size)
    if total <= 0:
        return hist
    counts = np.bincount(idx.ravel(), minlength=64)[:64].astype(np.float64)
    denom = float(counts.sum())
    if denom > 0.0:
        hist = counts / denom
    return hist


def bhattacharyya_distance(h1, h2) -> float:
    """Bhattacharyya distance sqrt(max(0, 1 - sum(sqrt(h1*h2)))) in [0, 1]."""
    if h1 is None or h2 is None:
        return 0.0
    a = np.asarray(h1, dtype=np.float64).ravel()
    b = np.asarray(h2, dtype=np.float64).ravel()
    if a.size == 0 or a.size != b.size:
        return 0.0
    a = np.nan_to_num(a, nan=0.0, posinf=0.0, neginf=0.0)
    b = np.nan_to_num(b, nan=0.0, posinf=0.0, neginf=0.0)
    bc = float(np.sum(np.sqrt(np.maximum(a * b, 0.0))))
    if not math.isfinite(bc):
        return 0.0
    return float(min(1.0, math.sqrt(max(0.0, 1.0 - bc))))


def make_mask(shape, exclusions=()):
    h, w = shape[:2]
    mask = np.full((h, w), 255, dtype=np.uint8)
    for r in exclusions:
        if isinstance(r, dict):
            x, y, rw, rh = (r[k] for k in ("x", "y", "width", "height"))
        else:
            x, y, rw, rh = r
        x0, y0 = max(0, int(x)), max(0, int(y))
        x1, y1 = min(w, int(np.ceil(x + rw))), min(h, int(np.ceil(y + rh)))
        if x1 > x0 and y1 > y0:
            mask[y0:y1, x0:x1] = 0
    return mask


def _exclusions_key(exclusions):
    """제외 목록의 내용 키. dict/tuple 입력을 make_mask와 같은 방식으로 펼쳐
    커버리지 캐시의 무효화 판정에 쓴다."""
    parts = []
    for r in exclusions:
        if isinstance(r, dict):
            parts.append(tuple(r[k] for k in ("x", "y", "width", "height")))
        else:
            parts.append(tuple(r))
    return tuple(parts)


class MapUiDetector:
    def __init__(self, template_dir):
        self.bases = {}
        self.loaded = {}
        # 지도 증거는 map_close(우상단 X, 상세 패널의 반전 X 포함)와 왼쪽
        # 확대/축소 버튼(map_zoom_top/map_zoom_bottom)만 쓴다. world_compass는
        # 게임플레이 HUD 전용 아이콘(우상단 포켓 나침반)으로, 지도 앵커와
        # 대칭인 "닫힘 확정" 증거다. menu_back(좌상단 뒤로가기 버튼)과
        # map_close 자체(캐릭터·인벤토리 화면의 우상단 X와 같은 글리프)는
        # 전체화면 메뉴 증거로, 지도/게임 판정에는 쓰지 않고 엔진이 그
        # 구간만 미니맵 마커를 숨기는 데 쓴다.
        for name in ("map_close", "map_zoom_top", "map_zoom_bottom", "world_compass", "menu_back"):
            img = cv2.imread(f"{template_dir}/{name}.png", cv2.IMREAD_GRAYSCALE)
            self.loaded[name] = "ok" if img is not None else "missing"
            if img is not None:
                self.bases[name] = img
        self.scales = (0.5, 0.67, 0.75, 1.0, 1.25, 1.5, 2.0)
        self.open_frames_required, self.close_frames_required = 4, 5
        self.open_score_required, self.close_score_required = 0.78, 0.68
        # 월드 나침반 전용 확정 문턱. 실측: 게임플레이 화면 0.92~0.99(전 해상도),
        # 지도 화면(우상단 밴드) 0.64~0.69라 0.85가 양쪽 모두 여유롭게 떨어진다.
        # 지도 열림 문턱보다 낮아지면 월드 지형 오탐이 지도를 닫아 버리므로
        # 실제 판정에서는 max(open_score_required, 이 값)을 쓴다.
        self.world_score_required = 0.85
        # 메뉴 확정 문턱. 실측: ESC 뒤로가기 0.98(전 해상도), 캐릭터·인벤토리
        # 우상단 X 0.90, 게임플레이 오탐은 뒤로가기 0.64·X 0.61 이하.
        self.menu_score_required = 0.80
        self.open_streak = self.close_streak = 0
        # 두 임계 사이(close<=score<open)의 판정은 열림도 닫힘도 아니다. 이 상태가
        # 잠깐이면 상태를 유지하지만, 지속되면 닫힘 지지로 인정한다. 실제 지도
        # 화면의 정지 점수는 열림 임계를 넘으므로 중간대가 길게 이어지면 닫힌
        # 것이다(월드 HUD 아이콘 오탐이 점수를 두 임계 사이에 걸치게 하는 경우가
        # 있다 — 이 지속 규칙이 없으면 닫힘이 영원히 확정되지 않는다).
        self.neutral_streak = 0
        self.neutral_frames_required = 6  # 실사용 지도 폴링(10fps) 기준 약 0.6초
        # 고신뢰 열림 빠른 경로: 지도 열림 애니메이션이 끝나면 점수가 0.795 이상으로
        # 안정된다(실캡처 3456px 기준 0.80~0.86, 패널 0.98). 이 점수가 2프레임
        # 연속이면 기존 4프레임을 기다리지 않고 연다. 월드 HUD 오탐은 0.6 미만이라
        # 두 프레임 연속 고신뢰가 나오지 않는다.
        self.strong_open_streak = 0
        self._strong_open_score = .795
        self.is_open = False
        self.templates = self.bases  # compatibility: immutable base grayscale templates
        self._scaled = {}
        self._hits = {}
        # 앵커별 마지막 확정 스케일(캐시 히트 경로에서도 잠금 재료로 쓴다).
        self._hit_scales = {}
        self._last_scores = {}
        # 스케일 잠금: 직전 프레임에서 확정된 큰지도 UI 앵커의 (축소 w, h, 스케일값).
        # reset()이 지우지 않는다 — 지도 닫힘·열림 사이에 유지되어야 절전이 성립하고,
        # 해상도가 바뀌면 사용 시점의 (w,h) 불일치 검사가 알아서 무효화한다.
        self._lock = None
        # 프리체크 힌트 임계: 월드 지형 오탐은 실측 최대 0.55(아틀라스 42개 crop,
        # 스케일 잠금 ±1 × 정방향·반전 밴드)인 반면 참 열림은 열림 애니메이션
        # 20% 진행에서도 0.71·완료 시 0.96이다. 0.6이면 오탐은 잡히면서 참을
        # 놓치지 않고, 놓친 참은 4폴링마다의 안전망 전체 detect가 회복한다.
        self._precheck_trigger = 0.6
        # 조기 확정 임계: 잠금 부분집합 스윕의 결과를 그대로 확정하는 최소 점수.
        # 잘못된 크기의 부분 일치는 0.85 안팎에 그치고 참 일치는 0.95 이상이므로
        # open_score_required보다 높게 둬야 확정 결과가 풀스윕과 같아진다.
        self._lock_confirm_score = .9
        # 제외 커버리지(boxFilter) 불리언 캐시: exclusions 내용 키가 바뀌면 전체 클리어,
        # LRU 32엔트리.
        self._coverage_key = None
        self._coverage_cache = OrderedDict()
        # 장면 전환(텔레포트/로딩/컷신) 즉시 닫힘: 지도가 열려 있는 동안 마지막
        # 열림 프레임의 64빈 색 히스토그램을 기억했다가 다음 프레임과 비교한다.
        # 월드→지도 열림 자체는 지도가 닫혀 있으므로 비교하지 않는다.
        self.scene_cut_threshold = 0.40
        raw_cut = os.environ.get("GENSHIN_OVERLAY_SCENE_CUT_THRESHOLD")
        if raw_cut:
            try:
                value = float(raw_cut)
                if math.isfinite(value):
                    self.scene_cut_threshold = min(1.0, max(0.0, value))
            except (TypeError, ValueError):
                pass
        self._scene_hist = None
        self.last_quick_close_scene_cut = False

    @property
    def has_lock(self):
        """스케일 잠금 보유 여부(절전 프리체크를 돌릴 수 있는 상태인지의 계약)."""
        return self._lock is not None

    def reset(self):
        # 잠금(self._lock)은 스트릭 상태와 별개로 유지한다.
        self.open_streak = self.close_streak = self.neutral_streak = 0
        self.strong_open_streak = 0
        self.is_open = False
        self._hits.clear()
        self._hit_scales.clear()
        self._last_scores.clear()
        self._scene_hist = None
        self.last_quick_close_scene_cut = False

    @staticmethod
    def _scene_cut_detection() -> dict:
        return {"map_open": False, "method": "scene_cut", "score": 0.0,
                "open_frames": 0, "close_frames": 0, "menu_open": False,
                "masked_regions": [], "evidence": {}, "scene_cut": True}

    def _scene_cut_distance(self, frame_bgr, current_hist=None):
        """열린 지도 마지막 프레임 히스토그램과의 거리. 비교 불가면 None."""
        if not self.is_open or self._scene_hist is None or frame_bgr is None:
            return None
        try:
            if getattr(frame_bgr, "size", 0) == 0:
                return None
            hist = rgb_hist64(frame_bgr) if current_hist is None else current_hist
            return bhattacharyya_distance(self._scene_hist, hist)
        except Exception:
            return None

    def configure(self, tracker):
        self.open_frames_required = max(1, int(tracker.get("open_frames", self.open_frames_required)))
        self.close_frames_required = max(1, int(tracker.get("close_frames", self.close_frames_required)))
        self.open_score_required = float(tracker.get("open_score", self.open_score_required))
        self.close_score_required = min(self.open_score_required, float(tracker.get("close_score", self.close_score_required)))

    def expand_templates(self):
        self._scaled.clear()  # expansion is idempotent; actual sizes follow input resolution

    @staticmethod
    def _prep_gray(frame_bgr):
        """BGR 프레임을 흑백 변환·1600px 축소해 (gray, down)으로 돌려준다.
        detect와 precheck가 같은 전처리를 쓰도록 뽑아낸 공용 헬퍼."""
        gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
        native_h, native_w = gray.shape
        down = min(1., 1600 / native_w)
        if down < 1:
            gray = cv2.resize(gray, (round(native_w * down), round(native_h * down)), interpolation=cv2.INTER_AREA)
        return gray, down

    @staticmethod
    def _usable_mask(shape, exclusions, w, h):
        """(축소 크기 usable 마스크, 제외 없음 여부). 제외 목록이 비어 있으면
        네이티브 마스크를 만들어 축소할 이유가 없으므로 전부 255로 바로 만든다
        — 결과가 기존 경로와 동일하다."""
        if not exclusions:
            return np.full((h, w), 255, dtype=np.uint8), True
        usable = cv2.resize(make_mask(shape, exclusions), (w, h), interpolation=cv2.INTER_NEAREST)
        return usable, bool(usable.all())

    def _locked_subset(self, scales, w, h):
        """잠금 스케일 ±1 부분집합(잠금, 잠금-1, 잠금+1 순서). 잠금이 현재 (w,h)에
        유효하지 않으면 None — 그 경우 호출처는 풀스윕으로 회복한다."""
        if self._lock is None or self._lock[0] != w or self._lock[1] != h or self._lock[2] not in scales:
            return None
        i = scales.index(self._lock[2])
        return [scales[j] for j in (i, i - 1, i + 1) if 0 <= j < len(scales)]

    def _apply_exclusions(self, result, usable, x0, y0, x1, y1, tw, th, unmasked, content):
        """제외 마스크와 겹치는 매치 결과를 -1로 무효화하는 공용 헬퍼.

        제외가 실제로 없으면(unmasked) 커버리지(boxFilter) 계산 자체를 건너뛴다.
        있으면 (x0,y0,roi 폭·높이,tw,th) 키로 커버리지 불리언을 캐시하고, exclusions
        내용 키(content)가 바뀌면 캐시 전체를 클리어한다(LRU 32엔트리)."""
        if unmasked:
            return
        if self._coverage_key != content:
            self._coverage_cache.clear()
            self._coverage_key = content
        key = (x0, y0, x1 - x0, y1 - y0, tw, th)
        flags = self._coverage_cache.get(key)
        if flags is None:
            region_mask = usable[y0:y1, x0:x1]
            coverage = cv2.boxFilter(region_mask.astype(np.float32) / 255, -1, (tw, th), anchor=(0, 0), normalize=True)
            flags = coverage[:result.shape[0], :result.shape[1]] < .999
            self._coverage_cache[key] = flags
            if len(self._coverage_cache) > 32:
                self._coverage_cache.popitem(last=False)
        else:
            self._coverage_cache.move_to_end(key)
        result[flags] = -1

    def _match_inverted_close(self, gray, usable, down, unmasked=False, content=None):
        """Match the detail panel's light close glyph on its dark title bar.

        A waypoint/domain panel replaces the map close button with the same
        glyph inverted. It sits at the top-right of the panel, which is still
        inside the map-close search band. The band is small, so every scale is
        kept; the best scale is returned for the caller's scale lock.
        """
        base = self.bases.get("map_close")
        if base is None:
            return 0.0, None, None
        h, w = gray.shape
        x0, y0, x1, y1 = int(w * .78), 0, w, int(h * .22)
        roi = 255 - gray[y0:y1, x0:x1]
        best, best_rect, best_scale = 0.0, None, None
        scales = sorted(set(round(s * h / 1080, 3) for s in self.scales) | {1.0})
        for s in scales:
            tw, th = max(8, round(base.shape[1] * s)), max(8, round(base.shape[0] * s))
            if tw > roi.shape[1] or th > roi.shape[0]:
                continue
            key = ("map_close", tw, th)
            if key not in self._scaled:
                self._scaled[key] = cv2.resize(base, (tw, th), interpolation=cv2.INTER_AREA)
            result = cv2.matchTemplate(roi, self._scaled[key], cv2.TM_CCOEFF_NORMED)
            self._apply_exclusions(result, usable, x0, y0, x1, y1, tw, th, unmasked, content)
            _, score, _, loc = cv2.minMaxLoc(result)
            if np.isfinite(score) and score > best:
                best = float(score)
                best_rect = {"x": round((x0 + loc[0]) / down), "y": round((y0 + loc[1]) / down),
                             "width": round(tw / down), "height": round(th / down)}
                best_scale = s
        return best, best_rect, best_scale

    @staticmethod
    def _panel_body_rect(gray):
        """Return the right-edge detail panel body, if it covers the map side.

        The panel is a tall, bright block touching the right edge. A bright
        snowfield can look similar, so the caller requires the inverted close
        glyph before treating it as map-open evidence.
        """
        h, w = gray.shape
        y0, y1 = int(h * .14), int(h * .90)
        xlo = int(w * .50)
        band = gray[y0:y1, xlo:w]
        mean = band.mean(axis=0)
        bright = (band > 170).mean(axis=0)
        flags = (mean >= 185) & (bright >= .8)
        start, misses = w, 0
        for i in range(len(flags) - 1, -1, -1):
            if flags[i]:
                start, misses = xlo + i, 0
            elif start < w:
                misses += 1
                if misses > max(2, int(w * .005)):
                    break
        width = w - start
        if width < w * .08 or width > w * .50:
            return None
        body = gray[y0:y1, start:w]
        if (body > 170).mean() < .78:
            return None
        return {"start": start, "width": width}

    def detect(self, frame_bgr, exclusions=()):
        self.last_quick_close_scene_cut = False
        current_hist = None
        scene_cut_distance = None
        if self.is_open and frame_bgr is not None and getattr(frame_bgr, "size", 0):
            try:
                current_hist = rgb_hist64(frame_bgr)
                if self._scene_hist is not None:
                    scene_cut_distance = bhattacharyya_distance(self._scene_hist, current_hist)
            except Exception:
                current_hist = None
                scene_cut_distance = None
        gray, down = self._prep_gray(frame_bgr)
        native_h, native_w = frame_bgr.shape[:2]
        h, w = gray.shape
        # 제외가 실제로 없으면(기본 경로) 커버리지(boxFilter) 계산을 통째로 건너뛴다.
        usable, unmasked = self._usable_mask(frame_bgr.shape, exclusions, w, h)
        content = None if unmasked else _exclusions_key(exclusions)
        # 지도 증거는 map_close(우상단 X)와 왼쪽 확대/축소 버튼만 찾는다.
        # 줌 버튼은 화면 왼쪽 세로 스트립에서만 찾는다(슬라이더 손잡이는 줌
        # 레벨에 따라 움직이므로 고정 위치의 위/아래 아이콘을 쓴다).
        # world_compass(게임플레이 HUD 우상단 나침반)는 위쪽 오른쪽 밴드에서만
        # 찾는다.
        rois = {"map_close": (int(w * .78), 0, w, int(h * .22)),
                "map_zoom_top": (0, int(h * .34), int(w * .07), int(h * .66)),
                "map_zoom_bottom": (0, int(h * .34), int(w * .07), int(h * .66)),
                "world_compass": (int(w * .65), 0, w, int(h * .14)),
                "menu_back": (0, 0, int(w * .12), int(h * .12))}
        evidence = {}
        lock_score, lock_scale = 0.0, None
        # world_compass를 가장 먼저 평가한다. 확정 문턱 이상이면 아래 거부권
        # 규칙상 지도 점수와 무관하게 이 프레임은 닫힘 지지가 되므로, 나머지
        # 앵커 스윕(close/star)은 판정에 영향을 주지 않아 생략한다(증거도
        # 남기지 않는다). 게임 화면이 대부분인 플레이 시간에 탐지 비용이 준다.
        _prio = {"world_compass": -2., "map_close": -1.5}
        names = sorted(self.bases, key=lambda n: _prio.get(n, -self._last_scores.get(n, 0.)))
        for name in names:
            base = self.bases[name]
            world_so_far = evidence.get("world_compass", {}).get("score", 0.)
            if world_so_far >= max(self.open_score_required, self.world_score_required):
                break
            x0, y0, x1, y1 = rois[name]
            roi = gray[y0:y1, x0:x1]
            best, rect, best_scale = 0.0, None, None
            cached = self._hits.get(name)
            if cached is not None and cached[:2] == (w, h):
                _, _, cx, cy, tw, th = cached
                bx0, by0 = max(0, cx - 4), max(0, cy - 4)
                bx1, by1 = min(w, cx + tw + 4), min(h, cy + th + 4)
                if usable[by0:by1, bx0:bx1].min() > 0:
                    response = cv2.matchTemplate(gray[by0:by1, bx0:bx1], self._scaled[(name, tw, th)], cv2.TM_CCOEFF_NORMED)
                    _, value, _, loc = cv2.minMaxLoc(response)
                    if value >= self.open_score_required:
                        evidence[name] = {"score": float(value), "rect": {"x": round((bx0 + loc[0]) / down), "y": round((by0 + loc[1]) / down), "width": round(tw / down), "height": round(th / down)}}
                        # 캐시 히트도 같은 앵커 증거다. 잠금 북키핑을 건너뛰면
                        # 안정된 지도 화면에서 잠금이 영원히 갱신되지 않는다.
                        s_hit = self._hit_scales.get(name)
                        if name not in ("world_compass", "menu_back") and s_hit is not None and value > lock_score:
                            lock_score, lock_scale = float(value), s_hit
                        continue
            world_prev_hit = self._hits.get(name) if name == "world_compass" else None
            # Template assets use a 1080p reference. Include 1x as well so
            # user-selected game UI scale and nominal-resolution mac captures work.
            scales = sorted(set(round(s * h / 1080, 3) for s in self.scales) | {1.0})
            if name == "world_compass":
                # 월드 나침반은 거친 스케일을 먼저 스윕하고, 확정 문턱 미만일
                # 때만 기하 중간 스케일을 덧붙인다. 기본 간격(×1.25)에서는
                # 1280급 캡처의 참 아이콘이 간격 사이에 끼어 0.83까지 떨어지지만
                # 중간 스케일까지 스윕하면 전 해상도에서 0.92 이상이다. 거친
                # 스케일만으로 문턱을 넘으면 중간 스케일은 판정에 영향이 없어
                # 생략한다(지도 화면 오탐은 0.69 이하라 항상 중간까지 스윕).
                mids = [round((a * b) ** .5, 3) for a, b in zip(scales, scales[1:])]
                near = None
                groups = [scales, mids]
            else:
                # 스케일 잠금: 직전 확정 스케일 ±1을 먼저 스윕한다. 부분집합 최고점이
                # 조기 확정 임계(잘못된 크기의 부분 일치는 0.85 안팎, 참 일치는 0.95
                # 이상)를 넘기면 나머지 스케일은 생략(조기 확정)하고, 못 미치면 나머지도
                # 전부 스윕해 기존과 같은 전체 최고치로 회복한다. 0.68~0.78 구간에서
                # 조기 확정하면 안 되는 것은 물론이다(스트릭 상태가 기존과 달라진다).
                near = self._locked_subset(scales, w, h)
                if near:
                    groups = [near, [s for s in scales if s not in near]]
                else:
                    groups = [scales]
            for gi, group in enumerate(groups):
                for s in group:
                    tw, th = max(8, round(base.shape[1] * s)), max(8, round(base.shape[0] * s))
                    if tw > roi.shape[1] or th > roi.shape[0]:
                        continue
                    key = (name, tw, th)
                    if key not in self._scaled:
                        self._scaled[key] = cv2.resize(base, (tw, th), interpolation=cv2.INTER_AREA)
                    result = cv2.matchTemplate(roi, self._scaled[key], cv2.TM_CCOEFF_NORMED)
                    # A match whose rectangle intersects the excluded overlay is invalid.
                    self._apply_exclusions(result, usable, x0, y0, x1, y1, tw, th, unmasked, content)
                    _, score, _, loc = cv2.minMaxLoc(result)
                    if np.isfinite(score) and score > best:
                        best = float(score)
                        best_scale = s
                        rect = {"x": round((x0 + loc[0]) / down), "y": round((y0 + loc[1]) / down), "width": round(tw / down), "height": round(th / down)}
                        self._hits[name] = (w, h, x0 + loc[0], y0 + loc[1], tw, th)
                        self._hit_scales[name] = s
                if near and gi == 0 and best >= max(self.open_score_required, self._lock_confirm_score):
                    break  # 잠금 부분집합에서 강한 일치 확정: 나머지 스케일 생략
                if name == "world_compass" and gi == 0 and best >= max(self.open_score_required, self.world_score_required):
                    break  # 거친 스케일에서 확정: 중간 스케일은 판정에 영향 없음
            evidence[name] = {"score": best, "rect": rect}
            if name == "world_compass" and best < max(self.open_score_required, self.world_score_required):
                # 지도 화면 프레임의 약한 최고점을 월드 히트로 캐시하면 마지막
                # 실게임 위치가 지워져 quick_close의 월드 검사가 무력해진다.
                # 확정 문턱 미만이면 직전 히트를 그대로 보존한다.
                if world_prev_hit is None:
                    self._hits.pop(name, None)
                    self._hit_scales.pop(name, None)
                else:
                    self._hits[name] = world_prev_hit
            # 잠금 후보: rect와 함께 열림 점수 이상으로 확정된 앵커 중 최고점.
            # 월드 나침반은 지도 앵커가 아니므로 잠금 재료에서 제외한다(기준
            # 크기가 달라 섞으면 precheck의 스케일 잠금이 오염된다).
            if name not in ("world_compass", "menu_back") and best >= self.open_score_required and best > lock_score:
                lock_score, lock_scale = best, best_scale
        self._last_scores.update({name: ev["score"] for name, ev in evidence.items()})
        close = evidence.get("map_close", {}).get("score", 0.0)
        zoom = max(evidence.get(n, {}).get("score", 0.0) for n in ("map_zoom_top", "map_zoom_bottom"))
        world = evidence.get("world_compass", {}).get("score", 0.0)
        # 상세 패널이 열려 있으면 일반 닫기 X가 패널 머리글의 반전 X로 바뀐다.
        # 반전 X 자체를 닫기 증거로 인정한다(패널 본체 밝기 검사는 드롭표처럼
        # 색상 타일이 빽빽한 패널에서는 실패한다). 월드 확정 프레임에서는
        # 어차피 거부권이 적용되므로 패널 검사도 생략한다.
        panel_score, panel_rect = 0.0, None
        if close < self.open_score_required and world < max(self.open_score_required, self.world_score_required):
            inv_close, inv_rect, inv_scale = self._match_inverted_close(gray, usable, down, unmasked, content)
            panel_score = inv_close
            evidence["panel_close"] = {"score": inv_close, "rect": inv_rect}
            body = self._panel_body_rect(gray)
            if body is not None:
                px = round(body["start"] / down)
                panel_rect = {"x": px, "y": 0, "width": max(0, native_w - px), "height": native_h}
                evidence["panel_body"] = {"score": 1.0, "rect": panel_rect}
            if panel_score >= self.open_score_required and panel_score > lock_score:
                lock_score, lock_scale = panel_score, inv_scale
        # 지도 증거는 닫기 X(패널 반전 X 포함)와 왼쪽 확대/축소 버튼만으로
        # 판단한다 — 둘 중 약한 쪽이 이 프레임의 지도 점수다.
        score = min(max(close, panel_score), zoom)
        # 게임플레이 HUD 나침반 확정 시 지도 점수와 무관하게 이 프레임은 닫힘
        # 지지로 취급한다. 지도 앵커만으로는 "점수가 애매한 게임 화면"과
        # "지도 화면"이 번갈아 걸려 상태가 왔다갔다 했고, 월드 나침반은
        # 게임 화면에만 존재하므로 거부권이 정확하다. 원본 점수는 evidence에
        # 남기고 반환 score는 스트릭 판정에 쓴 유효 점수를 돌려준다.
        if world >= max(self.open_score_required, self.world_score_required):
            score = min(score, max(0., self.close_score_required - .01))
        # 장면 전환: 지도 UI 앵커가 여전히 강하게 확인되는 프레임(예: 지도 내부
        # 콘텐츠만 급변)은 열림을 유지하고 히스토그램만 갱신한다. 앵커가 더 이상
        # 열림을 지지하지 않는데 색 분포가 급변했다면 텔레포트/로딩/컷신으로 보고
        # 히스테리시스 없이 즉시 닫는다(잠금은 reset이 보존).
        if (scene_cut_distance is not None
                and scene_cut_distance >= self.scene_cut_threshold
                and score < self.open_score_required):
            self.reset()
            return self._scene_cut_detection()
        self._update_streaks(score)
        if panel_rect is not None and panel_score >= self.close_score_required:
            # 패널 본체 자체가 필요한 마스크다(패널 안 앵커 오탐은 그 안쪽이다).
            rects = [panel_rect]
        else:
            # 월드 나침반 rect와 메뉴 뒤로가기 rect는 지도 UI 마스크가 아니므로 제외한다.
            rects = [v["rect"] for n, v in evidence.items() if n not in ("world_compass", "menu_back") and v["rect"] and v["score"] >= self.close_score_required]
        method = "template_panel" if panel_score >= self.open_score_required else ("template_close" if close >= self.open_score_required else "template_anchors")
        # 잠금 갱신: 이번 프레임에서 확정된 최고 앵커의 스케일. 잠금은
        # reset()이 지우지 않는다.
        self._update_lock(lock_scale, w, h)
        menu_score = evidence.get("menu_back", {}).get("score", 0.0) if "menu_back" in self.bases else 0.0
        # 우상단 X(map_close)는 지도뿐 아니라 캐릭터·인벤토리 같은 전체화면
        # 메뉴의 닫기 버튼과 같은 글리프다(실측 0.90). 줌 버튼이 없어 지도
        # 판정이 서지 않는 프레임에서 이 증거만 강하면 메뉴 화면으로 본다.
        # 실제 지도 프레임에서는 엔진이 map_open 분기를 먼저 타므로 영향이 없고,
        # 게임플레이에서는 월드 거부권으로 스윕이 멈춰 이 증거가 남지 않는다.
        close_menu_score = evidence.get("map_close", {}).get("score", 0.0)
        if self.is_open:
            self._scene_hist = current_hist if current_hist is not None else rgb_hist64(frame_bgr)
        else:
            self._scene_hist = None
        return {"map_open": self.is_open, "method": method,
                "score": float(score), "open_frames": self.open_streak, "close_frames": self.close_streak,
                "menu_open": bool(menu_score >= self.menu_score_required
                                  or close_menu_score >= self.menu_score_required),
                "masked_regions": rects, "evidence": evidence}

    def precheck(self, frame_bgr, exclusions=()):
        """절전 게이트용 저가 사전 검사. True면 지도 UI가 있을 수 있으므로 전체
        detect를 돌리고, False면 이 프레임의 검사를 건너뛴다.

        판단 재료가 부족하면(map_close 기본 템플릿 없음·잠금 없음·해상도 변경)
        무조건 True로 실패해 열린다(fail-open). 절전 검사가 참을 놓쳐도 4폴링마다의
        안전망 전체 detect가 곧바로 상태를 바로잡기 때문이다.

        이 검사는 판정 상태(is_open/스트릭/_hits/_last_scores/evidence)를 절대
        갱신하지 않는다. _scaled·커버리지 캐시를 채우는 것은 무방하다.
        """
        base = self.bases.get("map_close")
        if base is None:
            return True
        gray, _ = self._prep_gray(frame_bgr)
        h, w = gray.shape
        scales = sorted(set(round(s * h / 1080, 3) for s in self.scales) | {1.0})
        near = self._locked_subset(scales, w, h)
        if near is None:
            return True
        usable, unmasked = self._usable_mask(frame_bgr.shape, exclusions, w, h)
        content = None if unmasked else _exclusions_key(exclusions)
        x0, y0, x1, y1 = int(w * .78), 0, w, int(h * .22)
        roi = gray[y0:y1, x0:x1]
        best = 0.0
        for s in near:
            tw, th = max(8, round(base.shape[1] * s)), max(8, round(base.shape[0] * s))
            if tw > roi.shape[1] or th > roi.shape[0]:
                continue
            key = ("map_close", tw, th)
            if key not in self._scaled:
                self._scaled[key] = cv2.resize(base, (tw, th), interpolation=cv2.INTER_AREA)
            result = cv2.matchTemplate(roi, self._scaled[key], cv2.TM_CCOEFF_NORMED)
            self._apply_exclusions(result, usable, x0, y0, x1, y1, tw, th, unmasked, content)
            _, score, _, _ = cv2.minMaxLoc(result)
            if np.isfinite(score) and score > best:
                best = float(score)
        return best >= self._precheck_trigger

    def quick_close(self, frame_bgr, exclusions=()) -> bool:
        """지도 열림 상태에서 '닫힘 증거'만 싸게 확인한다.

        전체 detect는 닫힘 프레임(월드)에서 수백 ms가 걸린다. 지도가 열려 있는
        동안 마지막 detect의 앵커 캐시(닫기·줌·월드 나침반)를 작은 창에서 다시 확인해,
        모두 사라졌고 상세 패널도 없으면 True를 돌려 호출부가 즉시 마커를
        숨기게 한다. 닫힘 상태 확정(히스테리시스)은 기존 detect가 계속 담당한다.

        판단 재료가 없으면(캐시 없음·해상도 변경) False(fail-open)를 돌려
        전체 detect 경로로 되돌린다.
        """
        self.last_quick_close_scene_cut = False
        if frame_bgr is None or frame_bgr.size == 0:
            return False
        current_hist = None
        if self.is_open:
            try:
                current_hist = rgb_hist64(frame_bgr)
                if self._scene_hist is not None:
                    distance = bhattacharyya_distance(self._scene_hist, current_hist)
                    if distance >= self.scene_cut_threshold:
                        # 확대/축소·지역 이동처럼 지도 내부 콘텐츠만 크게 바뀌어도
                        # 색상 히스토그램 거리가 커진다. 캐시된 지도 앵커가 아직
                        # 보이면 장면 전환이 아니라 같은 지도 화면이므로 닫지 않는다.
                        close_hit = self._hits.get("map_close")
                        anchors_cached = (close_hit is not None
                                          and close_hit[:2] == self._prep_shape(frame_bgr))
                        if not anchors_cached or self._quick_close_checks(frame_bgr, exclusions):
                            self.reset()
                            self.last_quick_close_scene_cut = True
                            return True
                        self._scene_hist = current_hist
                        return False
            except Exception:
                current_hist = None
        result = self._quick_close_checks(frame_bgr, exclusions)
        if self.is_open and current_hist is not None:
            self._scene_hist = current_hist
        return result

    def _quick_close_checks(self, frame_bgr, exclusions=()) -> bool:
        cached = [(name, hit) for name, hit in self._hits.items()
                  if hit[:2] == self._prep_shape(frame_bgr) and name in self.bases and name not in ("world_compass", "menu_back")]
        gray, down = self._prep_gray(frame_bgr)
        h, w = gray.shape
        usable, unmasked = self._usable_mask(frame_bgr.shape, exclusions, w, h)
        content = None if unmasked else _exclusions_key(exclusions)
        # 게임플레이 HUD 나침반이 캐시 위치에 확정 문턱 이상으로 보이면 지도
        # 앵커가 아직 잔상처럼 남아 있어도 닫힘으로 본다. 히트 보존 규칙 덕에
        # 지도 열림 detect들이 이 캐시를 지우지 않는다.
        world_hit = self._hits.get("world_compass")
        if world_hit and world_hit[:2] == (w, h):
            _, _, cx, cy, tw, th = world_hit
            template = self._scaled.get(("world_compass", tw, th))
            if template is not None:
                bx0, by0 = max(0, cx - 5), max(0, cy - 5)
                bx1, by1 = min(w, cx + tw + 5), min(h, cy + th + 5)
                if bx1 - bx0 >= tw and by1 - by0 >= th:
                    response = cv2.matchTemplate(gray[by0:by1, bx0:bx1], template, cv2.TM_CCOEFF_NORMED)
                    self._apply_exclusions(response, usable, bx0, by0, bx1, by1, tw, th, unmasked, content)
                    _, wscore, _, _ = cv2.minMaxLoc(response)
                    if np.isfinite(wscore) and wscore >= max(self.open_score_required, self.world_score_required):
                        return True
        # 월드 캐시가 없을 때의 앵커 소실 검사는 닫기 캐시가 있어야 한다.
        close_hit = self._hits.get("map_close")
        if not close_hit or close_hit[:2] != (w, h):
            return False
        found = 0.0
        for name, hit in cached:
            _, _, cx, cy, tw, th = hit
            key = (name, tw, th)
            template = self._scaled.get(key)
            if template is None:
                continue
            bx0, by0 = max(0, cx - 5), max(0, cy - 5)
            bx1, by1 = min(w, cx + tw + 5), min(h, cy + th + 5)
            if bx1 - bx0 < tw or by1 - by0 < th:
                continue
            response = cv2.matchTemplate(gray[by0:by1, bx0:bx1], template, cv2.TM_CCOEFF_NORMED)
            self._apply_exclusions(response, usable, bx0, by0, bx1, by1, tw, th, unmasked, content)
            _, score, _, _ = cv2.minMaxLoc(response)
            if np.isfinite(score) and score > found:
                found = float(score)
        if found >= self.close_score_required:
            return False
        # 상세 패널의 반전 닫기 X/본체가 있으면 지도는 여전히 열려 있다.
        inv_close, _, _ = self._match_inverted_close(gray, usable, down, unmasked, content)
        if inv_close >= self.close_score_required:
            return False
        if self._panel_body_rect(gray) is not None:
            return False
        return True

    @staticmethod
    def _prep_shape(frame_bgr) -> tuple[int, int]:
        h, w = frame_bgr.shape[:2]
        down = min(1., 1600 / w)
        return (round(w * down), round(h * down))

    def _update_streaks(self, score):
        if score >= self.open_score_required:
            self.open_streak += 1
            self.close_streak = 0
            self.neutral_streak = 0
            if score >= self._strong_open_score:
                self.strong_open_streak += 1
            else:
                self.strong_open_streak = 0
        elif score < self.close_score_required:
            self.close_streak += 1; self.open_streak = 0; self.neutral_streak = 0
            self.strong_open_streak = 0
        else:
            # 중간대: 열림 확정은 아니지만 이 상태가 지속되면 닫힘 지지로 인정한다.
            # 잠깐(애니메이션·패널 전환)은 기존처럼 상태를 유지한다.
            self.open_streak = 0
            self.strong_open_streak = 0
            self.neutral_streak += 1
            if self.neutral_streak >= self.neutral_frames_required:
                self.close_streak += 1
        if not self.is_open:
            # 고신뢰 2프레임 빠른 열림. 기존 open_frames_required(기본 4)는 그대로
            # 두어 애매한 점수(0.78~0.82)만으로는 열리지 않게 한다. 호출부가
            # open_frames_required를 3 이하로 명시하면 그 계약을 우선한다.
            fast = self.open_frames_required >= 4 and self.strong_open_streak >= 2
            if self.open_streak >= self.open_frames_required or fast:
                self.is_open = True
        elif self.close_streak >= self.close_frames_required:
            self.is_open = False

    def _update_lock(self, lock_scale, w, h):
        """확정된 지도 열림 프레임에서만 스케일 잠금을 갱신한다.

        닫힘(월드) 프레임의 단일 앵커 오탐이 잠금을 다른 스케일로 바꾸면,
        precheck가 잠금 주변 스케일만 검사하므로 진짜 지도 열림 앵커 스케일을
        놓쳐 열림 감지가 지연된다. 이번 프레임이 열림 지지를 한 경우
        (open_streak>0)에만 갱신해야 닫힘 히스테리시스 도중의 오탐도 걸러진다.
        """
        if not self.is_open or self.open_streak <= 0:
            return
        if lock_scale is not None:
            self._lock = (w, h, lock_scale)
