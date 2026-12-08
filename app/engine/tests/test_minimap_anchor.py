"""atlas 절대 앵커 파인더의 스케줄·검증·매처 상태 격리 테스트."""
import math

import numpy as np

from minimap_anchor import (
    ANCHOR_BOOTSTRAP_INTERVAL,
    ANCHOR_REANCHOR_INTERVAL,
    ANCHOR_WRONG_ZOOM_RETRY,
    MinimapAnchorFinder,
)

GRAY = np.zeros((200, 200), np.uint8)
CIRCLE = {"x": 100.0, "y": 100.0, "radius": 100.0}
ORIGIN = (0, 0)
WIDTH = 1920


def result(*, map_id=2, floor_id=None, x=1000.0, y=2000.0, zoom=1 / .833,
           inliers=50, ratio=.8, rotation=0.0, layer_known=True):
    cos, sin = math.cos(rotation), math.sin(rotation)
    return {
        "map_id": map_id, "floor_id": floor_id, "center_atlas": [x, y],
        "zoom": zoom, "inliers": inliers, "ratio": ratio,
        "affine": [cos, -sin, 0.0, sin, cos, 0.0],
        "rotation": rotation, "layer_known": layer_known, "mode": "sift",
    }


class Clock:
    def __init__(self, now=100.0):
        self.now = now

    def __call__(self):
        return self.now


class FakeMatcher:
    def __init__(self, *results):
        self.results = list(results)
        self.calls = []
        # 큰 지도 매처 상태를 흉내 낸다.
        self._flow = object()
        self._local = object()
        self._last_anchor = 12.0
        self._epoch = 7
        self.prev_affine = object()
        self.prev_atlas_center = (1.0, 2.0)
        self.last_flow_failure = "anchor_expired"
        self.last_anchor_failure = None

    def match(self, frame, exclusions=(), surface_only=False, now=None):
        self.calls.append({"frame": frame, "exclusions": exclusions,
                           "surface_only": surface_only, "now": now})
        item = self.results.pop(0) if self.results else None
        if isinstance(item, Exception):
            raise item
        if item == "reset":
            # AtlasMatcher 실패 경로처럼 상태를 지운 경우도 복원되어야 한다.
            self._flow = None
            self._local = None
            self._epoch += 1
            self.prev_affine = None
            self.prev_atlas_center = None
            return None
        return item


def finder(clock, *results, anchored=False):
    f = MinimapAnchorFinder(FakeMatcher(*results), clock=clock)
    f.set_anchored(anchored)
    return f


def test_match_once_accepts_one_x_and_restores_matcher_state():
    clock = Clock()
    matcher = FakeMatcher(result())
    f = MinimapAnchorFinder(matcher, clock=clock)
    saved = (matcher._flow, matcher._local, matcher._last_anchor,
             matcher._epoch, matcher.prev_affine, matcher.prev_atlas_center)
    candidate = f.find_now(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                           capture_width=WIDTH, captured_at=1)
    assert candidate is not None
    assert candidate["kind"] == "drift"
    assert candidate["stable"] is False
    assert candidate["map_id"] == 2 and candidate["floor_id"] is None
    assert candidate["scale"] == 0.833
    assert len(matcher.calls) == 1
    assert matcher.calls[0]["frame"].shape == (200, 200, 3)
    assert matcher.calls[0]["exclusions"] == ()
    assert (matcher._flow, matcher._local, matcher._last_anchor,
            matcher._epoch, matcher.prev_affine, matcher.prev_atlas_center) == saved


def test_match_once_restores_state_even_when_matcher_resets_on_failure():
    clock = Clock()
    matcher = FakeMatcher("reset")
    f = MinimapAnchorFinder(matcher, clock=clock)
    saved = (matcher._flow, matcher._local, matcher._epoch,
             matcher.prev_affine, matcher.prev_atlas_center)
    assert f.find_now(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                      capture_width=WIDTH) is None
    assert (matcher._flow, matcher._local, matcher._epoch,
            matcher.prev_affine, matcher.prev_atlas_center) == saved
    assert f.last_result["reason"] == "no_match"


def test_scheduled_bootstrap_requires_two_consistent_matches():
    clock = Clock()
    f = finder(clock, result(), result())
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f._pending is not None
    clock.now += .7
    payload = f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                           capture_width=WIDTH)
    assert payload is not None
    assert payload["kind"] == "bootstrap"
    assert payload["stable"] is True
    assert payload["map_id"] == 2
    assert f._next_attempt_at == clock.now + ANCHOR_BOOTSTRAP_INTERVAL


def test_scheduled_reanchor_uses_reanchor_kind_when_app_has_an_anchor():
    clock = Clock()
    f = finder(clock, result(), result(), anchored=True)
    clock.now += ANCHOR_REANCHOR_INTERVAL
    f._next_attempt_at = clock.now
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    clock.now += .7
    payload = f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                           capture_width=WIDTH)
    assert payload is not None and payload["kind"] == "reanchor"


def test_inconsistent_confirmation_is_rejected():
    clock = Clock()
    f = finder(clock, result(x=1000), result(x=1100))
    f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN, capture_width=WIDTH)
    clock.now += .7
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f._pending is None
    assert f.last_result["reason"] == "confirm_mismatch"
    assert f._next_attempt_at > clock.now


def test_wrong_zoom_is_rejected_with_a_longer_backoff():
    clock = Clock()
    # 2× 배율: atlas px / capture px가 1×의 절반이다.
    f = finder(clock, result(zoom=2 / .833))
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f.last_result["reason"] == "wrong_zoom"
    assert f._next_attempt_at == clock.now + ANCHOR_WRONG_ZOOM_RETRY
    assert f._pending is None
    # 앵커가 있으면 2×/3×에서도 재확인은 10초 간격을 유지한다.
    clock2 = Clock()
    f2 = finder(clock2, result(zoom=2 / .833), anchored=True)
    clock2.now += ANCHOR_REANCHOR_INTERVAL
    f2._next_attempt_at = clock2.now
    assert f2.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                         capture_width=WIDTH) is None
    assert f2._next_attempt_at == clock2.now + ANCHOR_REANCHOR_INTERVAL


def test_low_inliers_and_bad_rotation_are_rejected():
    clock = Clock()
    f = finder(clock, result(inliers=8), result(inliers=50, rotation=math.radians(5)))
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f.last_result["reason"] == "low_inliers"
    clock.now += 3.0
    f._next_attempt_at = clock.now
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f.last_result["reason"] == "bad_rotation"


def test_missing_map_is_rejected():
    clock = Clock()
    f = finder(clock, result(map_id=None))
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f.last_result["reason"] == "no_map"


def test_drift_candidate_does_not_change_the_scheduled_check():
    clock = Clock()
    f = finder(clock, result())
    f._next_attempt_at = clock.now + 10.0
    before = f._next_attempt_at
    candidate = f.find_now(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                           capture_width=WIDTH)
    assert candidate is not None
    assert f._next_attempt_at == before


def test_disabled_finder_does_not_run_atlas_matching():
    clock = Clock()
    f = finder(clock, result())
    f.set_enabled(False)
    assert f.find_now(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                      capture_width=WIDTH) is None
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f.matcher.calls == []


def test_losing_the_app_anchor_makes_bootstrap_immediate():
    clock = Clock()
    f = finder(clock, result(), anchored=True)
    f._next_attempt_at = clock.now + 100.0
    f.set_anchored(False)
    assert f._next_attempt_at == 0.0
    assert f.maybe_find(GRAY, circle=CIRCLE, crop_origin=ORIGIN,
                        capture_width=WIDTH) is None
    assert f._pending is not None
