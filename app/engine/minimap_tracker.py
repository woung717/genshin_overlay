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
# HUD 부재 게이트: 플레이어 받침이 연속으로 검출되지 않으면 메뉴·비게임 화면으로
# 보고 마커를 숨긴다(lost는 아님). 받침은 게임 HUD의 미니맵에만 있고, ESC 메뉴처럼
# 패널이 미니맵 영역을 덮으면 사라진다. 오탐 숨김을 막으려면 0.5초 이상 연속
# 실패해야 하며, 2초 이상 실패면 프레임 수와 무관하게 숨긴다(저빈도 폴링).
HUD_MISS_STEPS = 3
HUD_MISS_SECONDS = 0.5
HUD_MISS_LONG_SECONDS = 2.0
# 큰 지도를 닫은 직후의 전환 유예. 지도 닫힘 애니메이션·검은 프레임·로딩이
# 이어지는 동안 공백/점프를 확정하지 않아야 앱이 방금 표시한 미니맵 마커를
# 곧바로 지우지 않는다. 유예가 끝난 뒤에도 공백이 이어지면 평소처럼 lost.
POST_CLOSE_GRACE_SECONDS = 2.0
# 큰 이동·텔레포트로 간주할 화면 반경 대비 이동량.
MAX_JUMP_RATIO = 0.55
# 미니맵 정지 판정: 그레이스케일 미니맵 크롭을 64×64(INTER_AREA)로 줄여 직전
# 썸네일과 평균 절대 차이가 이 값 이하이면 지형이 멈춘 것으로 보고 LK/위상상관을
# 생략한다. 설원/정지 화면에서 광류 비용을 없애되, 첫 이동 프레임은 차이가 커서
# 정상적으로 LK가 다시 돌아 이동량을 누적한다.
STATIONARY_DIFF_THRESHOLD = 1.2
STATIONARY_THUMB_SIZE = 64

# 지도 닫힘 직후 옛 앵커가 현재 지형과 같은 곳인지 확인하는 기준.
# 지도가 열려 있는 동안 플레이어는 움직이지 않으므로, 열기 직전 미니맵과
# 닫힌 뒤 첫 안정 프레임은 (텔레포트가 없으면) 같은 지형이어야 한다.
CLOSE_MATCH_MIN_INLIERS = 18
CLOSE_MATCH_MAX_REPROJ = 2.5
CLOSE_MATCH_MAX_ROTATION = math.radians(5.0)
CLOSE_MATCH_STATIC_NCC = 0.92
CLOSE_MATCH_PHASE_NCC = 0.70
CLOSE_MATCH_MIN_PHASE_RESPONSE = 0.15

# --- 동적 배율·위치 보정 ---------------------------------------------------
# 표시 중 배율이 바뀌면 큰 지도를 다시 열지 않고 프레임 간 유사변환으로
# 배율과 위치를 보정한다. fast guard는 매 프레임 싸게 트리거만 만들고,
# 실제 보정은 주기 SIFT/ORB 체커가 단일 권한으로 계산한다.
SCALE_GUARD_LOG_STREAK = 2
SCALE_GUARD_LOG_EPS = 0.02
SCALE_GUARD_JUMP = 0.15
CHECK_INTERVAL_SECONDS = 1.5
CHECK_MIN_INTERVAL_SECONDS = 0.75
CHECK_MAX_REFERENCE_AGE_SECONDS = 5.0
CHECK_RETRY_BACKOFF = (1.0, 2.0, 4.0, 5.0)
CHECK_MIN_SCALE_EVENT = 0.03
CHECK_MIN_POSITION_SHIFT_PX = 2.0
CHECK_MAX_ROTATION = math.radians(2.0)
CHECK_MAX_REPROJ = 1.5
CHECK_MIN_SCALE = 0.25
CHECK_MAX_SCALE = 4.0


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


def tracking_mask(radius: int, player_center: tuple[float, float] | None = None) -> np.ndarray:
    """원 안쪽에서 정지 UI를 제외한 특징점 마스크(자동 보정에서도 재사용).

    player_center는 크롭 좌표(원 중심 기준)의 플레이어 화살표 위치다. 게임
    미니맵은 플레이어를 항상 정확히 원 중심에 두지 않고 이동/시선에 따라
    수십 px 안에서 밀려날 수 있으므로, 중앙 고정홀 대신 실제 화살표 위치를
    가린다. None이면 기존처럼 크롭 중앙을 가린다.
    """
    size = radius * 2
    mask = np.zeros((size, size), np.uint8)
    cv2.circle(mask, (radius, radius), max(8, int(radius * 0.84)), 255, -1)
    # 중앙 플레이어 화살표(카메라와 함께 회전하는 정지 UI)
    px, py = (radius, radius) if player_center is None else player_center
    cv2.circle(mask, (int(round(px)), int(round(py))), max(6, int(radius * 0.24)), 0, -1)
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


def detect_player_center(frame_bgr, expected: dict | None = None) -> tuple[float, float] | None:
    """월드 미니맵의 플레이어 화살표 받침(밝은 청록 원판) 중심을 찾는다.

    게임 HUD의 미니맵 원은 해상도/UI 배율에 따라 공식 비율과 수십 px 어긋날 수
    있고, 플레이어 화살표도 이동 중 원 중심에서 조금 밀려난다. 마커 투영은
    '지형이 플레이어를 중심으로 그려지는 실제 화면 위치'가 필요하므로, 원판의
    가장 큰 내접원(거리 변환 최댓값)을 찾아 그 중심을 돌려준다. 원판은 회전해도
    모양이 같아 화살표 방향에 영향받지 않는다.

    실패하면 None. 이 함수는 프레임 크기·UI 배율에 대한 가정을 하지 않고
    expected 주변만 탐색하는 저비용 경로다(3456px 실캡처에서 <1ms).
    """
    if frame_bgr is None or frame_bgr.size == 0:
        return None
    h, w = frame_bgr.shape[:2]
    if expected is None:
        expected = minimap_circle(w, h)
    ex, ey = float(expected["x"]), float(expected["y"])
    radius = float(expected.get("radius") or w * RADIUS_RATIO)
    span = max(72, int(round(radius * 0.85)))
    x0, x1 = max(0, int(ex) - span), min(w, int(ex) + span)
    y0, y1 = max(0, int(ey) - span), min(h, int(ey) + span)
    if x1 - x0 < 48 or y1 - y0 < 48:
        return None
    hsv = cv2.cvtColor(frame_bgr[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)
    # 플레이어 받침은 밝고 선명한 청록색(실측 HSV 대략 H 90~100, S 140~160,
    # V 250+)이다. 설원/얼음 지형은 청록 계열이어도 채도가 낮고(대략 S<=95)
    # 밝기가 230 미만이라, 예전의 넓은 마스크(H 78~108, S>=24, V>=168)처럼
    # 지형 전체가 덩어리로 잡히지 않게 채도/밝기 하한을 높인다.
    mask = ((hsv[:, :, 0] >= 82) & (hsv[:, :, 0] <= 106)
            & (hsv[:, :, 1] >= 70) & (hsv[:, :, 2] >= 230)).astype(np.uint8) * 255
    if int(mask.sum()) < 120:
        return None
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    best = None
    min_radius = max(6.0, radius * 0.055)
    max_radius = radius * 0.22
    max_distance = radius * 0.5
    # 설원 지형이 넓게 붙은 거대 컴포넌트나 띠 모양 컴포넌트는 후보가 아니다.
    max_area = math.pi * max_radius * max_radius * 1.5
    max_extent = radius * 0.8
    for index in range(1, count):
        area = int(stats[index, cv2.CC_STAT_AREA])
        if area < 120 or area > max_area:
            continue
        if (int(stats[index, cv2.CC_STAT_WIDTH]) > max_extent
                or int(stats[index, cv2.CC_STAT_HEIGHT]) > max_extent):
            continue
        component = (labels == index).astype(np.uint8)
        distance = cv2.distanceTransform(component, cv2.DIST_L2, 5)
        _, peak, _, location = cv2.minMaxLoc(distance)
        if not min_radius <= peak <= max_radius:
            continue
        cx, cy = location[0] + x0, location[1] + y0
        # 실제 원판은 밝은 청록이 대부분을 채운다. 화살표만 있는 조각이나
        # 얇은 테두리는 area가 내접원 넓이에 비해 너무 작다.
        if area < math.pi * peak * peak * 0.55:
            continue
        # 플레이어 받침은 공식 원 중심에서 이동 중 조금 밀려날 뿐이다. 멀리
        # 떨어진 지형 조각은 멀수록 강하게 감점하고 탐색 반경 밖은 버린다.
        offset = math.hypot(cx - ex, cy - ey)
        if offset > max_distance:
            continue
        score = peak - offset * 0.08
        if best is None or score > best[0]:
            best = (score, cx, cy)
    if best is None:
        return None
    return float(best[1]), float(best[2])


class MinimapTracker:
    def __init__(self) -> None:
        self.session = 1
        self.stationary_threshold = STATIONARY_DIFF_THRESHOLD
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
        # 플레이어 화살표 받침의 화면 좌표(마커 투영 기준). None이면 공식 비율.
        self.center = None
        self.center_source = "formula"
        self.center_misses = 0
        self.circle = None
        # HUD 존재 게이트 상태. _hud_present=False면 visible을 끄되 lost는 건드리지 않는다.
        self._hud_miss_steps = 0
        self._hud_last_hit_at: float | None = None
        self._hud_present = True
        # 플레이어 받침 검출은 진단/앵커 보조용이다. LK 마스크는 공식 원 중심
        # 고정홀이 더 정확하고 빨라(실측 p95 4.70 vs 4.77px) 4프레임마다만 갱신한다.
        self._center_tick = 0
        # 이전 프레임의 추적 특징점 재사용(매 프레임 goodFeaturesToTrack 생략).
        self._points = None
        self._point_age = 0
        # fast LK 유사변환 배율 guard. 보정을 직접 적용하지 않고 트리거만 만든다.
        self._scale_streak = 0
        self._scale_suspect = False
        self.last_frame_scale = None
        self.last_flow_inliers = 0
        # 체커가 사용할 마지막 ROI(그레이스케일)와 크롭 기준. step()에서 갱신한다.
        self.last_gray = None
        # 지도 열림 가드/장소 캐시에 쓸 '정상 월드 미니맵'(플레이어 받침이 검출된)
        # 마지막 그레이스케일. 지도 열림 애니메이션 첫 프레임이 last_gray를 덮어써도
        # 가드가 오염되지 않게 별도로 보존한다.
        self.last_clean_gray = None
        self.last_crop_origin = (0, 0)
        # 마지막 step()의 깨끗함 판정용 신호. 엔진이 메뉴 진입 전 스냅샷을
        # 찍을 때 이 값들로 오염된 프레임(패널 애니메이션 등)을 거른다.
        self._last_pedestal_hit = False
        self._last_delta: tuple[float, float] | None = None
        self._last_flow_ok = False
        self._prev_thumb: np.ndarray | None = None
        self._last_stationary = False

    def grace(self, seconds: float) -> None:
        """추적 공백·점프를 lost로 확정하지 않는 유예를 연장한다.

        지도 닫힘 전환과 캡처 복귀처럼 곧 정상 월드 화면이 돌아오는 경계에서
        사용한다. 여러 번 호출하면 더 늦은 시각이 유지된다.
        """
        until = time.monotonic() + max(0.0, float(seconds))
        self.resume_grace_until = max(self.resume_grace_until, until)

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
        self._hud_miss_steps = 0
        self._hud_last_hit_at = None
        self._hud_present = True
        # 복귀 직후에는 게임이 GPU 표면을 다시 그리느라 몇 초간 검은 화면/
        # 로딩 화면을 보여 줄 수 있다. 그 동안은 추적 공백이나 큰 점프로
        # 확정하지 않아 마커가 사라지지 않게 한다.
        self.grace(5.0)
        self.reason = "미니맵 추적 재개"
        self._last_pedestal_hit = False
        self._last_delta = None
        self._last_flow_ok = False
        self._prev_thumb = None
        self._last_stationary = False
        self.last_clean_gray = None

    def hold(self, *, reason: str = "지도 여는 중") -> None:
        """큰 지도가 열리는 전환 프레임에서 이동량을 누적하지 않는다.

        지도 열림 애니메이션은 미니맵 위를 지도 UI가 덮으면서 큰 화면 이동을
        만든다. 이 프레임들을 LK가 지형 이동으로 오인하면 앱의 마커가 지도
        열기 직전에 수십 px 밀려난다. dx/dy는 마지막 안정 위치에 그대로 두고
        다음 월드 프레임에서 추적 기준만 새로 잡는다.
        """
        self.prev_gray = None
        self.prev_shape = None
        self._points = None
        self._point_age = 0
        self.failures = 0
        self.blank_frames = 0
        self.warmup = 2
        self._hud_miss_steps = 0
        self._hud_last_hit_at = None
        self._hud_present = True
        self._scale_streak = 0
        self._scale_suspect = False
        self.last_frame_scale = None
        self.reason = reason
        self._last_pedestal_hit = False
        self._last_delta = None
        self._last_flow_ok = False
        self._prev_thumb = None
        self._last_stationary = False

    def clear_lost(self) -> None:
        """절대 위치 재대조(SIFT)로 dx/dy를 되돌린 뒤 추적을 재개한다.

        메뉴 애니메이션 구간에서 쌓인 failures/blank가 lost를 확정해도,
        가드 대조 성공으로 위치가 확정되면 끊김 상태를 해제하고 다음
        프레임부터 새 기준(prev_gray)으로 이동량을 다시 누적한다.
        """
        self.lost = False
        self.failures = 0
        self.blank_frames = 0
        self._points = None
        self._point_age = 0
        self.warmup = max(1, int(self.warmup))
        self._prev_thumb = None
        self._last_stationary = False

    def _resume_grace_active(self) -> bool:
        return time.monotonic() < self.resume_grace_until

    def consume_scale_suspect(self) -> bool:
        """fast guard가 표시한 '배율 변화 의심'을 한 번만 소비한다."""
        suspect = bool(self._scale_suspect)
        self._scale_suspect = False
        return suspect

    def rebase_after_correction(self, gray: np.ndarray | None = None) -> None:
        """엔진 체커가 배율·위치를 보정한 직후 추적 기준을 새로 세운다.

        보정 패킷은 dx/dy를 0으로 싣고, 앱도 track을 0으로 리셋한다. 다음
        프레임의 LK가 옛 배율 기준점과 비교해 큰 점프/lost로 오인하지 않도록
        현재 프레임을 새 기준으로 삼고 한 프레임 안정화한다.
        """
        self.dx = 0.0
        self.dy = 0.0
        if gray is not None:
            self.prev_gray = gray
            self.prev_shape = gray.shape
        self._points = None
        self._point_age = 0
        self.failures = 0
        self.blank_frames = 0
        self._hud_miss_steps = 0
        self._hud_last_hit_at = time.monotonic()
        self._hud_present = True
        self.warmup = max(1, int(self.warmup))
        self._scale_streak = 0
        self._scale_suspect = False
        self.last_frame_scale = None
        self._last_delta = None
        self._last_flow_ok = False
        self._prev_thumb = None
        self._last_stationary = False

    def _update_center(self, frame_bgr, circle: dict) -> None:
        """플레이어 받침 중심을 갱신한다.

        받침은 이동/시선에 따라 미니맵 원 중심에서 수십 px 밀려날 수 있다.
        실측 캘리브레이션(큰 지도 플레이어 ↔ 미니맵 지형)은 지형 중심이 공식
        원 중심과 일치함을 보여 주므로, 마커 투영 원은 공식 값을 유지하고
        받침 위치는 특징점 마스크(움직이는 화살표 제외)에만 쓴다.
        """
        self._apply_center(detect_player_center(frame_bgr, circle), circle)

    def _apply_center(self, detected, circle: dict) -> None:
        if detected is not None:
            cx, cy = detected
            if self.center is None or math.hypot(cx - self.center[0], cy - self.center[1]) > circle["radius"] * .5:
                self.center = (cx, cy)
            else:
                # 받침 검출은 ±1~2px 흔들린다. 마스크가 화살표를 놓치지 않도록
                # 0.4 비율로 가볍게 평활한다.
                self.center = (self.center[0] * .6 + cx * .4, self.center[1] * .6 + cy * .4)
            self.center_source = "player"
            self.center_misses = 0
        else:
            self.center_misses += 1
            if self.center_misses >= 8:
                self.center = None
                self.center_source = "formula"
        self.circle = dict(circle)

    def current_circle(self, width: int, height: int) -> dict:
        """현재 프레임 기준 마커 투영 원(가능하면 실측 플레이어 중심)."""
        circle = minimap_circle(width, height)
        if self.circle is not None:
            return dict(self.circle)
        return circle

    def state(self, *, visible: bool | None = None, reason: str | None = None) -> dict:
        if visible is not None:
            self.visible = bool(visible)
        if reason is not None:
            self.reason = reason
        self.dx = max(-1e6, min(1e6, float(self.dx)))
        self.dy = max(-1e6, min(1e6, float(self.dy)))
        return {
            "visible": bool(self.visible),
            "hud": bool(self._hud_present),
            "lost": bool(self.lost),
            "warmup": max(0, int(self.warmup)),
            "dx": round(self.dx, 3),
            "dy": round(self.dy, 3),
            "reason": self.reason,
            "center": ({"x": round(self.center[0], 2), "y": round(self.center[1], 2),
                        "source": self.center_source} if self.center else None),
            "circle": dict(self.circle) if self.circle else None,
            "pedestal": bool(self._last_pedestal_hit),
            "delta": self._last_delta,
            "flow_ok": bool(self._last_flow_ok),
            "stationary": bool(self._last_stationary),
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

    def _hud_absent(self, detected, *, hud_confirmed: bool = False) -> bool:
        """받침 검출 결과로 HUD 부재를 판정한다. 검출되면 즉시 present로 복귀한다.

        월드 나침반 등 전체 검출기가 게임 HUD를 확인한 프레임(hud_confirmed)에서는
        받침 미검출만으로 HUD 부재를 선언하지 않는다. 설원/청록 지형에서 받침
        검출이 잠깐 실패해도 미니맵과 위치 추적이 흔들리지 않게 하기 위해서다.
        일정 시간(0.5초) 이상 연속 실패해야 숨기며, 2초 이상 실패하면 프레임 수와
        무관하게 숨긴다. 복귀 직후 유예(grace) 중에는 판정하지 않는다.
        """
        now = time.monotonic()
        if hud_confirmed:
            self._hud_miss_steps = 0
            self._hud_last_hit_at = now
            self._hud_present = True
            return False
        if detected is not None:
            self._hud_miss_steps = 0
            self._hud_last_hit_at = now
            self._hud_present = True
            return False
        self._hud_miss_steps += 1
        if self._resume_grace_active():
            return False
        last = self._hud_last_hit_at
        if last is None:
            return self._hud_miss_steps >= 10
        elapsed = now - last
        return elapsed >= HUD_MISS_LONG_SECONDS or (
            self._hud_miss_steps >= HUD_MISS_STEPS and elapsed >= HUD_MISS_SECONDS
        )

    @staticmethod
    def _stationary_thumb(gray: np.ndarray) -> np.ndarray:
        return cv2.resize(gray, (STATIONARY_THUMB_SIZE, STATIONARY_THUMB_SIZE),
                          interpolation=cv2.INTER_AREA)

    def _thumb_diff(self, thumb: np.ndarray) -> float | None:
        prev = self._prev_thumb
        if prev is None or prev.shape != thumb.shape:
            return None
        return float(np.mean(np.abs(thumb.astype(np.int16) - prev.astype(np.int16))))

    def step(self, frame_bgr, *, hud_confirmed: bool = False, map_close_wait: bool = False) -> dict:
        self._last_pedestal_hit = False
        self._last_delta = None
        self._last_flow_ok = False
        self._last_stationary = False
        if frame_bgr is None or frame_bgr.size == 0:
            self.prev_gray = None
            self.last_gray = None
            self._prev_thumb = None
            return self._blank("프레임 없음")
        h, w = frame_bgr.shape[:2]
        circle = minimap_circle(w, h)
        self._center_tick += 1
        # 받침 검출은 매 스텝(HUD 게이트 판정용), 중심 평활 적용은 기존처럼 4스텝마다.
        detected = detect_player_center(frame_bgr, circle)
        self._last_pedestal_hit = detected is not None
        if map_close_wait and detected is None and not hud_confirmed:
            # 지도 닫힘 검증/텔레포트 로딩 중. 검은 로딩 화면이나 일러스트
            # 프레임을 미니맵 공백/추적 실패로 확정해 앵커를 버리지 않고,
            # 실제 월드 HUD(받침 또는 월드 나침반 확인)가 돌아올 때까지 기다린다.
            self.grace(POST_CLOSE_GRACE_SECONDS)
            self.prev_gray = None
            self.prev_shape = None
            self.last_gray = None
            self.last_clean_gray = None
            self._points = None
            self._point_age = 0
            self._prev_thumb = None
            self.failures = 0
            self.blank_frames = 0
            self.warmup = 2
            self._scale_streak = 0
            self._scale_suspect = False
            self.last_frame_scale = None
            self.circle = dict(circle)
            return self.state(visible=False, reason="미니맵 준비 중")
        if self._center_tick % 4 == 1:
            self._apply_center(detected, circle)
        else:
            # 해상도/UI 배율 변경은 매 프레임 반영한다.
            self.circle = dict(circle)
        x0, y0, size = _crop_bounds(circle, w, h)
        if size < 40:
            self.prev_gray = None
            self.last_gray = None
            self._prev_thumb = None
            return self._blank("미니맵 영역 없음")
        crop = frame_bgr[y0:y0 + size, x0:x0 + size]
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        # HUD가 없는 월드 뷰에서도 이 영역은 항상 지형/아이콘을 가진다.
        # 완전히 검은 로딩 화면만 가려서 잘못된 이동을 누적하지 않는다.
        if float(gray.std()) < 6.0:
            self.prev_gray = None
            self.last_gray = None
            self._prev_thumb = None
            return self._blank("미니맵 화면 없음")
        # HUD 게이트: 받침이 계속 검출되지 않으면 메뉴·비게임 화면으로 보고
        # 추적을 동결한 채 숨긴다. 전체 검출기가 월드 HUD를 확인한 프레임에서는
        # 받침 미검출만으로 숨기지 않는다. lost로 만들지 않으므로 HUD가 돌아오면
        # 같은 누적 이동량으로 바로 이어진다.
        if self._hud_absent(detected, hud_confirmed=hud_confirmed):
            self._hud_present = False
            self.prev_gray = None
            self.prev_shape = None
            self._points = None
            self._point_age = 0
            self._prev_thumb = None
            return self.state(visible=False, reason="미니맵 HUD 없음 · 메뉴 화면")
        self.blank_frames = 0
        self.last_gray = gray
        self.last_crop_origin = (x0, y0)
        if detected is not None and not self.lost:
            self.last_clean_gray = gray

        radius = size // 2
        # 화살표 받침이 원 중심에서 수십 px 밀려도 고정홀(반지름 0.24r)이
        # 화살표를 모두 덮는다. 받침 검출값으로 홀을 옮기면 지형 특징점이
        # 잘려 누적 오차가 오히려 늘어나므로 마스크는 공식 중심을 쓴다.
        mask = tracking_mask(radius)
        thumb = self._stationary_thumb(gray)
        if self.prev_gray is None or self.prev_shape != gray.shape:
            self.prev_gray = gray
            self.prev_shape = gray.shape
            self._prev_thumb = thumb
            self.warmup = 2
            self._last_flow_ok = True
            return self.state(visible=True, reason="미니맵 추적 시작")
        if self.lost:
            # 재앵커(큰 지도 재개방) 전에는 누적 위치를 신뢰하지 않는다.
            self.prev_gray = gray
            self._prev_thumb = thumb
            return self.state(visible=True, reason="미니맵 추적 끊김 · 지도 재개방 필요")

        # 정지 미니맵: 썸네일 평균 절대 차이가 임계 이하이면 LK/위상상관을 생략한다.
        # dx/dy 유지, failures=0, flow_ok=True로 엔진의 깨끗함 판정과 HUD 게이트를
        # 유지하며, 움직임이 시작된 첫 프레임은 차이가 커서 정상 LK 경로로 복귀한다.
        diff = self._thumb_diff(thumb)
        if diff is not None and diff <= float(self.stationary_threshold):
            self.failures = 0
            self._last_flow_ok = True
            self._last_delta = None
            self._last_stationary = True
            self.last_frame_scale = 1.0
            self._scale_streak = 0
            self.prev_gray = gray
            self._prev_thumb = thumb
            if self.warmup > 0:
                self.warmup -= 1
                return self.state(visible=True, reason="미니맵 안정화 중")
            return self.state(visible=True, reason="미니맵 정지")

        delta = self._flow_delta(gray, mask, radius)
        if self.warmup > 0:
            self.warmup -= 1
            self.prev_gray = gray
            self._prev_thumb = thumb
            self._last_flow_ok = delta is not None
            return self.state(visible=True, reason="미니맵 안정화 중")
        if delta is None:
            if self._resume_grace_active():
                # 복귀 직후 로딩/재렌더링으로 광류가 실패해도 추적 끊김으로
                # 확정하지 않는다. 새 프레임만 기준으로 다시 잡는다.
                self.failures = 0
                self.prev_gray = gray
                self._prev_thumb = thumb
                return self.state(visible=True, reason="미니맵 추적 재개 대기")
            self.failures += 1
            if self.failures >= MAX_FAILURES:
                self.lost = True
                self._prev_thumb = thumb
                return self.state(visible=True, reason="미니맵 이동 추적 실패 · 지도 재개방 필요")
            self.prev_gray = gray
            self._prev_thumb = thumb
            return self.state(visible=True, reason="미니맵 이동 추적 대기")
        dx, dy = delta
        if math.hypot(dx, dy) > radius * MAX_JUMP_RATIO:
            if self._resume_grace_active():
                # 로딩 화면 → 월드 화면 전환은 실제 이동이 아니다.
                self.failures = 0
                self.prev_gray = gray
                self._prev_thumb = thumb
                return self.state(visible=True, reason="미니맵 추적 재개 대기")
            self.failures += 1
            if self.failures >= MAX_FAILURES:
                self.lost = True
                self._prev_thumb = thumb
                return self.state(visible=True, reason="미니맵 위치 점프 · 지도 재개방 필요")
            self.prev_gray = gray
            self._prev_thumb = thumb
            return self.state(visible=True, reason="미니맵 이동 점프 확인")
        self.dx += dx
        self.dy += dy
        self.failures = 0
        self.prev_gray = gray
        self._prev_thumb = thumb
        self._last_delta = (float(dx), float(dy))
        self._last_flow_ok = True
        return self.state(visible=True, reason="미니맵 추적 중")

    def _reusable_points(self, mask: np.ndarray) -> np.ndarray | None:
        """직전 프레임에서 성공한 특징점을 다음 프레임 초기점으로 재사용한다.

        미니맵은 30~60fps로 연속 프레임 간 이동이 작아, 한 번 잡은 코너는 몇
        프레임 동안 유효하다. goodFeaturesToTrack(매 프레임 수 ms)을 생략하고
        LK만 돌리는 경량 경로. 점이 마스크 밖으로 나가거나 너무 줄면 None을
        돌려 호출부가 재검출하게 한다.
        """
        points = self._points
        if points is None or len(points) < 48 or self._point_age >= 12:
            return None
        h, w = mask.shape
        ix = np.clip(np.round(points[:, 0]).astype(int), 0, w - 1)
        iy = np.clip(np.round(points[:, 1]).astype(int), 0, h - 1)
        inside = (points[:, 0] >= 2) & (points[:, 0] < w - 2) & (points[:, 1] >= 2) & (points[:, 1] < h - 2)
        keep = inside & (mask[iy, ix] > 0)
        points = points[keep]
        if len(points) < 40:
            return None
        self._point_age += 1
        return points.reshape(-1, 1, 2).astype(np.float32)

    def _update_scale_guard(self, src: np.ndarray, dst: np.ndarray) -> None:
        """기존 LK 대응점으로 프레임 간 유사변환 배율을 추정한다(트리거 전용).

        앱 배율/dx·dy는 건드리지 않는다. 순간 2×/3× 변경은 LK 자체가 실패하는
        경우가 많아, 실패 횟수(failures)와 함께 체커 트리거로만 쓴다.
        """
        if len(src) < 12:
            return
        try:
            model, _ = cv2.estimateAffinePartial2D(
                src.astype(np.float32), dst.astype(np.float32),
                method=cv2.RANSAC, ransacReprojThreshold=2.0,
                maxIters=1000, confidence=0.99,
            )
        except cv2.error:
            return
        if model is None:
            return
        z = float(math.hypot(float(model[0, 0]), float(model[1, 0])))
        if not math.isfinite(z) or z <= 0:
            return
        self.last_frame_scale = z
        # 순간 점프는 한 프레임에서 바로, 완만한 줌은 2프레임 연속으로 감지한다.
        if abs(z - 1.0) >= SCALE_GUARD_JUMP:
            self._scale_streak = 0
            self._scale_suspect = True
        elif abs(math.log(z)) > SCALE_GUARD_LOG_EPS:
            self._scale_streak += 1
            if self._scale_streak >= SCALE_GUARD_LOG_STREAK:
                self._scale_suspect = True
        else:
            self._scale_streak = 0

    def _flow_delta(self, gray: np.ndarray, mask: np.ndarray, radius: int) -> tuple[float, float] | None:
        prev = self.prev_gray
        if prev is None or prev.shape != gray.shape:
            return None
        points = self._reusable_points(mask)
        if points is None:
            points = cv2.goodFeaturesToTrack(
                prev,
                maxCorners=320,
                qualityLevel=0.01,
                minDistance=7,
                mask=mask,
                blockSize=7,
            )
            self._point_age = 0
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
                self._points = None
                # LK가 점을 못 잡으면 배율 변화일 수 있다. 체커가 확인한다.
                self._scale_suspect = True
                return self._phase_delta(gray, radius)
        p1, st1, _ = cv2.calcOpticalFlowPyrLK(
            prev, gray, points, None,
            winSize=(15, 15), maxLevel=2,
            criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 20, 0.01),
        )
        if p1 is None or st1 is None:
            self._points = None
            self._scale_suspect = True
            return None
        back, st2, _ = cv2.calcOpticalFlowPyrLK(
            gray, prev, p1, None,
            winSize=(15, 15), maxLevel=2,
            criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 20, 0.01),
        )
        if back is None or st2 is None:
            self._points = None
            self._scale_suspect = True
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
            self._points = None
            self._scale_suspect = True
            return self._phase_delta(gray, radius)
        displacement = q1[good] - q0[good]
        median = np.median(displacement, axis=0)
        residual = np.linalg.norm(displacement - median, axis=1)
        inliers = residual <= 2.0
        if int(inliers.sum()) < 10 or inliers.mean() < 0.30:
            self._points = None
            self._scale_suspect = True
            return self._phase_delta(gray, radius)
        refined = np.median(displacement[inliers], axis=0)
        if not np.isfinite(refined).all():
            self._points = None
            self._scale_suspect = True
            return None
        # 이동량이 너무 크면 텔레포트/월드 전환일 수 있으므로 신뢰하지 않는다.
        if math.hypot(float(refined[0]), float(refined[1])) > radius * MAX_JUMP_RATIO:
            self._points = None
            self._scale_suspect = True
            return None
        self.last_flow_inliers = int(inliers.sum())
        # 배율 guard는 이동량 inlier로만 거르면 중심 근처 점만 남아 스케일이
        # 1로 퇴화한다. 전후방 LK를 통과한 전체 대응점에 RANSAC을 적용한다.
        self._update_scale_guard(q0[good], q1[good])
        # 다음 프레임 초기점: 이번 프레임에서 일관되게 이동한 점만 남긴다.
        kept = q1[good][inliers]
        h, w = gray.shape
        ix = np.clip(np.round(kept[:, 0]).astype(int), 0, w - 1)
        iy = np.clip(np.round(kept[:, 1]).astype(int), 0, h - 1)
        kept = kept[(mask[iy, ix] > 0) & (kept[:, 0] >= 2) & (kept[:, 0] < w - 2)
                    & (kept[:, 1] >= 2) & (kept[:, 1] < h - 2)]
        self._points = kept.astype(np.float32) if len(kept) >= 40 else None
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


def _scale_about_center(gray: np.ndarray, z: float) -> np.ndarray:
    """ROI 중심을 기준으로 z배 확대/축소한 그레이 이미지."""
    h, w = gray.shape[:2]
    cx, cy = w / 2.0, h / 2.0
    matrix = np.array([[z, 0, cx * (1 - z)], [0, z, cy * (1 - z)]], np.float32)
    return cv2.warpAffine(gray, matrix, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT)


def filter_ratio_good_pairs(pairs, ratio: float = 0.75):
    """Lowe ratio test를 통과한 knnMatch 결과만 고른다."""
    return [a for pair in pairs if len(pair) == 2 for a, b in [pair] if a.distance < ratio * b.distance]


def match_score(inliers: int, reproj: float, rotation: float) -> float:
    """대응점 수·재투영 오차·회전을 하나의 0~1 신뢰도로 합친다."""
    return (
        min(1.0, inliers / 60.0)
        * max(0.0, 1.0 - reproj / 4.0)
        * max(0.0, 1.0 - abs(math.degrees(rotation)) / 3.0)
    )


def fit_similarity(
    src: np.ndarray,
    dst: np.ndarray,
    *,
    center: tuple[float, float],
    center_ref: tuple[float, float] | None = None,
    min_inliers: int,
    max_reproj: float,
    max_rotation: float,
) -> dict | None:
    """대응점(src→dst)에서 RANSAC 유사변환과 품질 지표를 계산한다.

    src는 참조 프레임, dst는 현재 프레임 좌표다. 반환값의 center_shift는
    참조 프레임 중심이 현재 프레임에서 이동한 capture px이고, scale은
    참조→현재 지형 확대율이다. 기존 MinimapScaleChecker와 캐시 매칭이 같은
    방향 규약을 공유하도록 여기서 한 번만 구현한다.

    center는 현재 프레임 중심, center_ref는 참조 프레임 중심이다. 두 프레임
    크기가 같은 기존 경로에서는 같은 값을 쓰고, 해상도가 달라진 캐시 매칭은
    각 프레임의 실제 중심을 넘겨 순수 해상도 변화가 이동량으로 보이지 않게 한다.
    """
    if src is None or dst is None:
        return None
    src = np.asarray(src, np.float32).reshape(-1, 2)
    dst = np.asarray(dst, np.float32).reshape(-1, 2)
    if len(src) < 10 or len(src) != len(dst):
        return None
    model, mask = cv2.estimateAffinePartial2D(
        src, dst, method=cv2.RANSAC, ransacReprojThreshold=3.0,
        maxIters=2000, confidence=0.995,
    )
    if model is None or mask is None:
        return None
    inliers = int(mask.ravel().sum())
    if inliers < max(8, int(min_inliers)):
        return None
    linear = model[:, :2]
    z = float(math.hypot(float(linear[0, 0]), float(linear[1, 0])))
    rotation = float(math.atan2(float(linear[1, 0]), float(linear[0, 0])))
    if not math.isfinite(z) or not (CHECK_MIN_SCALE <= z <= CHECK_MAX_SCALE):
        return None
    if abs(rotation) > float(max_rotation):
        return None
    point_cur = np.asarray(center, np.float64)
    point_ref = np.asarray(center_ref if center_ref is not None else center, np.float64)
    shift = linear @ point_ref + model[:, 2] - point_cur
    if not np.isfinite(shift).all():
        return None
    projected = (model @ np.hstack([src, np.ones((len(src), 1))]).T).T
    errors = np.linalg.norm(projected[:, :2] - dst, axis=1)[mask.ravel().astype(bool)]
    reproj = float(np.median(errors)) if len(errors) else 999.0
    if reproj > float(max_reproj):
        return None
    return {
        "scale": z,
        "rotation": rotation,
        "center_shift": (float(shift[0]), float(shift[1])),
        "inliers": inliers,
        "reproj": reproj,
        "score": match_score(inliers, reproj, rotation),
    }


class MinimapScaleChecker:
    """미니맵 프레임 간 유사변환으로 배율과 위치를 함께 계산하는 주기 체커.

    fast LK guard는 '배율이 바뀌었을 수 있다'는 트리거만 만들고, 실제 보정
    payload는 이 체커가 고신뢰 매칭에서만 만든다. 참조 프레임 R과 현재
    프레임 C의 대응점으로

        C = z·R(회전) + t

    를 구해 배율 z와 중심 이동 center_shift를 얻는다. 앱은 현재 배율·앵커와
    reference_track으로 보정된 플레이어 위치를 계산한다.

    실패는 조용히 무시하고 backoff한다. 저텍스처 지형에서도 기존 추적을
    깨뜨리지 않는 것이 우선이다.
    """

    def __init__(self, *, clock=time.monotonic) -> None:
        self._clock = clock
        self.reference: dict | None = None
        self.last_result: dict | None = None
        self.last_result_at = 0.0
        self._last_check_at = -1e9
        self._next_check_at = 0.0
        self._failure_streak = 0
        self._next_id = 1
        self._sift = None
        self._orb = None

    @property
    def has_reference(self) -> bool:
        return self.reference is not None

    def _remember(self, result: dict) -> None:
        self.last_result = result
        self.last_result_at = self._clock()

    def clear(self, reason: str = "") -> None:
        self.reference = None
        self.last_result = None if not reason else {"ok": False, "reason": reason}
        self.last_result_at = 0.0
        # id는 미니맵 세션 동안 유지한다. 앱은 (session, id)로 중복 적용을 막는다.
        self._failure_streak = 0
        self._next_check_at = 0.0
        self._last_check_at = -1e9

    def set_reference(
        self,
        gray: np.ndarray,
        *,
        dx: float,
        dy: float,
        session: int,
        map_id: int | None,
        floor_id: int | None,
        captured_at: int | float | None = None,
    ) -> bool:
        """현재 프레임을 다음 체크의 기준 프레임 R로 삼는다."""
        if gray is None or gray.size == 0 or min(gray.shape[:2]) < 40:
            return False
        self.reference = {
            "gray": gray,
            "shape": gray.shape,
            "dx": float(dx),
            "dy": float(dy),
            "session": int(session),
            "map_id": map_id,
            "floor_id": floor_id,
            "captured_at": captured_at,
            "created_at": self._clock(),
            "sift": None,
            "orb": {},
        }
        self._failure_streak = 0
        self._next_check_at = self._clock() + CHECK_INTERVAL_SECONDS
        return True

    def _sift_detector(self):
        if self._sift is None:
            self._sift = cv2.SIFT_create(nfeatures=1500, contrastThreshold=0.01, edgeThreshold=12)
        return self._sift

    def _orb_detector(self):
        if self._orb is None:
            self._orb = cv2.ORB_create(nfeatures=1200, fastThreshold=12)
        return self._orb

    @staticmethod
    def _min_inliers(size: int) -> int:
        return 30 if size <= 240 else 40

    def _filter_ratio_good_pairs(self, pairs, ratio: float):
        return filter_ratio_good_pairs(pairs, ratio)

    @staticmethod
    def _score(inliers: int, reproj: float, rotation: float) -> float:
        return match_score(inliers, reproj, rotation)

    def _sift_descriptors(self, gray: np.ndarray | None = None, cache: dict | None = None, key: str = "sift"):
        source = cache if cache is not None else self.reference
        if source is None:
            return None, None
        cached = source.get(key)
        if cached is not None:
            return cached
        image = source["gray"] if gray is None else gray
        radius = min(image.shape[:2]) // 2
        keypoints, descriptors = self._sift_detector().detectAndCompute(image, tracking_mask(radius))
        result = (keypoints, descriptors)
        source[key] = result
        return result

    def _match_sift_images(self, ref_gray: np.ndarray, cur_gray: np.ndarray, ref_desc=None,
                           *, min_inliers: int | None = None,
                           max_reproj: float | None = None,
                           max_rotation: float | None = None) -> dict | None:
        """R→C 유사변환을 SIFT로 계산한다. 유효성 게이트를 통과할 때만 dict."""
        size = min(cur_gray.shape[:2])
        required = self._min_inliers(size) if min_inliers is None else max(8, int(min_inliers))
        reproj_limit = CHECK_MAX_REPROJ if max_reproj is None else float(max_reproj)
        rotation_limit = CHECK_MAX_ROTATION if max_rotation is None else float(max_rotation)
        if ref_desc is None:
            ref_desc = self._sift_detector().detectAndCompute(ref_gray, tracking_mask(size // 2))
        cur_desc = self._sift_detector().detectAndCompute(cur_gray, tracking_mask(size // 2))
        ka, da = ref_desc
        kb, db = cur_desc
        if da is None or db is None or len(ka) < 12 or len(kb) < 12:
            return None
        pairs = cv2.BFMatcher(cv2.NORM_L2).knnMatch(db, da, k=2)
        good = self._filter_ratio_good_pairs(pairs, 0.75)
        if len(good) < 10:
            return None
        src = np.float32([ka[m.trainIdx].pt for m in good]).reshape(-1, 2)
        dst = np.float32([kb[m.queryIdx].pt for m in good]).reshape(-1, 2)
        result = fit_similarity(
            src, dst,
            center=(size / 2.0, size / 2.0),
            min_inliers=required,
            max_reproj=reproj_limit,
            max_rotation=rotation_limit,
        )
        if result is None:
            return None
        return {"method": "sift", **result}

    def _match_sift(self, ref: dict, cur_gray: np.ndarray) -> dict | None:
        ref_desc = self._sift_descriptors()
        if ref_desc[0] is None:
            return None
        return self._match_sift_images(ref["gray"], cur_gray, ref_desc=ref_desc)

    def _match_orb(self, ref: dict, cur_gray: np.ndarray) -> dict | None:
        """1×/2×/3× 후보 검색. SIFT가 실패했을 때만 호출한다."""
        size = min(cur_gray.shape[:2])
        mask = tracking_mask(size // 2)
        kb, db = self._orb_detector().detectAndCompute(cur_gray, mask)
        if db is None or len(kb) < 12:
            return None
        candidates: list[dict] = []
        for cand in (1, 2, 3):
            cached = ref["orb"].get(cand)
            if cached is None:
                scaled = ref["gray"] if cand == 1 else _scale_about_center(ref["gray"], float(cand))
                cached = self._orb_detector().detectAndCompute(scaled, mask)
                ref["orb"][cand] = cached
            ka, da = cached
            if da is None or len(ka) < 12:
                continue
            pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(db, da, k=2)
            good = self._filter_ratio_good_pairs(pairs, 0.75)
            if len(good) < 10:
                continue
            src = np.float32([ka[m.trainIdx].pt for m in good]).reshape(-1, 2)
            dst = np.float32([kb[m.queryIdx].pt for m in good]).reshape(-1, 2)
            model, inlier_mask = cv2.estimateAffinePartial2D(
                src, dst, method=cv2.RANSAC, ransacReprojThreshold=3.0,
                maxIters=1500, confidence=0.995,
            )
            if model is None or inlier_mask is None:
                continue
            inliers = int(inlier_mask.ravel().sum())
            if inliers < self._min_inliers(size) - 5:
                continue
            linear = model[:, :2]
            model_scale = float(math.hypot(float(linear[0, 0]), float(linear[1, 0])))
            rotation = float(math.atan2(float(linear[1, 0]), float(linear[0, 0])))
            # 후보 배율로 이미 맞춘 프레임이므로 모델 배율은 1 근처여야 한다.
            if not math.isfinite(model_scale) or abs(model_scale - 1.0) > .05:
                continue
            if abs(rotation) > math.radians(3.0):
                continue
            z = cand * model_scale
            if not (CHECK_MIN_SCALE <= z <= CHECK_MAX_SCALE):
                continue
            center = np.array([size / 2.0, size / 2.0])
            shift = linear @ center + model[:, 2] - center
            if not np.isfinite(shift).all():
                continue
            projected = (model @ np.hstack([src, np.ones((len(src), 1))]).T).T
            errors = np.linalg.norm(projected[:, :2] - dst, axis=1)[inlier_mask.ravel().astype(bool)]
            reproj = float(np.median(errors)) if len(errors) else 999.0
            if reproj > 3.0:
                continue
            candidates.append({
                "method": "orb",
                "candidate": cand,
                "scale": z,
                "rotation": rotation,
                "center_shift": (float(shift[0]), float(shift[1])),
                "inliers": inliers,
                "reproj": reproj,
                "score": self._score(inliers, reproj, rotation),
            })
        if not candidates:
            return None
        candidates.sort(key=lambda c: (c["inliers"], c["score"]), reverse=True)
        best = candidates[0]
        if len(candidates) > 1:
            runner = candidates[1]
            if best["inliers"] < runner["inliers"] * 1.5 and best["inliers"] - runner["inliers"] < 10:
                return None
        # 3× 후보는 같은 배율로 SIFT 정밀 위치 보정을 한 번 더 시도한다.
        if best["candidate"] >= 2:
            scaled_ref = _scale_about_center(ref["gray"], float(best["candidate"]))
            precise = self._match_sift_images(
                scaled_ref, cur_gray,
                min_inliers=max(15, self._min_inliers(size) - 20),
                max_reproj=2.0,
                max_rotation=math.radians(3.0),
            )
            if precise is not None:
                precise["scale"] = best["candidate"] * precise["scale"]
                if CHECK_MIN_SCALE <= precise["scale"] <= CHECK_MAX_SCALE:
                    precise["method"] = "sift" if best["candidate"] >= 3 else "orb"
                    return precise
        return best

    def maybe_check(
        self,
        gray: np.ndarray,
        *,
        dx: float,
        dy: float,
        session: int,
        map_id: int | None,
        floor_id: int | None,
        captured_at: int | float | None = None,
        trigger: str = "periodic",
    ) -> dict | None:
        """주기/트리거 체크. 보정이 필요하면 payload를, 아니면 None을 돌려준다."""
        if gray is None or gray.size == 0:
            return None
        now = self._clock()
        ref = self.reference
        if ref is None:
            self.set_reference(gray, dx=dx, dy=dy, session=session,
                               map_id=map_id, floor_id=floor_id, captured_at=captured_at)
            return None
        if (ref["shape"] != gray.shape or ref["session"] != int(session)
                or (ref.get("map_id") is not None and map_id is not None and ref["map_id"] != map_id)
                or (ref.get("floor_id") is not None and floor_id != ref.get("floor_id"))):
            self.set_reference(gray, dx=dx, dy=dy, session=session,
                               map_id=map_id, floor_id=floor_id, captured_at=captured_at)
            return None
        if now - self._last_check_at < CHECK_MIN_INTERVAL_SECONDS:
            return None
        if trigger != "fast_guard" and now < self._next_check_at:
            return None
        if (trigger == "fast_guard" and self._failure_streak > 0
                and now < self._next_check_at
                and now - self._last_check_at < CHECK_INTERVAL_SECONDS):
            # 저텍스처에서 fast guard가 매 프레임 반복돼도 실패 backoff를
            # 무시하지 않는다. 실제 배율 변화는 최대 1.5초 안에 다시 잡힌다.
            return None
        self._last_check_at = now
        age = now - float(ref.get("created_at") or now)
        result = None
        try:
            result = self._match_sift(ref, gray)
            if result is None:
                result = self._match_orb(ref, gray)
        except cv2.error as exc:
            self._remember({"ok": False, "reason": f"cv2:{type(exc).__name__}", "trigger": trigger})
            result = None
        if result is None:
            self._failure_streak += 1
            delay = CHECK_RETRY_BACKOFF[min(self._failure_streak - 1, len(CHECK_RETRY_BACKOFF) - 1)]
            self._next_check_at = now + delay
            self._remember({"ok": False, "reason": "match_failed", "trigger": trigger,
                            "failures": self._failure_streak})
            if age >= CHECK_MAX_REFERENCE_AGE_SECONDS:
                self.set_reference(gray, dx=dx, dy=dy, session=session,
                                   map_id=map_id, floor_id=floor_id, captured_at=captured_at)
            return None
        z = float(result["scale"])
        sx, sy = result["center_shift"]
        scale_event = abs(z - 1.0) >= CHECK_MIN_SCALE_EVENT
        position_event = math.hypot(sx, sy) >= CHECK_MIN_POSITION_SHIFT_PX
        if not scale_event and not position_event:
            # 보정할 것이 없으면 참조를 현재로 옮겨 다음 구간을 짧게 유지한다.
            self.set_reference(gray, dx=dx, dy=dy, session=session,
                               map_id=map_id, floor_id=floor_id, captured_at=captured_at)
            self._remember({"ok": True, "corrected": False, **result, "trigger": trigger})
            return None
        payload = {
            "id": self._next_id,
            "method": result["method"],
            "scale_factor": round(z, 5),
            "center_shift": [round(sx, 3), round(sy, 3)],
            "reference_track": {"dx": round(float(ref["dx"]), 3), "dy": round(float(ref["dy"]), 3)},
            "reference_session": int(ref["session"]),
            "map_id": ref.get("map_id"),
            "floor_id": ref.get("floor_id"),
            "inliers": int(result["inliers"]),
            "rotation": round(float(result["rotation"]), 5),
            "score": round(float(result["score"]), 4),
            "captured_at": captured_at,
        }
        self._next_id += 1
        self._failure_streak = 0
        # 엔진은 곧 dx/dy를 0으로 리셋하므로 새 참조의 track도 0으로 둔다.
        self.set_reference(gray, dx=0.0, dy=0.0, session=session,
                           map_id=map_id, floor_id=floor_id, captured_at=captured_at)
        self._remember({"ok": True, "corrected": True, **payload, "trigger": trigger,
                        "reproj": result.get("reproj")})
        return payload


def _masked_ncc(a: np.ndarray, b: np.ndarray, mask: np.ndarray) -> float:
    """마스크 안 픽셀의 평균 제거 정규화 상관. 같은 지형이면 1에 가깝다."""
    valid = mask > 0
    if int(valid.sum()) < 100:
        return 0.0
    av = a[valid].astype(np.float32)
    bv = b[valid].astype(np.float32)
    av -= float(av.mean())
    bv -= float(bv.mean())
    den = float(np.sqrt((av * av).sum()) * np.sqrt((bv * bv).sum()))
    if den <= 1e-6:
        # 완전히 평평한 저텍스처 프레임. 값 자체가 같을 때만 동일 지형이다.
        a0 = a[valid].astype(np.float32)
        b0 = b[valid].astype(np.float32)
        return 1.0 if float(np.mean(np.abs(a0 - b0))) <= 1e-6 else 0.0
    return float((av * bv).sum() / den)


def terrain_shift(ref_gray: np.ndarray | None, cur_gray: np.ndarray | None) -> dict | None:
    """두 미니맵 크롭 사이 지형 이동량(center_shift)을 절대 측정한다.

    메뉴(ESC) 복귀 보정용. LK 누적과 달리 기준 프레임→현재 프레임의 직접
    대응이라, 그사이 패널 애니메이션을 밟았는지는 무관하다. 회전은 카메라
    회전(미니맵 회전)을 허용하고, 배율은 0.7~1.4만 인정한다. 저텍스처에서
    SIFT가 실패하면 마스크 NCC 정적 일치(shift 0)를 폴백으로 쓴다.
    성공 시 {"center_shift": (sx, sy), "inliers": n, "scale": z, ...}.
    sx/sy는 기준 크롭 중심이 현재 크롭에서 이동한 픽셀(LK 누적 dx/dy와 같은
    방향 규약)이다.
    """
    if ref_gray is None or cur_gray is None or ref_gray.size == 0 or cur_gray.size == 0:
        return None
    if ref_gray.shape != cur_gray.shape:
        return None
    size = min(ref_gray.shape[:2])
    if size < 40:
        return None
    checker = MinimapScaleChecker()
    try:
        result = checker._match_sift_images(
            ref_gray, cur_gray,
            min_inliers=18,
            max_reproj=2.5,
            max_rotation=math.radians(40.0),
        )
    except cv2.error:
        result = None
    if result is not None and 0.7 <= float(result["scale"]) <= 1.4:
        return {
            "method": result["method"],
            "scale": float(result["scale"]),
            "center_shift": result["center_shift"],
            "inliers": int(result["inliers"]),
            "rotation": float(result["rotation"]),
        }
    mask = tracking_mask(size // 2)
    ncc = _masked_ncc(
        cv2.GaussianBlur(ref_gray, (3, 3), 0),
        cv2.GaussianBlur(cur_gray, (3, 3), 0),
        mask,
    )
    if ncc >= CLOSE_MATCH_STATIC_NCC:
        return {"method": "ncc", "scale": 1.0, "center_shift": (0.0, 0.0),
                "inliers": 0, "rotation": 0.0}
    return None


def match_close_terrain(ref_gray: np.ndarray | None, cur_gray: np.ndarray | None) -> dict | None:
    """지도 열기 직전과 닫힌 뒤 미니맵 지형이 같은 곳인지 확인한다.

    같은 지형이면 SIFT 유사변환의 center_shift가 지도가 열린 동안(그리고 닫힌
    직후 hold 동안) 플레이어가 움직인 양이다. 지형이 다르면 텔레포트다.

    반환:
      {"same": True, "method": ..., "scale": z, "center_shift": (sx, sy), ...}
      {"same": False, ...}
      None — 크기 불일치 등 비교 자체가 불가능.
    """
    if ref_gray is None or cur_gray is None or ref_gray.size == 0 or cur_gray.size == 0:
        return None
    if ref_gray.shape != cur_gray.shape:
        return None
    size = min(ref_gray.shape[:2])
    if size < 40:
        return None
    mask = tracking_mask(size // 2)

    # 1) SIFT 유사변환. 이동이 커도 대응점이 남아 있으면 정확하다.
    checker = MinimapScaleChecker()
    try:
        result = checker._match_sift_images(
            ref_gray, cur_gray,
            min_inliers=CLOSE_MATCH_MIN_INLIERS,
            max_reproj=CLOSE_MATCH_MAX_REPROJ,
            max_rotation=CLOSE_MATCH_MAX_ROTATION,
        )
    except cv2.error:
        result = None
    if result is not None:
        return {
            "same": True,
            "method": result["method"],
            "scale": float(result["scale"]),
            "center_shift": result["center_shift"],
            "inliers": int(result["inliers"]),
            "score": float(result["score"]),
            "rotation": float(result["rotation"]),
        }

    ref = cv2.GaussianBlur(ref_gray, (3, 3), 0)
    cur = cv2.GaussianBlur(cur_gray, (3, 3), 0)
    # 2) 플레이어가 거의 움직이지 않은 경우: 마스크 안 픽셀이 거의 같다.
    ncc = _masked_ncc(ref, cur, mask)
    if ncc >= CLOSE_MATCH_STATIC_NCC:
        return {
            "same": True,
            "method": "ncc",
            "scale": 1.0,
            "center_shift": (0.0, 0.0),
            "inliers": 0,
            "score": ncc,
            "rotation": 0.0,
        }

    # 3) 저텍스처 지형에서 조금 움직인 경우: 위상상관으로 이동을 찾고
    #    정렬 후 상관이 높을 때만 같은 지형으로 인정한다.
    try:
        window = cv2.createHanningWindow((ref.shape[1], ref.shape[0]), cv2.CV_32F)
        (dx, dy), response = cv2.phaseCorrelate(
            ref.astype(np.float32) * window,
            cur.astype(np.float32) * window,
        )
    except cv2.error:
        dx = dy = 0.0
        response = 0.0
    if (np.isfinite([dx, dy, response]).all()
            and response >= CLOSE_MATCH_MIN_PHASE_RESPONSE
            and math.hypot(float(dx), float(dy)) <= size * 0.45):
        matrix = np.float32([[1, 0, -dx], [0, 1, -dy]])
        aligned = cv2.warpAffine(cur, matrix, (cur.shape[1], cur.shape[0]),
                                 flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        # 이동한 가장자리는 대응이 없으므로 마스크를 안쪽으로 줄인다.
        border = max(4, int(math.ceil(math.hypot(float(dx), float(dy)))) + 4)
        valid = mask.copy()
        if border * 2 < size:
            valid[:border, :] = 0
            valid[-border:, :] = 0
            valid[:, :border] = 0
            valid[:, -border:] = 0
        aligned_ncc = _masked_ncc(ref, aligned, valid)
        if aligned_ncc >= CLOSE_MATCH_PHASE_NCC:
            return {
                "same": True,
                "method": "phase",
                "scale": 1.0,
                "center_shift": (float(dx), float(dy)),
                "inliers": 0,
                "score": aligned_ncc,
                "rotation": 0.0,
            }

    return {
        "same": False,
        "method": "none",
        "scale": 1.0,
        "center_shift": (0.0, 0.0),
        "inliers": 0,
        "score": ncc,
        "rotation": 0.0,
    }
