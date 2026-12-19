"""큰 지도 인식 결과와 미니맵 지형을 비교해 배율·기준 위치를 자동 보정한다.

큰 지도가 플레이어를 중심으로 열린 순간의 프레임과 미니맵 첫 안정 프레임은
같은 월드 위치를 담고 있다. 두 영상의 특징점(SIFT)을 맞춰 미니맵 캡처 px →
큰 지도 캡처 px 변환을 구하면:

- 배율 = (미니맵 px → 큰 지도 px) × (큰 지도 px → atlas px)
- 기준 = 미니맵 원 중심에 대응하는 atlas 좌표

를 얻을 수 있다. 지도 텍스처의 축척은 지상/지하층마다 다를 수 있으므로
배율은 (지도 ID, 층)별로 저장하고, 기준은 플레이어 마커 검출값을
우선하되 일치 검증을 통과한 경우에만 보정한다.

보정은 한 번의 큰 지도 세션에서 실패해도 즉시 포기하지 않는다. 맵 닫힘
직후의 연속 프레임은 거의 같은 화면이라 같은 사유로 반복 실패하기 쉬우므로,
시도는 일정 간격을 두고 재시도 예산 안에서 이뤄진다. 예산을 다 쓰면 기준을
비우고 앱은 (지도 ID, 층)에 저장된 과거 배율로 폴백한다. 게임 미니맵의
확대 상태는 세션마다 바뀔 수 있어 과거 배율이 현재와 다를 수 있으므로,
실패를 줄여 실측 배율이 적용될 확률을 높이는 게 절전 상태 폴백의 오차를
줄는 길이다.
"""
from __future__ import annotations

import math
import time

import cv2
import numpy as np

from minimap_tracker import tracking_mask

_RATIO_TEST = 0.75
_MIN_INLIERS = 14
_MAX_REPROJ = 2.6
_MAX_ROTATION = 0.18  # rad, 약 10.3°. 미니맵은 북쪽 고정이다.
_MIN_SCALE = 0.1
_MAX_SCALE = 8.0
# 미니맵 배율이 큰 지도보다 더 확대되어 있으면(작은 k) 미니맵을 줄여서
# 특징점 밀도를 확보한다. 실제 앱은 보통 k > 1이라 1.0에서 먼저 성공한다.
_MINI_SCALES = (1.0, 0.5, 0.25, 1.5, 2.0, 3.0)
# 게임 미니맵 절대 배율 사다리(1920px 캡처 기준 atlas px / 캡처 px).
# 큰 지도 배율이 바뀌어도 이 사다리에서 현재 배율을 정확히 알맞은 크기로
# 스케일한 뒤 SIFT를 돌리면 대응점이 크게 늘어난다.
_REFERENCE_SCALE_1920 = 0.833
_ZOOM_LEVELS = (1, 2, 3)


def _apply_affine(affine: list[float], x: float, y: float) -> tuple[float, float]:
    a00, a01, tx, a10, a11, ty = affine
    return a00 * x + a01 * y + tx, a10 * x + a11 * y + ty


def _linear_scale(affine: list[float]) -> float:
    """캡처 px → atlas px 등방 배율. 큰 지도 affine의 두 열 길이 평균."""
    a00, a01, _tx, a10, a11, _ty = affine
    return (math.hypot(a00, a10) + math.hypot(a01, a11)) * 0.5


def _prepare(gray: np.ndarray) -> np.ndarray:
    blurred = cv2.GaussianBlur(gray, (3, 3), 0)
    return cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(blurred)


def _fail(reason: str, **extra) -> dict:
    return {"ok": False, "reason": reason, **extra}


class MinimapCalibrator:
    """한 번의 큰 지도 세션에서 미니맵 배율/기준을 보정한다.

    재시도 예산: 실패 프레임마다 기준을 버리지 않고 retry_interval 간격으로
    최대 max_attempts번까지 다시 시도한다. 이 기준으로는 절대 성공할 수 없는
    실패(기준 프레임 해상도·기준 특징점 문제)는 permanent 표시로 즉시 폐기한다.
    """

    def __init__(self, *, max_attempts: int = 8, retry_interval: float = 0.8,
                 clock=time.monotonic) -> None:
        self.reference: dict | None = None
        self.attempts = 0
        self.max_attempts = max(1, int(max_attempts))
        self.retry_interval = max(0.0, float(retry_interval))
        self._clock = clock
        # 마지막 시도 시각(None이면 다음 호출을 즉시 시도한다).
        self._last_attempt_at: float | None = None

    def clear(self) -> None:
        self.reference = None
        self.attempts = 0
        self._last_attempt_at = None

    @property
    def has_reference(self) -> bool:
        return self.reference is not None

    def set_reference(
        self,
        *,
        frame_bgr: np.ndarray,
        affine: list[float],
        zoom: float,
        map_id: int,
        floor_id: int | None,
        player: dict | None,
        panel_rect: dict | None,
        captured_at: int | float | None,
    ) -> bool:
        """큰 지도에서 성공적으로 위치를 인식한 프레임을 보관한다.

        지상(floor_id=None)과 지하층 모두 보관한다. 층 지도는 텍스처 축척이
        지상과 다를 수 있으므로 floor_id를 함께 저장해 결과에 돌려준다.
        """
        if frame_bgr is None or frame_bgr.size == 0:
            return False
        if map_id is None:
            return False
        floor = floor_id if isinstance(floor_id, int) and not isinstance(floor_id, bool) and floor_id > 0 else None
        if not affine or len(affine) != 6 or not all(math.isfinite(float(v)) for v in affine):
            return False
        # 캡처 버퍼 재사용 가능성을 배제하기 위해 한 번만 복사한다.
        self.reference = {
            "frame": frame_bgr.copy(),
            "affine": [float(v) for v in affine],
            "zoom": float(zoom) if zoom else 0.0,
            "map_id": int(map_id),
            "floor_id": floor,
            "player": dict(player) if player else None,
            "panel_rect": dict(panel_rect) if panel_rect else None,
            "captured_at": captured_at,
        }
        # 새 기준은 첫 시도를 즉시 할 수 있게 시도 시각도 초기화한다.
        self.attempts = 0
        self._last_attempt_at = None
        return True

    def calibrate(
        self,
        frame_bgr: np.ndarray,
        circle: dict,
        *,
        dx: float = 0.0,
        dy: float = 0.0,
        max_attempts: int | None = None,
    ) -> dict | None:
        """미니맵 프레임과 보관한 큰 지도 프레임을 맞춘다. 성공하면 1회성.

        시도 간격(retry_interval)이 지나지 않은 호출은 시도하지 않고 None을
        돌려주며 재시도 예수도 쓰지 않는다. 예산을 다 쓰거나 permanent 실패면
        기준을 비운다(이후 앱은 (지도 ID, 층)에 저장된 과거 배율로 폴백한다).
        max_attempts를 주면 이번 호출에 한해 더 짧은 예산을 쓴다(지도 닫힘
        직후 위치 확인처럼 빨리 결론을 내려야 하는 경로).
        """
        limit = self.max_attempts
        if max_attempts is not None:
            limit = max(1, min(limit, int(max_attempts)))
        ref = self.reference
        if ref is None:
            return None
        if frame_bgr is None or frame_bgr.size == 0:
            return None
        now = self._clock()
        if self._last_attempt_at is not None and now - self._last_attempt_at < self.retry_interval:
            # 간격 미달: 이 프레임은 시도 자체를 건너뛴다(호출부는 None을 조용히 무시).
            return None
        self._last_attempt_at = now
        result = None
        try:
            result = self._calibrate(ref, frame_bgr, circle, float(dx), float(dy))
        finally:
            self.attempts += 1
        if result is not None and result.get("ok"):
            # 한 번 성공한 배율은 앱이 즉시 적용한다. 같은 기준으로 다시 맞춰
            # 앵커가 두 번 흔들리지 않도록 기준 프레임을 바로 비운다.
            self.reference = None
        elif result is not None and result.get("permanent"):
            # 이 기준으로는 성공할 수 없는 실패(해상도 변경·기준 특징점 부족 등).
            # 재시도 예산을 낭비하지 않고 바로 기준을 비운다.
            self.reference = None
        elif self.attempts >= limit:
            self.reference = None
        return result

    def _calibrate(self, ref: dict, frame_bgr: np.ndarray, circle: dict, dx: float, dy: float) -> dict:
        frame_h, frame_w = frame_bgr.shape[:2]
        radius = int(round(float(circle.get("radius", 0))))
        cx, cy = int(round(float(circle.get("x", 0)))), int(round(float(circle.get("y", 0))))
        if radius < 32 or not (0 <= cx < frame_w and 0 <= cy < frame_h):
            return _fail("미니맵 원이 유효하지 않음", permanent=True)
        x0, y0 = cx - radius, cy - radius
        x1, y1 = cx + radius, cy + radius
        if x0 < 0 or y0 < 0 or x1 > frame_w or y1 > frame_h:
            return _fail("미니맵 원이 화면 밖으로 잘림", permanent=True)
        mini = frame_bgr[y0:y1, x0:x1]
        if mini.shape[0] != radius * 2 or mini.shape[1] != radius * 2:
            return _fail("미니맵 크롭 크기 불일치", permanent=True)

        big = ref["frame"]
        bh, bw = big.shape[:2]
        if bh != frame_h or bw != frame_w:
            # 해상도가 바뀌면 큰 지도 affine도 다른 캡처 기준이므로 맞출 수 없다.
            return _fail("해상도 변경으로 큰 지도 기준 사용 불가", permanent=True)

        player = ref.get("player")
        b = _linear_scale(ref["affine"])
        if not math.isfinite(b) or b <= 0:
            return _fail("큰 지도 배율이 유효하지 않음", permanent=True)

        # 현재 캡처 폭 기준 1× 배율. 미니맵은 1×/2×/3× 확대 레벨을 가진다.
        reference_1x = _REFERENCE_SCALE_1920 * 1920.0 / max(1.0, float(frame_w))
        ladder_scales = [reference_1x / level for level in _ZOOM_LEVELS]
        mini_scales: list[float] = []
        for value in [*_MINI_SCALES, *(scale / b for scale in ladder_scales)]:
            if not math.isfinite(value) or value <= 0:
                continue
            # 거의 같은 후보를 중복 계산하지 않는다(±2%).
            if any(abs(value / old - 1.0) <= 0.02 for old in mini_scales):
                continue
            mini_scales.append(float(value))

        # 플레이어(없으면 화면 중심) 주변만 잘라서 맞춘다.
        if player:
            try:
                gx, gy = float(player["x"]), float(player["y"])
            except (KeyError, TypeError, ValueError):
                gx, gy = bw / 2.0, bh / 2.0
        else:
            gx, gy = bw / 2.0, bh / 2.0
        wide_half = max(480, min(960, int(round(radius * 3))))
        # 3× 확대 미니맵의 큰 지도상 반경을 기준으로 좁은 크롭을 먼저 시도한다.
        # 넓은 크롭(기존 480~960px)은 미니맵보다 7배 이상 넓은 지형 특징점을
        # 함께 담아 비율 테스트에서 대응점이 묻히기 쉽다. 이동이 큰 프레임은
        # 기존 넓은 크롭으로 폴백해 기존 허용 범위를 유지한다.
        footprint_3x = radius * (reference_1x / 3.0) / b
        tight_half = int(round(max(140.0, min(960.0, footprint_3x * 2.5))))
        crop_halves = [tight_half]
        if tight_half < wide_half - 32:
            crop_halves.append(wide_half)

        mini_gray = _prepare(cv2.cvtColor(mini, cv2.COLOR_BGR2GRAY))
        mini_mask = tracking_mask(radius)

        try:
            sift = cv2.SIFT_create(nfeatures=5000, contrastThreshold=0.008, edgeThreshold=12, sigma=1.6)
        except Exception as exc:  # pragma: no cover - OpenCV without SIFT
            return _fail(f"SIFT 사용 불가: {type(exc).__name__}", permanent=True)
        matcher = cv2.BFMatcher(cv2.NORM_L2)

        def match_crop(half: int) -> tuple[list[dict], list[str], bool]:
            ox = max(0, min(bw - 1, int(round(gx)) - half))
            oy = max(0, min(bh - 1, int(round(gy)) - half))
            ex = min(bw, ox + half * 2)
            ey = min(bh, oy + half * 2)
            ox = max(0, ex - half * 2)
            oy = max(0, ey - half * 2)
            big_gray = _prepare(cv2.cvtColor(big[oy:ey, ox:ex], cv2.COLOR_BGR2GRAY))
            big_mask = np.full(big_gray.shape, 255, np.uint8)
            panel = ref.get("panel_rect")
            if panel:
                try:
                    panel_x = float(panel["x"])
                    panel_w = float(panel["width"])
                    panel_h = float(panel["height"])
                    # 작은 UI 앵커(닫기·톱니)는 상세 패널이 아니다. 실제 오른쪽
                    # 패널일 때만 기준 프레임에서 가린다.
                    if panel_w >= bw * .15 and panel_h >= bh * .5 and panel_x >= bw * .45:
                        px = max(0, int(round(panel_x))) - ox
                        py = max(0, int(round(float(panel["y"])))) - oy
                        pw = max(0, int(round(panel_w)))
                        ph = max(0, int(round(panel_h)))
                        if px < big_mask.shape[1] and py < big_mask.shape[0]:
                            big_mask[max(0, py):min(big_mask.shape[0], py + ph),
                                     max(0, px):min(big_mask.shape[1], px + pw)] = 0
                except (KeyError, TypeError, ValueError):
                    pass
            if player:
                try:
                    pr = max(8.0, float(player.get("radius", bw * 0.0148)) * 2.2)
                    # 3× 확대 미니맵 + 축소된 큰 지도에서는 미니맵이 덮는 지형
                    # 반경이 큰 지도 위에서 플레이어 마커 크기와 비슷해진다.
                    # 2.2× 마커 반경을 그대로 가리면 지형 특징점까지 대부분
                    # 지워지므로(실패 로그: 대응점 0~7), 마커만 덮도록 상한을 둔다.
                    cap = max(10.0, 0.55 * footprint_3x)
                    cv2.circle(
                        big_mask,
                        (int(round(float(player["x"]))) - ox, int(round(float(player["y"]))) - oy),
                        int(round(min(pr, cap))), 0, -1,
                    )
                except (KeyError, TypeError, ValueError):
                    pass
            k_big, d_big = sift.detectAndCompute(big_gray, big_mask)
            if d_big is None or len(k_big) < 30:
                return [], [f"큰 지도 특징점 부족 big={0 if d_big is None else len(k_big)}"], True

            found: list[dict] = []
            problems: list[str] = []
            for mini_scale in mini_scales:
                size = int(round(radius * 2 * mini_scale))
                if size < 48 or size > 1600:
                    continue
                interpolation = cv2.INTER_AREA if mini_scale < 1.0 else cv2.INTER_CUBIC
                mini_i = cv2.resize(mini_gray, (size, size), interpolation=interpolation)
                mask_i = cv2.resize(mini_mask, (size, size), interpolation=cv2.INTER_NEAREST)
                k_mini, d_mini = sift.detectAndCompute(mini_i, mask_i)
                if d_mini is None or len(k_mini) < 12:
                    problems.append(f"ms={mini_scale:.2f}:특징점 부족")
                    continue
                pairs = matcher.knnMatch(d_mini, d_big, k=2)
                good = [a for a, bb in pairs if a.distance < _RATIO_TEST * bb.distance]
                if len(good) < 8:
                    problems.append(f"ms={mini_scale:.2f}:대응점 {len(good)}")
                    continue
                src = np.float32([k_mini[m.queryIdx].pt for m in good]).reshape(-1, 2)
                dst = np.float32([k_big[m.trainIdx].pt for m in good]).reshape(-1, 2)
                model, inlier_mask = cv2.estimateAffinePartial2D(
                    src,
                    dst,
                    method=cv2.RANSAC,
                    ransacReprojThreshold=3.0,
                    maxIters=6000,
                    confidence=0.999,
                )
                if model is None or inlier_mask is None:
                    problems.append(f"ms={mini_scale:.2f}:변환 실패")
                    continue
                inliers = int(inlier_mask.ravel().sum())
                if inliers < _MIN_INLIERS:
                    problems.append(f"ms={mini_scale:.2f}:일치 {inliers}")
                    continue
                determinant = float(model[0, 0]) * float(model[1, 1]) - float(model[0, 1]) * float(model[1, 0])
                if determinant <= 0:
                    problems.append(f"ms={mini_scale:.2f}:반사 변환")
                    continue

                k = float(math.hypot(float(model[0, 0]), float(model[1, 0])) * mini_scale)
                rotation = float(math.atan2(float(model[1, 0]), float(model[0, 0])))
                if not math.isfinite(k) or k <= 0:
                    problems.append(f"ms={mini_scale:.2f}:배율 실패")
                    continue
                if abs(rotation) > _MAX_ROTATION:
                    problems.append(f"ms={mini_scale:.2f}:회전 {math.degrees(rotation):.1f}°")
                    continue
                scale = k * b
                if not (_MIN_SCALE <= scale <= _MAX_SCALE):
                    problems.append(f"ms={mini_scale:.2f}:배율 {scale:.3f}")
                    continue

                center = model @ np.array([size / 2.0, size / 2.0, 1.0], dtype=np.float64)
                # crop 좌표를 원본 캡처 좌표로 되돌린다.
                cbx, cby = float(center[0]) + ox, float(center[1]) + oy
                if not (math.isfinite(cbx) and math.isfinite(cby)):
                    problems.append(f"ms={mini_scale:.2f}:중심 실패")
                    continue
                if player:
                    try:
                        ppx, ppy = float(player["x"]), float(player["y"])
                        # 미니맵 지형이 (dx,dy)만큼 흐르면 플레이어는 반대 방향으로
                        # 움직였다. 큰 지도 기준 프레임의 플레이어 마커 위치에 이
                        # 이동량을 반영해, 지도를 닫은 뒤 조금 걸어도 중심 검증이
                        # 실패하지 않게 한다.
                        expected_px = ppx - dx * k
                        expected_py = ppy - dy * k
                        # 지도가 열려 있는 동안 플레이어는 움직이지 않지만, 닫힌 뒤
                        # 첫 미니맵 프레임까지의 이동은 LK가 놓칠 수 있다. 이 이동은
                        # delta로 드러나므로, 작은 마커 반경 몇 배로 제한하지 않고
                        # 기준 프레임 크기 안에서 허용한다. 지형 일치 품질(대응점·
                        # 재투영·회전·신뢰도)은 아래 게이트가 계속 검사한다.
                        allowed = max(64.0, float(player.get("radius", bw * 0.0148)) * 4.0,
                                      0.4 * min(bw, bh))
                        if math.hypot(cbx - expected_px, cby - expected_py) > allowed:
                            problems.append(
                                f"ms={mini_scale:.2f}:마커 거리 "
                                f"{math.hypot(cbx - expected_px, cby - expected_py):.0f}"
                            )
                            continue
                    except (KeyError, TypeError, ValueError):
                        pass
                else:
                    limit = 0.42 * min(bw, bh)
                    if math.hypot(cbx - bw / 2.0, cby - bh / 2.0) > limit:
                        problems.append(f"ms={mini_scale:.2f}:중심 거리")
                        continue

                projected = (model @ np.hstack([src, np.ones((len(src), 1))]).T).T
                errors = np.linalg.norm(projected[:, :2] - dst, axis=1)[inlier_mask.ravel().astype(bool)]
                error = float(np.median(errors)) if len(errors) else 999.0
                if error > _MAX_REPROJ:
                    problems.append(f"ms={mini_scale:.2f}:오차 {error:.2f}")
                    continue
                confidence = (
                    min(1.0, inliers / 45.0)
                    * max(0.0, 1.0 - error / 3.0)
                    * max(0.0, 1.0 - abs(rotation) / 0.20)
                )
                if confidence < 0.30:
                    problems.append(f"ms={mini_scale:.2f}:신뢰도 {confidence:.2f}")
                    continue

                ax, ay = _apply_affine(ref["affine"], cbx, cby)
                expected = None
                if player:
                    try:
                        ex, ey = _apply_affine(ref["affine"], ppx - dx * k, ppy - dy * k)
                        expected = math.hypot(ax - ex, ay - ey)
                    except (KeyError, TypeError, ValueError):
                        expected = None
                found.append({
                    "ok": True,
                    "scale": scale,
                    "anchor_x": ax,
                    "anchor_y": ay,
                    "inliers": inliers,
                    "score": confidence,
                    "rotation": rotation,
                    "error": error,
                    "delta": expected,
                    "dx": dx,
                    "dy": dy,
                    "map_id": int(ref["map_id"]),
                    "floor_id": ref.get("floor_id"),
                    "mini_scale": mini_scale,
                })
            return found, problems, False

        candidates: list[dict] = []
        reasons: list[str] = []
        for half in crop_halves:
            found, problems, permanent = match_crop(half)
            if permanent and not found:
                return _fail(problems[0], permanent=True)
            if found:
                candidates = found
                break
            reasons = problems

        if not candidates:
            detail = ", ".join(reasons[:4]) if reasons else "대응점 없음"
            return _fail(f"지형 일치 실패 ({detail})")
        best = max(candidates, key=lambda c: (c["score"], c["inliers"], -c["error"]))
        return {
            **best,
            "scale": round(best["scale"], 6),
            "anchor_x": round(best["anchor_x"], 3),
            "anchor_y": round(best["anchor_y"], 3),
            "score": round(best["score"], 4),
            "rotation": round(best["rotation"], 5),
            "error": round(best["error"], 3),
            "delta": round(best["delta"], 3) if best["delta"] is not None else None,
        }
