"""미니맵 HUD 위치와 지형 이동 추적.

원신 미니맵은 실시간 지형 렌더라서 큰 지도 아틀라스와 매 프레임 직접 매칭하지
않는다. 대신:
- 앱이 큰 지도에서 플레이어 위치(앵커)를 잡고
- 이 모듈이 연속 미니맵 프레임의 지형 이동량(캡처 px)을 누적한다.
그 이동량과 보정 배율로 미니맵 위 마커 위치를 계산한다. 배율·기준은 큰 지도를
닫을 때 minimap_calibrator가 큰 지도 프레임과 미니맵 첫 프레임을 비교해 맞춘다.

정지 UI(플레이어 화살표·페이몬·별·눈 아이콘·퀘스트 아이콘)는 마스크해서
지형 이동만 추적한다. 화면이 많이 바뀌거나 특징점이 부족하면 lost로 표시하며,
앱은 위치를 숨긴다. 큰 지도를 다시 열면 재앵커된다.
"""
from __future__ import annotations

import math
import time

import cv2
import numpy as np


# 게임 HUD는 16:9 기준 폭에 비례해 커진다. 세로가 더 긴 창(예: 3456×2234)에서도
# 반경·중심은 height가 아니라 width로 환산해야 실제 미니맵 원과 맞는다.
# 1920×1080 실측 (168,125,r100) → 3456×2234 예상 (302,225,r180).
CENTER_X_RATIO = 0.0875
CENTER_Y_RATIO = 0.06510
RADIUS_RATIO = 0.05208

# 연속 실패가 이만큼 쌓이면 추적을 포기한다(큰 지도 재개방 필요).
MAX_FAILURES = 3
# 미니맵 화면이 연속으로 사라진 프레임 수. 텔레포트 로딩·컷신처럼 위치가 바뀌었을
# 수 있는 공백은 앵커를 무효화해 옛 위치에 마커가 다시 나타나지 않게 한다.
MAX_BLANK_FRAMES = 5
# 큰 이동·텔레포트로 간주할 화면 반경 대비 이동량.
MAX_JUMP_RATIO = 0.55


def minimap_circle(width: int, height: int) -> dict:
    """게임 HUD 비율로 미니맵 원을 계산한다. 16:9 폭 기준이라 width에 비례한다."""
    if width <= 0 or height <= 0:
        raise ValueError("invalid frame size")
    return {
        "x": width * CENTER_X_RATIO,
        "y": width * CENTER_Y_RATIO,
        "radius": width * RADIUS_RATIO,
    }


def _crop_bounds(circle: dict, width: int, height: int) -> tuple[int, int, int]:
    r = max(8, int(round(circle["radius"])))
    cx, cy = int(round(circle["x"])), int(round(circle["y"]))
    x0, y0 = max(0, cx - r), max(0, cy - r)
    x1, y1 = min(width, cx + r), min(height, cy + r)
    return x0, y0, min(x1 - x0, y1 - y0)


def tracking_mask(radius: int) -> np.ndarray:
    """원 안쪽에서 정지 UI를 제외한 특징점 마스크(자동 보정에서도 재사용)."""
    size = radius * 2
    mask = np.zeros((size, size), np.uint8)
    cv2.circle(mask, (radius, radius), max(8, int(radius * 0.84)), 255, -1)
    # 중앙 플레이어 화살표(카메라와 함께 회전하는 정지 UI)
    cv2.circle(mask, (radius, radius), max(6, int(radius * 0.22)), 0, -1)
    # 미니맵 위에 고정으로 겹치는 HUD 아이콘들(좌상 페이몬, 좌측 별, 우상 눈, 좌하 퀘스트, 상단 N)
    for fx, fy, fr in (
        (-0.95, -0.75, 0.40),   # 페이몬 메뉴
        (-0.95, -0.15, 0.28),   # 원소 시야/별 아이콘
        (0.85, -0.75, 0.28),    # 미니맵 확대 아이콘
        (-0.95, 0.70, 0.28),    # 퀘스트 아이콘
        (0.00, -0.84, 0.12),    # N 컴퍼스
        (-0.55, -0.48, 0.15),   # 미니맵 위 상호작용/커서 UI
    ):
        cv2.circle(
            mask,
            (int(radius + fx * radius), int(radius + fy * radius)),
            max(4, int(fr * radius)),
            0,
            -1,
        )
    return mask


class MinimapTracker:
    def __init__(self) -> None:
        self.session = 1
        self._clear()

    def reset(self, *, force_session: bool = False) -> None:
        # 추적 기준(앵커)이 새로 시작됨을 앱에 알리는 세션 번호. 캡처 중단처럼
        # 누적 이동량을 잃는 순간에만 증가한다. 큰 지도가 열려 있는 동안처럼
        # 이미 비어 있는 상태를 반복 reset할 때는 번호를 올리지 않는다.
        # 지도 닫힘처럼 앱이 이전 누적량을 재기준화해야 하는 경계는 강제로 올린다.
        if force_session or self.prev_gray is not None or self.dx != 0 or self.dy != 0 or self.lost or self.visible:
            self.session += 1
        self._clear()

    def _clear(self) -> None:
        self.prev_gray = None
        self.prev_shape = None
        self.dx = 0.0
        self.dy = 0.0
        self.failures = 0
        self.blank_frames = 0
        self.lost = False
        self.visible = False
        self.warmup = 2
        self.resume_grace_until = 0.0
        self.reason = ""

    def resume(self) -> None:
        """캡처 일시정지(게임 창 최소화) 뒤 추적을 같은 세션으로 재개한다.

        최소화 동안 화면이 바뀌었더라도(검은 화면·로딩) 복귀 첫 프레임을
        이전 프레임과 비교해 큰 이동으로 누적하지 않는다. 세션과 dx/dy는
        그대로 두어 앱의 미니맵 앵커·마커가 재방문 없이 이어진다.
        """
        self.prev_gray = None
        self.prev_shape = None
        self.failures = 0
        self.blank_frames = 0
        self.warmup = 2
        # 복귀 직후에는 게임이 GPU 표면을 다시 그리느라 몇 초간 검은 화면/
        # 로딩 화면을 보여 줄 수 있다. 그 동안은 추적 공백이나 큰 점프로
        # 확정하지 않아 마커가 사라지지 않게 한다.
        self.resume_grace_until = time.monotonic() + 5.0
        self.reason = "미니맵 추적 재개"

    def _resume_grace_active(self) -> bool:
        return time.monotonic() < self.resume_grace_until

    def state(self, *, visible: bool | None = None, reason: str | None = None) -> dict:
        if visible is not None:
            self.visible = bool(visible)
        if reason is not None:
            self.reason = reason
        self.dx = max(-1e6, min(1e6, float(self.dx)))
        self.dy = max(-1e6, min(1e6, float(self.dy)))
        return {
            "visible": bool(self.visible),
            "lost": bool(self.lost),
            "warmup": max(0, int(self.warmup)),
            "dx": round(self.dx, 3),
            "dy": round(self.dy, 3),
            "reason": self.reason,
        }

    def _blank(self, reason: str) -> dict:
        if self._resume_grace_active():
            # 최소화 복귀 직후의 검은 화면/로딩 프레임은 추적 공백으로
            # 누적하지 않는다. 앱은 마지막 마커를 그대로 유지한다.
            return self.state(visible=True, reason="미니맵 추적 재개 대기")
        self.blank_frames += 1
        if self.blank_frames >= MAX_BLANK_FRAMES:
            # 다시 나타난 미니맵은 이전과 다른 장소일 수 있으므로 재앵커 전까지
            # 위치를 신뢰하지 않는다.
            self.lost = True
            return self.state(visible=False, reason="미니맵 화면 공백 · 지도 재개방 필요")
        return self.state(visible=False, reason=reason)

    def step(self, frame_bgr) -> dict:
        if frame_bgr is None or frame_bgr.size == 0:
            self.prev_gray = None
            return self._blank("프레임 없음")
        h, w = frame_bgr.shape[:2]
        circle = minimap_circle(w, h)
        x0, y0, size = _crop_bounds(circle, w, h)
        if size < 40:
            self.prev_gray = None
            return self._blank("미니맵 영역 없음")
        crop = frame_bgr[y0:y0 + size, x0:x0 + size]
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        # HUD가 없는 월드 뷰에서도 이 영역은 항상 지형/아이콘을 가진다.
        # 완전히 검은 로딩 화면만 가려서 잘못된 이동을 누적하지 않는다.
        if float(gray.std()) < 6.0:
            self.prev_gray = None
            return self._blank("미니맵 화면 없음")
        self.blank_frames = 0

        radius = size // 2
        mask = tracking_mask(radius)
        if self.prev_gray is None or self.prev_shape != gray.shape:
            self.prev_gray = gray
            self.prev_shape = gray.shape
            self.warmup = 2
            return self.state(visible=True, reason="미니맵 추적 시작")
        if self.lost:
            # 재앵커(큰 지도 재개방) 전에는 누적 위치를 신뢰하지 않는다.
            self.prev_gray = gray
            return self.state(visible=True, reason="미니맵 추적 끊김 · 지도 재개방 필요")

        delta = self._flow_delta(gray, mask, radius)
        if self.warmup > 0:
            self.warmup -= 1
            self.prev_gray = gray
            return self.state(visible=True, reason="미니맵 안정화 중")
        if delta is None:
            if self._resume_grace_active():
                # 복귀 직후 로딩/재렌더링으로 광류가 실패해도 추적 끊김으로
                # 확정하지 않는다. 새 프레임만 기준으로 다시 잡는다.
                self.failures = 0
                self.prev_gray = gray
                return self.state(visible=True, reason="미니맵 추적 재개 대기")
            self.failures += 1
            if self.failures >= MAX_FAILURES:
                self.lost = True
                return self.state(visible=True, reason="미니맵 이동 추적 실패 · 지도 재개방 필요")
            self.prev_gray = gray
            return self.state(visible=True, reason="미니맵 이동 추적 대기")
        dx, dy = delta
        if math.hypot(dx, dy) > radius * MAX_JUMP_RATIO:
            if self._resume_grace_active():
                # 로딩 화면 → 월드 화면 전환은 실제 이동이 아니다.
                self.failures = 0
                self.prev_gray = gray
                return self.state(visible=True, reason="미니맵 추적 재개 대기")
            self.failures += 1
            if self.failures >= MAX_FAILURES:
                self.lost = True
                return self.state(visible=True, reason="미니맵 위치 점프 · 지도 재개방 필요")
            self.prev_gray = gray
            return self.state(visible=True, reason="미니맵 이동 점프 확인")
        self.dx += dx
        self.dy += dy
        self.failures = 0
        self.prev_gray = gray
        return self.state(visible=True, reason="미니맵 추적 중")

    def _flow_delta(self, gray: np.ndarray, mask: np.ndarray, radius: int) -> tuple[float, float] | None:
        prev = self.prev_gray
        if prev is None or prev.shape != gray.shape:
            return None
        points = cv2.goodFeaturesToTrack(
            prev,
            maxCorners=320,
            qualityLevel=0.01,
            minDistance=7,
            mask=mask,
            blockSize=7,
        )
        if points is None or len(points) < 12:
            points = cv2.goodFeaturesToTrack(
                prev,
                maxCorners=500,
                qualityLevel=0.003,
                minDistance=5,
                mask=mask,
                blockSize=7,
            )
        if points is None or len(points) < 8:
            return self._phase_delta(gray, radius)
        p1, st1, _ = cv2.calcOpticalFlowPyrLK(
            prev, gray, points, None,
            winSize=(21, 21), maxLevel=3,
            criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01),
        )
        if p1 is None or st1 is None:
            return None
        back, st2, _ = cv2.calcOpticalFlowPyrLK(
            gray, prev, p1, None,
            winSize=(21, 21), maxLevel=3,
            criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01),
        )
        if back is None or st2 is None:
            return None
        q0 = points.reshape(-1, 2)
        q1 = p1.reshape(-1, 2)
        qb = back.reshape(-1, 2)
        good = (
            st1.ravel().astype(bool)
            & st2.ravel().astype(bool)
            & (np.linalg.norm(q0 - qb, axis=1) < 1.2)
            & np.isfinite(q1).all(axis=1)
        )
        if int(good.sum()) < 10:
            return self._phase_delta(gray, radius)
        displacement = q1[good] - q0[good]
        median = np.median(displacement, axis=0)
        residual = np.linalg.norm(displacement - median, axis=1)
        inliers = residual <= 2.0
        if int(inliers.sum()) < 10 or inliers.mean() < 0.30:
            return self._phase_delta(gray, radius)
        refined = np.median(displacement[inliers], axis=0)
        if not np.isfinite(refined).all():
            return None
        # 이동량이 너무 크면 텔레포트/월드 전환일 수 있으므로 신뢰하지 않는다.
        if math.hypot(float(refined[0]), float(refined[1])) > radius * MAX_JUMP_RATIO:
            return None
        return float(refined[0]), float(refined[1])

    def _phase_delta(self, gray: np.ndarray, radius: int) -> tuple[float, float] | None:
        """특징점이 부족한 설원 등에서 쓰는 보조 경로. 정지 아이콘의 영향을 줄이기 위해
        중앙 원형 창에 Hanning 가중을 준다."""
        prev = self.prev_gray
        if prev is None or prev.shape != gray.shape:
            return None
        h, w = gray.shape
        yy, xx = np.mgrid[0:h, 0:w]
        window = np.clip(1.0 - ((xx - w / 2) ** 2 + (yy - h / 2) ** 2) / max(1.0, (radius * 0.82) ** 2), 0.0, 1.0)
        a = (prev.astype(np.float32) - float(prev.mean())) * window
        b = (gray.astype(np.float32) - float(gray.mean())) * window
        try:
            (dx, dy), response = cv2.phaseCorrelate(a, b)
        except cv2.error:
            return None
        if not np.isfinite([dx, dy, response]).all() or response < 0.05:
            return None
        # phaseCorrelate는 두 영상 사이의 이동을 반환한다. LK와 같은 방향으로 쓰기 위해
        # 두 프레임의 평균 차이로 부호를 한 번 확인한다.
        if abs(dx) < 0.2 and abs(dy) < 0.2:
            return 0.0, 0.0
        if math.hypot(dx, dy) > radius * MAX_JUMP_RATIO:
            return None
        return float(dx), float(dy)
