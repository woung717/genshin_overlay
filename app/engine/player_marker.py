"""큰 지도 화면에서 플레이어 위치 마커를 찾는다.

원신 큰 지도의 플레이어 마커는 두 가지 화면 스타일이 있다.

- 어두운 원판 + 금빛 테두리 + 청록 화살표(구형/일부 UI)
- 밝은 청록 화살표와 옅은 발광(현재 인게임 기본)

아이스 지형이나 웨이포인트 아이콘도 청록색을 띠므로 색 하나만 보지 않고,
화살표 중심의 청록 비율 + 주변 어두운 고리(원판형) 또는 화살표 크기·형태
(발광형)를 함께 점수화한다.

지도가 플레이어를 중심으로 열리지 않은 경우(웨이포인트 패널 등)에도 이 마커의
화면 좌표를 알면 atlas 기준 위치를 정확히 계산할 수 있다.
"""
from __future__ import annotations

import math

import cv2
import numpy as np

# 3456×2234 실측 플레이어 마커 반지름 ≈ 51 px. HUD는 화면 폭에 비례한다.
_MARKER_RADIUS_RATIO = 0.0148
_MIN_RADIUS_RATIO = 0.0115
_MAX_RADIUS_RATIO = 0.0195


def _disk(r: float) -> np.ndarray:
    d = 2 * int(math.ceil(r)) + 1
    c = d // 2
    y, x = np.mgrid[0:d, 0:d]
    k = (((x - c) ** 2 + (y - c) ** 2) <= r * r).astype(np.float32)
    return k / max(1.0, float(k.sum()))


def _ring(r0: float, r1: float) -> np.ndarray:
    d = 2 * int(math.ceil(r1)) + 1
    c = d // 2
    y, x = np.mgrid[0:d, 0:d]
    dd = (x - c) ** 2 + (y - c) ** 2
    k = ((dd >= r0 * r0) & (dd <= r1 * r1)).astype(np.float32)
    return k / max(1.0, float(k.sum()))


def _panel_start(panel_rect: dict | None, width: int, height: int) -> float | None:
    """오른쪽 상세 패널로 볼 수 있는 사각형만 마스크 시작점으로 인정한다.

    detector의 masked_regions에는 닫기·톱니 아이콘 같은 작은 UI 앵커도 함께
    들어온다. 이를 패널로 오인해 그 x 이후를 전부 지우면 화면 중앙의 플레이어
    화살표까지 사라진다. 따라서 폭 15%·높이 50% 이상이면서 화면 오른쪽
    절반에서 시작하는 경우에만 실제 패널로 취급한다.
    """
    if not panel_rect:
        return None
    try:
        x = float(panel_rect["x"])
        rw = float(panel_rect["width"])
        rh = float(panel_rect["height"])
    except (KeyError, TypeError, ValueError):
        return None
    if not all(math.isfinite(v) for v in (x, rw, rh)):
        return None
    if rw < width * .15 or rh < height * .5 or x < width * .45:
        return None
    return x


def _find_glow_arrow(
    small: np.ndarray,
    *,
    panel_x: float | None,
    scale: float,
    expected_radius: float,
) -> dict | None:
    """어두운 원판 없이 밝은 청록 화살표만 있는 현재 인게임 마커를 찾는다.

    웨이포인트·지형 아이콘과 구분하기 위해 채도가 높은 청록 성분만 남기고,
    화면 폭 대비 플레이어 마커 크기(약 1.5%)와 화살표 형태(면적/외곽)를
    함께 확인한다. 실제 마커는 화면 폭 960에서 17×17 px, 면적 160 px² 정도다.
    """
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    hue, sat, val = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    core = ((hue >= 84) & (hue <= 101) & (sat >= 125) & (val >= 175)).astype(np.uint8)
    if panel_x is not None:
        px = int(round(float(panel_x) * scale))
        if 0 < px < core.shape[1]:
            core[:, px:] = 0
    core = cv2.morphologyEx(core, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    n, labels, stats, centroids = cv2.connectedComponentsWithStats(core, 8)
    expected_area = max(1.0, expected_radius * expected_radius)
    best: tuple[float, int] | None = None
    for i in range(1, n):
        x, y, w, h, area = (int(v) for v in stats[i])
        if not (0.38 * expected_area <= area <= 1.70 * expected_area):
            continue
        aspect = w / max(1.0, float(h))
        if not (0.55 <= aspect <= 1.85):
            continue
        extent = area / max(1.0, float(w * h))
        if not (0.32 <= extent <= 0.88):
            continue
        component = (labels == i).astype(np.uint8)
        contours, _ = cv2.findContours(component, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            continue
        contour = max(contours, key=cv2.contourArea)
        hull_area = cv2.contourArea(cv2.convexHull(contour))
        solidity = min(1.0, area / max(1.0, hull_area))
        if solidity < 0.58:
            continue
        # 기준 크기(면적 0.8·r²)에 가까울수록, 정사각형에 가까울수록 높은 점수.
        size_score = 1.0 - min(1.0, abs(area / expected_area - 0.80) / 0.80)
        shape_score = 1.0 - min(1.0, abs(aspect - 1.0) / 0.95)
        score = 0.62 * size_score + 0.23 * shape_score + 0.15 * min(1.0, extent / 0.62)
        if best is None or score > best[0]:
            best = (score, i)
    if best is None:
        return None
    score, i = best
    if score < 0.55:
        return None
    x, y, w, h, area = (int(v) for v in stats[i])
    cx, cy = centroids[i]
    return {
        "x": round(float(cx) / scale, 2),
        "y": round(float(cy) / scale, 2),
        "radius": round(max(w, h) * 0.5 / scale, 2),
        "score": round(min(1.0, score), 4),
        "cyan": 1.0,
        "dark": 0.0,
        "inner_dark": 0.0,
        "gold": 0.0,
        "style": "glow",
    }


def find_player_marker(
    frame_bgr: np.ndarray,
    *,
    panel_rect: dict | None = None,
    work_width: int = 960,
) -> dict | None:
    """플레이어 마커의 캡처 px 중심을 반환한다. 찾지 못하면 None."""
    if frame_bgr is None or frame_bgr.size == 0:
        return None
    h, w = frame_bgr.shape[:2]
    if w < 320 or h < 240:
        return None

    # 4K 캡처에서도 1초 안에 끝나도록 폭 960 기준으로 줄여서 찾고,
    # 원본 좌표로 되돌린다. 마커 중심 오차는 1~2 px 수준이다.
    scale = min(1.0, float(work_width) / float(w))
    small = frame_bgr if scale >= 1.0 else cv2.resize(
        frame_bgr, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA
    )
    sw = small.shape[1]

    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    hue, sat, val = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    cyan = ((hue >= 80) & (hue <= 108) & (sat >= 60) & (val >= 110)).astype(np.float32)
    dark = (val < 85).astype(np.float32)
    gold = ((hue >= 10) & (hue <= 38) & (sat >= 50) & (val >= 60)).astype(np.float32)

    # 오른쪽 상세 패널은 지도가 아니다. 패널 안의 파란 아이콘을 마커로
    # 오인하지 않도록 후보 점수를 0으로 만든다. 작은 UI 앵커는 무시한다.
    panel_x = _panel_start(panel_rect, w, h)
    if panel_x is not None:
        px = int(round(panel_x * scale))
        if 0 < px < sw:
            cyan[:, px:] = 0
            dark[:, px:] = 0
            gold[:, px:] = 0

    expected = sw * _MARKER_RADIUS_RATIO
    # 현재 기본 스타일(발광 화살표)은 원판/금빛 고리가 없어 기존 점수로는
    # 잡히지 않는다. 먼저 형태·크기가 확실한 발광 화살표를 찾고, 없을 때만
    # 구형 원판형 마커 점수를 계산한다. 발광 화살표가 있으면 원판형 오검출
    # (지형의 어두운 가장자리 등)보다 우선한다.
    glow = _find_glow_arrow(
        small,
        panel_x=panel_x,
        scale=scale,
        expected_radius=expected,
    )
    if glow is not None and float(glow.get("score", 0.0)) >= 0.62:
        return glow
    best: tuple[float, float, tuple[int, int], float, float, float, float] | None = None
    # 반지름 후보는 HUD 배율 오차를 흡수할 만큼만 넓게 둔다.
    for radius in np.arange(
        sw * _MIN_RADIUS_RATIO,
        sw * _MAX_RADIUS_RATIO + sw * 0.0001,
        max(0.25, sw * 0.00045),
    ):
        cc = cv2.filter2D(cyan, -1, _disk(radius * 0.45), borderType=cv2.BORDER_CONSTANT)
        dd = cv2.filter2D(dark, -1, _ring(radius * 0.55, radius * 0.95), borderType=cv2.BORDER_CONSTANT)
        di = cv2.filter2D(dark, -1, _ring(radius * 0.30, radius * 0.52), borderType=cv2.BORDER_CONSTANT)
        gg = cv2.filter2D(gold, -1, _ring(radius * 0.95, radius * 1.18), borderType=cv2.BORDER_CONSTANT)
        score = dd * (0.25 + 0.75 * cc) * (1.0 + 0.4 * gg)
        score[cc < 0.05] = 0.0
        # 웨이포인트 아이콘은 청록색이어도 금빛 플레이어 테두리가 없다. 테두리
        # 색이 화면 캡처에서 약해질 수 있어 아주 낮은 문턱만 둔다.
        score[gg < 0.005] = 0.0
        score[(gg < 0.02) & (di < 0.12)] = 0.0
        # 실제 마커 크기(폭의 1.48%)에서 멀수록 약하게 감점한다. 작은
        # 웨이포인트 아이콘이 같은 색·어두운 배경을 가질 때의 오인을 줄인다.
        penalty = max(0.0, 1.0 - abs(float(radius) - expected) / max(1.0, expected * 0.40))
        score *= 0.75 + 0.25 * penalty
        _, peak, _, loc = cv2.minMaxLoc(score)
        if best is None or peak > best[0]:
            best = (
                float(peak), float(radius), loc,
                float(cc[loc[1], loc[0]]), float(dd[loc[1], loc[0]]),
                float(di[loc[1], loc[0]]), float(gg[loc[1], loc[0]]),
            )

    def glow_fallback() -> dict | None:
        # 확신도가 낮아 원판형 점수를 먼저 확인했지만 그것도 실패한 경우,
        # 마지막으로 발견된 발광 화살표 후보를 그대로 쓴다.
        return glow

    if best is None:
        return glow_fallback()
    peak, radius, (x, y), cyan_score, dark_score, inner_dark, gold_score = best
    if peak < 0.55 or cyan_score < 0.18 or dark_score < 0.52:
        return glow_fallback()
    return {
        "x": round(x / scale, 2),
        "y": round(y / scale, 2),
        "radius": round(radius / scale, 2),
        "score": round(min(1.0, peak), 4),
        "cyan": round(cyan_score, 3),
        "dark": round(dark_score, 3),
        "inner_dark": round(inner_dark, 3),
        "gold": round(gold_score, 3),
        "style": "disk",
    }
