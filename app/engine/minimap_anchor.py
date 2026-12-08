"""미니맵 지형을 atlas에 직접 매칭해 절대 앵커를 찾는다.

상대 추적(`MinimapTracker`)과 동적 보정(`MinimapScaleChecker`)은 "얼마나
움직였는지"만 안다. 그래서 앵커가 아예 없거나, 텔레포트/지도 변경처럼 누적
이동량으로 설명할 수 없는 이동이 생기면 마커를 표시할 수 없다. 이 모듈은
미니맵 크롭을 기존 atlas 인덱스에 직접 SIFT 매칭해 절대 atlas 좌표를 얻는다.

용도:
- 앵커 없음: 부트스트랩(두 번 연속 일치한 결과만 채택).
- 앵커 있음: 10초 주기 절대 재앵커(지도/층 변경·큰 누적 오차 복구).
- 배율 변화 없는 위치 drift: 체커의 상대 SIFT 결과와 교차 검증할 단발 후보.

1×에서만 동작한다. 2×/3×는 미니맵이 좁은 지형만 담아 atlas 특징점이
부족하므로(실측 2× 12 inliers, 3× 실패) 기존 상대 보정에 맡긴다. 1× 판정은
관측 배율과 1920px 기준 1× 배율(0.833)의 비율로 한다. UI 배율 때문에 1×가
0.72~1.3배 범위를 벗어나면 부트스트랩하지 않는다.
"""
from __future__ import annotations

import math
import time

import cv2
import numpy as np

from minimap_tracker import tracking_mask

# 1920px 캡처에서 관측한 1× 미니맵 배율(atlas px / capture px).
MINIMAP_1X_SCALE_1920 = 0.833
# 관측 배율 / 기대 1× 배율 허용 범위. 2×는 0.5, 3×는 0.333이라 걸러진다.
ANCHOR_SCALE_RATIO_MIN = 0.72
ANCHOR_SCALE_RATIO_MAX = 1.3
ANCHOR_MIN_INLIERS = 32
ANCHOR_MIN_SCORE = 0.55
ANCHOR_MAX_ROTATION = math.radians(2.0)
ANCHOR_CONFIRM_CENTER_PX = 8.0
ANCHOR_CONFIRM_SCALE_RATIO = 0.02
ANCHOR_CONFIRM_DELAY_SECONDS = 0.6
ANCHOR_BOOTSTRAP_INTERVAL = 3.0
ANCHOR_REANCHOR_INTERVAL = 10.0
ANCHOR_WRONG_ZOOM_RETRY = 8.0
ANCHOR_MISS_BACKOFF = (3.0, 6.0, 12.0, 20.0)


class MinimapAnchorFinder:
    """atlas 절대 매칭 스케줄러. 모든 CV 호출은 엔진 워커 스레드에서 일어난다."""

    def __init__(
        self,
        matcher=None,
        *,
        clock=time.monotonic,
        bootstrap_interval: float = ANCHOR_BOOTSTRAP_INTERVAL,
        reanchor_interval: float = ANCHOR_REANCHOR_INTERVAL,
        confirm_delay: float = ANCHOR_CONFIRM_DELAY_SECONDS,
    ) -> None:
        self.matcher = matcher
        self._clock = clock
        self.bootstrap_interval = max(.1, float(bootstrap_interval))
        self.reanchor_interval = max(1.0, float(reanchor_interval))
        self.confirm_delay = max(0.0, float(confirm_delay))
        self.anchored = False
        self.enabled = True
        self._pending: dict | None = None
        self._next_attempt_at = 0.0
        self._miss_streak = 0
        self.last_result: dict | None = None
        self.last_result_at = 0.0

    def set_matcher(self, matcher) -> None:
        self.matcher = matcher

    def set_enabled(self, enabled: bool) -> None:
        """앱의 동적 보정/자동 앵커 설정. 꺼져 있으면 atlas 매칭을 하지 않는다."""
        enabled = bool(enabled)
        if enabled == self.enabled:
            return
        self.enabled = enabled
        self._pending = None
        self._miss_streak = 0
        self._next_attempt_at = 0.0 if enabled else float("inf")

    def set_anchored(self, anchored: bool) -> None:
        """앱이 앵커를 가지고 있는지 알려 준다.

        앵커가 사라지면(앱 재시작·추적 끊김) 다음 프레임부터 부트스트랩을
        다시 시도할 수 있게 예약을 앞당긴다.
        """
        anchored = bool(anchored)
        if anchored != self.anchored:
            self.anchored = anchored
            self._pending = None
            self._miss_streak = 0
            self._next_attempt_at = 0.0 if not anchored else self._clock() + self.reanchor_interval

    def clear(self, reason: str = "") -> None:
        self._pending = None
        self._miss_streak = 0
        self._next_attempt_at = 0.0
        if reason:
            self.last_result = {"ok": False, "reason": reason}
            self.last_result_at = self._clock()

    def note_anchor_applied(self) -> None:
        """큰 지도 보정/절대 앵커가 적용된 직후 불필요한 재확인을 미룬다."""
        self._pending = None
        self._miss_streak = 0
        self._next_attempt_at = self._clock() + self.reanchor_interval

    def _interval(self) -> float:
        return self.reanchor_interval if self.anchored else self.bootstrap_interval

    def _miss_delay(self) -> float:
        if self.anchored:
            return self.reanchor_interval
        i = min(self._miss_streak - 1, len(ANCHOR_MISS_BACKOFF) - 1)
        return ANCHOR_MISS_BACKOFF[max(0, i)]

    @staticmethod
    def _masked_frame(gray: np.ndarray, circle: dict, crop_origin: tuple[float, float]) -> np.ndarray | None:
        """HUD·플레이어 화살표를 지운 BGR 크롭을 만든다.

        AtlasMatcher.match는 BGR 프레임을 받으므로 그레이스케일을 3채널로
        늘린다. 마스크는 상대 추적과 같은 `tracking_mask`를 써서 페이몬/별/
        퀘스트/눔버 아이콘과 중앙 화살표를 제외한다.
        """
        if gray is None or gray.size == 0:
            return None
        radius = int(round(float(circle.get("radius") or 0)))
        if radius < 24:
            return None
        cx = float(circle.get("x") or 0) - float(crop_origin[0])
        cy = float(circle.get("y") or 0) - float(crop_origin[1])
        size = gray.shape[0]
        mask = np.zeros((size, size), np.uint8)
        base = tracking_mask(radius)
        bx = int(round(cx - radius))
        by = int(round(cy - radius))
        # 크롭이 화면 가장자리에서 잘려도 겹치는 부분만 복사한다.
        sx0, sy0 = max(0, -bx), max(0, -by)
        dx0, dy0 = max(0, bx), max(0, by)
        w = min(base.shape[1] - sx0, size - dx0)
        h = min(base.shape[0] - sy0, size - dy0)
        if w > 0 and h > 0:
            mask[dy0:dy0 + h, dx0:dx0 + w] = base[sy0:sy0 + h, sx0:sx0 + w]
        masked = gray.copy()
        masked[mask == 0] = 0
        return cv2.cvtColor(masked, cv2.COLOR_GRAY2BGR)

    @staticmethod
    def _restore_matcher_state(matcher, saved: dict) -> None:
        for name, value in saved.items():
            try:
                setattr(matcher, name, value)
            except Exception:
                pass

    def match_once(
        self,
        gray: np.ndarray | None,
        *,
        circle: dict,
        crop_origin: tuple[float, float],
        capture_width: float,
        captured_at: int | float | None = None,
        kind: str = "scheduled",
    ) -> dict | None:
        """지금 한 번 절대 매칭한다. 스케줄/대기 상태는 건드리지 않는다."""
        if not self.enabled:
            self.last_result = {"ok": False, "reason": "disabled"}
            self.last_result_at = self._clock()
            return None
        if self.matcher is None:
            self.last_result = {"ok": False, "reason": "no_matcher"}
            self.last_result_at = self._clock()
            return None
        frame = self._masked_frame(gray, circle, crop_origin)
        if frame is None:
            self.last_result = {"ok": False, "reason": "no_frame"}
            self.last_result_at = self._clock()
            return None
        if not (math.isfinite(float(capture_width)) and float(capture_width) > 0):
            self.last_result = {"ok": False, "reason": "bad_capture_width"}
            self.last_result_at = self._clock()
            return None
        # 큰 지도 매처의 상태(로컬 인덱스·flow·epoch)를 미니맵 매칭이 덮어쓰지
        # 않게 저장/복원한다. 실패 경로의 reset()까지 되돌린다.
        names = ("_flow", "_local", "_last_anchor", "_epoch", "prev_affine",
                 "prev_atlas_center", "last_flow_failure", "last_anchor_failure")
        saved = {name: getattr(self.matcher, name, None) for name in names}
        # 직전 큰 지도 화면의 로컬 인덱스는 텔레포트 후 낡은 위치를 가리킬 수
        # 있다. 절대 앵커는 전역 인덱스로 찾아 잘못된 로컬 일치를 피한다.
        try:
            self.matcher._local = None
        except Exception:
            pass
        started = time.perf_counter()
        try:
            result = self.matcher.match(frame, exclusions=(), surface_only=False, now=self._clock())
        except Exception as exc:
            self.last_result = {"ok": False, "reason": f"error:{type(exc).__name__}"}
            self.last_result_at = self._clock()
            return None
        finally:
            self._restore_matcher_state(self.matcher, saved)
        elapsed_ms = (time.perf_counter() - started) * 1000
        if result is None:
            self.last_result = {"ok": False, "reason": "no_match", "ms": round(elapsed_ms, 1)}
            self.last_result_at = self._clock()
            return None

        map_id = result.get("map_id")
        floor_id = result.get("floor_id")
        if not isinstance(map_id, int) or isinstance(map_id, bool) or map_id <= 0:
            self.last_result = {"ok": False, "reason": "no_map", "ms": round(elapsed_ms, 1)}
            self.last_result_at = self._clock()
            return None
        if floor_id is not None and (
            not isinstance(floor_id, int) or isinstance(floor_id, bool) or floor_id <= 0
        ):
            floor_id = None
        if result.get("layer_known") is False:
            self.last_result = {"ok": False, "reason": "layer_unknown", "ms": round(elapsed_ms, 1)}
            self.last_result_at = self._clock()
            return None

        center = result.get("center_atlas")
        if not isinstance(center, (list, tuple)) or len(center) != 2:
            self.last_result = {"ok": False, "reason": "bad_center", "ms": round(elapsed_ms, 1)}
            self.last_result_at = self._clock()
            return None
        x, y = float(center[0]), float(center[1])
        zoom = float(result.get("zoom") or 0.0)
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(zoom) and zoom > 0):
            self.last_result = {"ok": False, "reason": "bad_pose", "ms": round(elapsed_ms, 1)}
            self.last_result_at = self._clock()
            return None
        scale = 1.0 / zoom
        expected_1x = MINIMAP_1X_SCALE_1920 * 1920.0 / float(capture_width)
        ratio = scale / expected_1x if expected_1x > 0 else 0.0
        if not (ANCHOR_SCALE_RATIO_MIN <= ratio <= ANCHOR_SCALE_RATIO_MAX):
            self.last_result = {
                "ok": False, "reason": "wrong_zoom", "ms": round(elapsed_ms, 1),
                "scale": round(scale, 5), "ratio": round(ratio, 3),
            }
            self.last_result_at = self._clock()
            return None
        inliers = int(result.get("inliers") or 0)
        score = float(result.get("ratio") or 0.0)
        affine = result.get("affine") or (1, 0, 0, 0, 1, 0)
        try:
            rotation = math.atan2(float(affine[3]), float(affine[0]))
        except (IndexError, TypeError, ValueError):
            rotation = 0.0
        if inliers < ANCHOR_MIN_INLIERS:
            self.last_result = {
                "ok": False, "reason": "low_inliers", "ms": round(elapsed_ms, 1),
                "inliers": inliers, "scale": round(scale, 5),
            }
            self.last_result_at = self._clock()
            return None
        if not math.isfinite(score) or score < ANCHOR_MIN_SCORE:
            self.last_result = {"ok": False, "reason": "low_score", "ms": round(elapsed_ms, 1),
                                "score": round(score, 4)}
            self.last_result_at = self._clock()
            return None
        if not math.isfinite(rotation) or abs(rotation) > ANCHOR_MAX_ROTATION:
            self.last_result = {"ok": False, "reason": "bad_rotation", "ms": round(elapsed_ms, 1),
                                "rotation": round(rotation, 5)}
            self.last_result_at = self._clock()
            return None

        candidate = {
            "method": "sift",
            "kind": kind,
            "map_id": int(map_id),
            "floor_id": floor_id,
            "x": round(x, 3),
            "y": round(y, 3),
            "scale": round(scale, 5),
            "inliers": inliers,
            "score": round(score, 4),
            "rotation": round(rotation, 5),
            "stable": False,
            "captured_at": captured_at,
            "ms": round(elapsed_ms, 1),
        }
        self.last_result = {"ok": True, **candidate}
        self.last_result_at = self._clock()
        return candidate

    def find_now(
        self,
        gray: np.ndarray | None,
        *,
        circle: dict,
        crop_origin: tuple[float, float],
        capture_width: float,
        captured_at: int | float | None = None,
    ) -> dict | None:
        """배율 변화 없는 위치 보정용 단발 후보. 스케줄은 바꾸지 않는다."""
        return self.match_once(
            gray, circle=circle, crop_origin=crop_origin,
            capture_width=capture_width, captured_at=captured_at, kind="drift",
        )

    @staticmethod
    def _consistent(a: dict, b: dict) -> bool:
        if a["map_id"] != b["map_id"] or (a["floor_id"] or None) != (b["floor_id"] or None):
            return False
        if math.hypot(float(a["x"]) - float(b["x"]), float(a["y"]) - float(b["y"])) > ANCHOR_CONFIRM_CENTER_PX:
            return False
        if a["scale"] <= 0 or b["scale"] <= 0:
            return False
        return abs(float(b["scale"]) / float(a["scale"]) - 1.0) <= ANCHOR_CONFIRM_SCALE_RATIO

    def maybe_find(
        self,
        gray: np.ndarray | None,
        *,
        circle: dict,
        crop_origin: tuple[float, float],
        capture_width: float,
        captured_at: int | float | None = None,
        allow: bool = True,
    ) -> dict | None:
        """스케줄에 따라 부트스트랩/재앵커를 시도한다.

        첫 후보는 바로 내보내지 않고 `confirm_delay` 뒤 한 번 더 일치하는지
        확인한다. 두 결과가 map/floor·중심 8 atlas px·배율 2% 안에서 같을 때만
        `stable=True`로 돌려준다.
        """
        if not allow or not self.enabled:
            return None
        now = self._clock()
        if self._pending is not None:
            if now < float(self._pending["confirm_at"]):
                return None
            candidate = self.match_once(
                gray, circle=circle, crop_origin=crop_origin,
                capture_width=capture_width, captured_at=captured_at, kind="scheduled",
            )
            first = self._pending["candidate"]
            self._pending = None
            if candidate is None or not self._consistent(first, candidate):
                reason = "confirm_mismatch" if candidate is not None else "confirm_no_match"
                self._miss_streak += 1
                self._next_attempt_at = now + (
                    (ANCHOR_WRONG_ZOOM_RETRY if not self.anchored else self.reanchor_interval)
                    if (self.last_result or {}).get("reason") == "wrong_zoom"
                    else self._miss_delay()
                )
                self.last_result = {"ok": False, "reason": reason, "first": first,
                                    "second": candidate}
                self.last_result_at = now
                return None
            self._miss_streak = 0
            # 앱이 앵커를 채택하면 곧 anchored=true 명령이 와서 10초로 늘어난다.
            # 채택되지 않았으면 3초 뒤 다시 시도해 복구를 서두른다.
            self._next_attempt_at = now + self._interval()
            payload = {**candidate, "kind": "bootstrap" if not self.anchored else "reanchor",
                       "stable": True}
            self.last_result = {"ok": True, **payload}
            self.last_result_at = now
            return payload
        if now < self._next_attempt_at:
            return None
        candidate = self.match_once(
            gray, circle=circle, crop_origin=crop_origin,
            capture_width=capture_width, captured_at=captured_at, kind="scheduled",
        )
        if candidate is None:
            reason = (self.last_result or {}).get("reason")
            self._miss_streak += 1
            if reason == "wrong_zoom":
                self._next_attempt_at = now + (
                    ANCHOR_WRONG_ZOOM_RETRY if not self.anchored else self.reanchor_interval
                )
            elif reason in ("no_match", "low_inliers", "low_score", "bad_rotation"):
                self._next_attempt_at = now + self._miss_delay()
            else:
                self._next_attempt_at = now + self._interval()
            return None
        self._pending = {"candidate": candidate, "confirm_at": now + self.confirm_delay}
        self.last_result = {"ok": True, "candidate": True, **candidate}
        self.last_result_at = now
        return None
