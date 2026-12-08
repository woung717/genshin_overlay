"""절전 프리게이트: 딥 아이들에서 precheck로 detect를 건너뛰는 경로 검증.

detector가 아직 계약 API(has_lock/precheck)를 갖추지 못했어도 검증할 수
있도록 SpyDetector 스텁을 쓴다. 프레임·캡처는 전부 가짜다.
"""
import asyncio
import time
from types import SimpleNamespace
import numpy as np
from engine_main import Engine
from minimap_tracker import POST_CLOSE_GRACE_SECONDS

FRAME = np.zeros((480, 800, 3), np.uint8)


class SpyDetector:
    """has_lock/precheck/detect/reset 호출을 기록하는 detector 스텁."""

    def __init__(self, has_lock=True, precheck=True, map_open=False):
        self.has_lock = has_lock
        self.precheck_result = precheck
        self.detect_map_open = map_open
        self.is_open = map_open
        self.close_frames_required = 5
        self.quick_close_result = False
        self.quick_closes = 0
        self.open_streak = 0
        self.close_streak = 0
        self.detects = []
        self.prechecks = []
        self.resets = 0

    def precheck(self, frame_bgr, exclusions=()):
        self.prechecks.append((frame_bgr, exclusions))
        return self.precheck_result

    def quick_close(self, frame_bgr, exclusions=()):
        self.quick_closes += 1
        return self.quick_close_result

    def detect(self, frame_bgr, exclusions=()):
        self.detects.append((frame_bgr, exclusions))
        return {"map_open": self.detect_map_open, "method": "template_close", "score": .9,
                "open_frames": self.open_streak, "close_frames": self.close_streak,
                "masked_regions": [], "evidence": {}}

    def reset(self):
        self.resets += 1
        self.open_streak = self.close_streak = 0


class BareDetector:
    """계약 API 이전 형태: has_lock/precheck 없이 detect만 제공하는 detector."""

    def __init__(self):
        self.open_streak = self.close_streak = 0
        self.detects = 0

    def reset(self):
        pass

    def detect(self, frame_bgr, exclusions=()):
        self.detects += 1
        return {"map_open": False, "method": "template_close", "score": .9,
                "open_frames": self.open_streak, "close_frames": self.close_streak,
                "masked_regions": [], "evidence": {}}


class FakeCapture:
    """고정 프레임을 반환하는 window 캡처 스텁."""

    def __init__(self):
        self.state = SimpleNamespace(message=lambda: {"ok": True})
        self.provider = SimpleNamespace()

    def capture(self):
        return FRAME, None


class SpyMinimap:
    """지도 닫힘 경계에서 reset/grace 호출만 기록하는 추적기 스텁."""

    def __init__(self):
        self.session = 1
        self.resets = []
        self.grace_calls = []

    def reset(self, *, force_session=False):
        self.resets.append(bool(force_session))
        if force_session:
            self.session += 1

    def grace(self, seconds):
        self.grace_calls.append(seconds)


def idle_engine(spy, *, source="window", active_at=None, idle_polls=0):
    """절전 조건이 성립한 엔진을 만든다. active_at=None이면 10초 전으로 둔다."""
    e = Engine()
    e.source = source
    e.detector = spy
    e.matcher = SimpleNamespace(reset=lambda: None, match=lambda *a, **k: None)
    e.capture = FakeCapture()
    e._active_at = time.monotonic() - 10.0 if active_at is None else active_at
    e._idle_polls = idle_polls
    return e


def test_deep_idle_precheck_closed_skips_detect_and_returns_synthetic_closed():
    spy = SpyDetector(precheck=False)
    e = idle_engine(spy)
    try:
        before = e._active_at
        packet = e._process([], None, False)
        assert not spy.detects                       # detect 호출이 아예 없다
        assert len(spy.prechecks) == 1
        det = packet["detection"]
        assert det["map_open"] is False              # 합성 닫힘: detect 출력 키를 그대로 미러
        assert det["method"] == "template_anchors" and det["score"] == 0.0
        assert det["masked_regions"] == [] and det["evidence"] == {}
        assert det["open_frames"] == spy.open_streak and det["close_frames"] == spy.close_streak
        assert e._idle_polls == 1                     # 절전 폴링 카운터 증가
        assert e._active_at == before                # 닫힘 유지: 활성 시각 미갱신
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_deep_idle_precheck_hit_returns_to_active_polling():
    spy = SpyDetector(precheck=True, map_open=False)
    e = idle_engine(spy)
    try:
        before = e._active_at
        e._process([], None, False)
        assert len(spy.detects) == 1                 # precheck 힌트 → 전체 detect
        assert e._active_at > before                # 0.25s 활성 폴링으로 복귀
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_periodic_safety_net_detects_despite_closed_precheck():
    spy = SpyDetector(precheck=False, map_open=False)
    e = idle_engine(spy, idle_polls=3)
    e._last_full_at = time.monotonic() - 10.0  # 안전망 주기 경과
    try:
        before = e._active_at
        packet = e._process([], None, False)
        assert len(spy.detects) == 1                 # 주기 안전망 전체 검사
        assert e._idle_polls == 4
        assert e._active_at == before               # 닫힘이면 폴링을 깨우지 않는다
        assert packet["detection"]["map_open"] is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_fixture_source_never_sleeps_and_always_detects():
    spy = SpyDetector(precheck=False)                # precheck이 닫혀도 fixture는 우회
    e = Engine()
    e.source = "fixture"
    e._fixture_iter = iter([{}])
    e.fixture = SimpleNamespace(make_frame=lambda _: FRAME)
    e.detector = spy
    e.matcher = SimpleNamespace(reset=lambda: None, match=lambda *a, **k: None)
    e._active_at = time.monotonic() - 10.0
    try:
        e._process([], None, False)
        assert len(spy.detects) == 1 and not spy.prechecks
        assert e._idle_polls == 0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_recent_activity_detects_every_frame_without_precheck():
    spy = SpyDetector(precheck=False, map_open=False)
    e = idle_engine(spy, active_at=time.monotonic())  # 방금 활성: 절전 아님
    try:
        before = e._active_at
        e._process([], None, False)
        assert len(spy.detects) == 1 and not spy.prechecks
        assert e._active_at == before                # 닫힘 프레임은 활성 시각을 이어가지 않는다
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_recent_activity_open_map_refreshes_active_at():
    spy = SpyDetector(precheck=False, map_open=True)
    e = idle_engine(spy, active_at=time.monotonic())
    try:
        before = e._active_at
        e._process([], None, False)
        assert len(spy.detects) == 1
        assert e._active_at > before                 # 열림은 활성 구간을 다시 2초 연장
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_detector_without_contract_api_never_sleeps():
    # detector가 계약 API(has_lock/precheck)를 갖추지 못했으면 절전에 들어가지 않는다.
    spy = BareDetector()
    e = idle_engine(spy)
    try:
        e._process([], None, False)
        e._process([], None, False)
        assert spy.detects == 2 and e._idle_polls == 0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_frame_interval_follows_state_and_fixture_stays_fast():
    e = Engine()
    e.detector = SpyDetector(has_lock=True)
    e.source = "window"
    e.config = {"fps": 10}
    try:
        e.map_open = True
        assert e._frame_interval() == 1 / 10          # 지도 열림 → 1/fps
        e.map_open = False
        e._minimap_live = True
        assert e._frame_interval() == .05            # 미니맵 추적 중 20fps
        e._minimap_live = False
        e._active_at = time.monotonic() - 10.0
        assert e._frame_interval() == 1.0            # 절전 조건 → 1초 폴링
        e.detector = SpyDetector(has_lock=False)
        assert e._frame_interval() == .25            # 잠금 없음(첫 열림 전) → 기본 간격
        e.detector = SpyDetector(has_lock=True)
        e.source = "fixture"
        assert e._frame_interval() == .25            # fixture는 절전 폴링 없음
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_grants_post_close_minimap_grace():
    """지도 닫힘 직후 추적기가 전환 프레임을 lost로 확정하지 않게 유예한다."""
    spy = SpyDetector(map_open=False)
    e = idle_engine(spy)
    e.capture_enabled = True
    e.map_open = True
    e._last_detection = {"map_open": True, "method": "template_close", "score": .86,
                         "open_frames": 4, "close_frames": 0, "masked_regions": [], "evidence": {}}
    e.minimap = SpyMinimap()
    try:
        before = time.monotonic()
        asyncio.run(e.step())
        assert e.minimap.resets == [True]
        assert e.minimap.grace_calls == [POST_CLOSE_GRACE_SECONDS]
        assert e._map_close_hold_until > before
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_hold_suppresses_close_animation_reopen():
    """닫힘 애니메이션 프레임의 열림 오탐을 새 지도 세션으로 확정하지 않는다."""
    spy = SpyDetector(map_open=True)
    e = idle_engine(spy)
    e.map_open = False
    e._last_detection = {"map_open": False, "method": "template_anchors", "score": .65,
                         "open_frames": 0, "close_frames": 5, "masked_regions": [], "evidence": {}}
    e._last_full_at = time.monotonic() - 10.0
    e._map_close_hold_until = time.monotonic() + 1.0
    try:
        packet = e._process([], None, False)
        assert packet["detection"]["map_open"] is False
        assert packet["minimap"]["visible"] is False
        assert spy.is_open is False
        assert spy.open_streak == 0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_hold_expires_and_allows_a_real_reopen():
    spy = SpyDetector(map_open=True)
    e = idle_engine(spy)
    e.map_open = False
    e._last_detection = {"map_open": False, "method": "template_anchors", "score": .65,
                         "open_frames": 0, "close_frames": 5, "masked_regions": [], "evidence": {}}
    e._last_full_at = time.monotonic() - 10.0
    e._map_close_hold_until = time.monotonic() - 1.0
    try:
        packet = e._process([], None, False)
        assert packet["detection"]["map_open"] is True
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_static_map_frame_skips_detect_and_motion():
    """정지 큰 지도: 같은 프레임이면 detect/motion을 건너뛰고 확정 위치를 유지한다."""
    spy = SpyDetector(map_open=True)
    e = idle_engine(spy)
    settled = {"map_id": 2, "affine": [1., 0., 0., 0., 1., 0.], "zoom": 1.,
               "inliers": 30, "ratio": .9, "floor_id": None, "layer_known": True}
    e.map_open = True
    e._settled_location = settled
    e._last_detection = {"map_open": True, "method": "template_close", "score": .86,
                         "open_frames": 4, "close_frames": 0, "masked_regions": [], "evidence": {}}
    e._last_map_full_at = time.monotonic()
    e.frames.update(FRAME)  # 직전 프레임과 동일 → changed False
    e.motion = SimpleNamespace(observe=lambda *a, **k: (_ for _ in ()).throw(AssertionError("motion 생략")))
    try:
        packet = e._process([], None, False)
        assert not spy.detects and not spy.prechecks
        assert packet.get("unchanged") is True
        assert packet["location"] is settled
        assert packet["detection"]["map_open"] is True
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_high_open_score_starts_transition_polling_before_confirm():
    """열림 확정 전 고득점 프레임이 보이면 다음 폴링을 20fps로 당긴다."""
    import asyncio

    async def run():
        e = Engine()
        e.capture_enabled = True
        e.source = "window"
        e.detector = SimpleNamespace(open_score_required=.78)
        e.matcher = object()
        e._process = lambda *args: {
            "detection": {"map_open": False, "score": .85, "close_frames": 0,
                          "masked_regions": [], "evidence": {}},
            "frame_size": [800, 480],
        }
        e._last_full_at = 0.0
        before = time.monotonic()
        try:
            await e.step()
            assert e._fast_until > before + .3
            assert e._frame_interval() == .05
        finally:
            e._worker.shutdown(wait=False, cancel_futures=True)

    asyncio.run(run())


def test_first_quick_close_hides_markers_immediately():
    """닫힘 앵커가 모두 사라진 첫 프레임에 전체 detect(수백 ms)를 기다리지 않는다."""
    spy = SpyDetector(map_open=True)
    spy.quick_close_result = True
    e = idle_engine(spy)
    e.map_open = True
    e._last_detection = {"map_open": True, "method": "template_close", "score": .9,
                         "open_frames": 4, "close_frames": 0,
                         "masked_regions": [], "evidence": {}}
    try:
        packet = e._process([], None, False)
        assert spy.quick_closes == 1
        assert packet["detection"]["map_open"] is False
        assert packet["detection"]["close_frames"] == spy.close_frames_required
        assert spy.is_open is False and spy.close_streak == spy.close_frames_required
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_resume_hold_skips_quick_close_and_keeps_map_open():
    """복귀 직후 검은/로딩 프레임이 quick_close로 지도를 닫지 않는다."""
    spy = SpyDetector(map_open=True)
    spy.quick_close_result = True
    spy.detect_map_open = False  # 복귀 첫 전체 detect도 일시적으로 닫힘
    e = idle_engine(spy)
    e.map_open = True
    e._last_detection = {"map_open": True, "method": "template_close", "score": .9,
                         "open_frames": 4, "close_frames": 0,
                         "masked_regions": [], "evidence": {}}
    e._suspended = True
    e._resume_capture()
    try:
        packet = e._process([], None, False)
        assert spy.quick_closes == 0
        assert packet["detection"]["map_open"] is True
        assert packet["detection"]["close_frames"] == 0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_transition_window_polls_at_20fps():
    e = Engine()
    try:
        e._fast_until = time.monotonic() + .2
        assert e._frame_interval() == .05
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_suspended_capture_polls_fast_for_immediate_resume():
    e = Engine()
    e.detector = SpyDetector(has_lock=True)
    e.source = "window"
    e.config = {"fps": 10}
    try:
        e.map_open = True
        e._minimap_live = False
        e._suspended = True
        assert e._frame_interval() == .1   # 최소화 중에도 복귀를 10fps로 감지
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_resume_first_open_frame_keeps_settled_pose_and_skips_matching():
    """복귀 첫 지도 프레임은 이동으로 오판하지 않고 기존 확정 위치를 유지한다."""
    spy = SpyDetector(map_open=True)
    e = idle_engine(spy)
    calls = []
    e.matcher = SimpleNamespace(reset=lambda: None, match=lambda *a, **k: calls.append(1) or None)
    settled = {'map_id': 2, 'affine': [1., 0., 0., 0., 1., 0.], 'zoom': 1.,
               'inliers': 20, 'ratio': .9, 'floor_id': None, 'layer_known': True}
    e.map_open = True
    e._settled_location = settled
    e._suspended = True
    try:
        packet = e._process([], None, False)
        assert packet['resumed'] is True
        assert packet.get('unchanged') is True
        assert packet['location'] is settled
        assert not calls                      # 새 매칭 없이 보존 포즈 사용
        assert len(spy.detects) == 1          # 지도 열림 검출은 계속 확인
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_resume_hold_ignores_a_briefly_closed_look_right_after_restore():
    """복귀 직후 검은/로딩 프레임은 지도 닫힘으로 확정하지 않는다."""
    spy = SpyDetector(map_open=False)
    spy.is_open = False
    spy.close_streak = 5
    e = idle_engine(spy)
    e.map_open = True
    e._suspended = True
    e._settled_location = None
    try:
        assert e._resume_capture() is True
        packet = e._process([], None, False)
        assert packet["detection"]["map_open"] is True
        assert packet["detection"]["close_frames"] == 0
        assert spy.is_open is True and spy.close_streak == 0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


class VisibleMinimap:
    """안정적으로 보이는 미니맵 상태를 돌려주는 추적기 스텁."""

    def __init__(self):
        self.session = 1
        self.dx = 5.0
        self.dy = -3.0
        self.failures = 0
        self.visible = True
        self.lost = False
        self.warmup = 0
        self.last_gray = np.zeros((100, 100), np.uint8)
        self.last_crop_origin = (0, 0)
        self.rebased = []
        self.suspect = True

    def step(self, frame_bgr):
        return {"visible": self.visible, "lost": self.lost, "warmup": self.warmup,
                "dx": self.dx, "dy": self.dy,
                "reason": "테스트", "circle": {"x": 100., "y": 100., "radius": 50.}}

    def consume_scale_suspect(self):
        return self.suspect

    def rebase_after_correction(self, gray=None):
        self.rebased.append(gray is not None)
        self.dx = self.dy = 0.0


class SpyScaleChecker:
    def __init__(self, payload=None):
        self.payload = payload
        self.calls = []
        self.cleared = []

    def clear(self, reason=""):
        self.cleared.append(reason)

    def maybe_check(self, gray, **kwargs):
        self.calls.append(kwargs)
        return self.payload


class SpyAnchorFinder:
    def __init__(self, *, drift=None, scheduled=None):
        self.drift = drift
        self.scheduled = scheduled
        self.drift_calls = []
        self.scheduled_calls = []
        self.cleared = []
        self.anchored = False
        self.enabled = True
        self.noted = 0

    def clear(self, reason=""):
        self.cleared.append(reason)

    def set_anchored(self, anchored):
        self.anchored = bool(anchored)

    def set_enabled(self, enabled):
        self.enabled = bool(enabled)

    def note_anchor_applied(self):
        self.noted += 1

    def find_now(self, gray, **kwargs):
        self.drift_calls.append(kwargs)
        return self.drift

    def maybe_find(self, gray, **kwargs):
        self.scheduled_calls.append(kwargs)
        return self.scheduled


def minimap_engine(detector, *, map_open=False):
    e = idle_engine(detector)
    e.map_open = map_open
    e.minimap = VisibleMinimap()
    e.minimap_checker = SpyScaleChecker()
    e.minimap_anchor_finder = SpyAnchorFinder()
    return e


def test_periodic_scale_check_is_suppressed_during_map_close_holds():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e._map_close_hold_until = time.monotonic() + 1.0
        packet = e._process([], None, False)
        assert packet["minimap"]["reason"] == "지도 닫힘 확인 중"
        assert e.minimap_checker.calls == []
        e._map_close_hold_until = 0.0
        e._minimap_resume_at = time.monotonic() + 1.0
        packet = e._process([], None, False)
        assert packet["minimap"]["reason"] == "미니맵 준비 중"
        assert e.minimap_checker.calls == []
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_periodic_scale_check_defers_to_big_map_calibration():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap_calibrator.reference = {"map_id": 2}
        # 재시도 간격 안에서는 calibrate가 None을 돌려주고 기준을 유지한다.
        e.minimap_calibrator._last_attempt_at = time.monotonic()
        packet = e._process([], None, False)
        # 체커는 기준/누적을 유지한 채 defer 모드로만 호출된다. dx/dy를
        # 리셋하는 보정 payload는 큰 지도 보정이 끝날 때까지 나가면 안 된다.
        assert len(e.minimap_checker.calls) == 1
        assert e.minimap_checker.calls[0]["defer"] is True
        assert "correction" not in packet["minimap"]
        # 큰 지도 보정이 우선이다. 절대 앵커 스캔도 defer 동안 쉬어야 한다.
        assert e.minimap_anchor_finder.drift_calls == []
        assert e.minimap_anchor_finder.scheduled_calls == []
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_deferred_correction_never_resets_track_during_calibration():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    e.minimap_checker = SpyScaleChecker({
        "id": 7, "method": "sift", "scale_factor": 1.0, "center_shift": [5.0, 0.0],
        "reference_track": {"dx": 0.0, "dy": 0.0}, "reference_session": 1,
        "map_id": 2, "floor_id": None, "inliers": 40, "rotation": 0.0,
        "score": .9, "captured_at": 1,
    })
    try:
        e.minimap_calibrator.reference = {"map_id": 2}
        e.minimap_calibrator._last_attempt_at = time.monotonic()
        packet = e._process([], None, False)
        assert e.minimap_checker.calls[0]["defer"] is True
        assert "correction" not in packet["minimap"]
        assert e.minimap.rebased == []
        # 큰 지도 보정이 기준을 비우면 다음 프레임부터 정상 적용한다.
        e.minimap_calibrator.clear()
        e.minimap_checker.calls.clear()
        packet = e._process([], None, False)
        assert e.minimap_checker.calls[0]["defer"] is False
        assert packet["minimap"]["correction"]["id"] == 7
        assert e.minimap.rebased == [True]
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_successful_big_map_calibration_resets_the_checker(monkeypatch):
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap_calibrator.reference = {"map_id": 2}
        monkeypatch.setattr(
            e.minimap_calibrator, "calibrate",
            lambda *args, **kwargs: {"ok": True, "scale": 0.834, "map_id": 2,
                                     "floor_id": None, "inliers": 50, "score": .7},
        )
        packet = e._process([], None, False)
        assert "calibration_applied" in e.minimap_checker.cleared
        assert packet["minimap"]["calibration"]["ok"] is True
        assert e.minimap_checker.calls == []
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_fast_guard_triggers_the_scale_checker_once():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e._process([], None, False)
        assert len(e.minimap_checker.calls) == 1
        call = e.minimap_checker.calls[0]
        assert call["trigger"] == "fast_guard"
        assert call["session"] == 1
        assert call["dx"] == 5.0 and call["dy"] == -3.0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_correction_packet_resets_track_and_rebases_tracker():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    e.minimap_checker = SpyScaleChecker({
        "id": 7, "method": "sift", "scale_factor": 2.0, "center_shift": [1.0, -2.0],
        "reference_track": {"dx": 0.0, "dy": 0.0}, "reference_session": 1,
        "map_id": 2, "floor_id": None, "inliers": 40, "rotation": 0.0,
        "score": .9, "captured_at": 1,
    })
    try:
        packet = e._process([], None, False)
        assert packet["minimap"]["correction"]["id"] == 7
        assert packet["minimap"]["dx"] == 0.0 and packet["minimap"]["dy"] == 0.0
        assert e.minimap.rebased == [True]
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_position_only_correction_also_asks_for_an_absolute_drift_candidate():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    absolute = {
        "method": "sift", "kind": "drift", "map_id": 2, "floor_id": None,
        "x": 11634.7, "y": 8029.6, "scale": .463, "inliers": 52,
        "score": .88, "rotation": .0006, "stable": False, "captured_at": 2,
    }
    e._app_anchor_known = True
    e.minimap_anchor_finder = SpyAnchorFinder(drift=absolute)
    e.minimap_anchor_finder.set_anchored(True)
    e.minimap_checker = SpyScaleChecker({
        "id": 8, "method": "sift", "scale_factor": 1.0, "center_shift": [1.0, -2.0],
        "position_correction": True,
        "reference_track": {"dx": 0.0, "dy": 0.0}, "reference_session": 1,
        "map_id": 2, "floor_id": None, "inliers": 40, "rotation": 0.0,
        "score": .9, "captured_at": 2,
    })
    try:
        packet = e._process([], None, False)
        assert packet["minimap"]["correction"]["id"] == 8
        assert packet["minimap"]["absolute"] == absolute
        assert len(e.minimap_anchor_finder.drift_calls) == 1
        assert e.minimap_anchor_finder.scheduled_calls == []
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_scale_change_correction_does_not_use_the_absolute_drift_path():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    e.minimap_checker = SpyScaleChecker({
        "id": 9, "method": "sift", "scale_factor": 2.0, "center_shift": [1.0, -2.0],
        "position_correction": True,
        "reference_track": {"dx": 0.0, "dy": 0.0}, "reference_session": 1,
        "map_id": 2, "floor_id": None, "inliers": 40, "rotation": 0.0,
        "score": .9, "captured_at": 3,
    })
    try:
        packet = e._process([], None, False)
        assert packet["minimap"]["correction"]["id"] == 9
        assert "absolute" not in packet["minimap"]
        assert e.minimap_anchor_finder.drift_calls == []
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_stable_absolute_anchor_resets_track_and_rebases_tracker():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    absolute = {
        "method": "sift", "kind": "bootstrap", "map_id": 2, "floor_id": None,
        "x": 11634.7, "y": 8029.6, "scale": .463, "inliers": 52,
        "score": .88, "rotation": .0006, "stable": True, "captured_at": 4,
    }
    e.minimap_anchor_finder = SpyAnchorFinder(scheduled=absolute)
    try:
        packet = e._process([], None, False)
        assert packet["minimap"]["absolute"] == absolute
        assert packet["minimap"]["dx"] == 0.0 and packet["minimap"]["dy"] == 0.0
        assert "absolute_anchor" in e.minimap_checker.cleared
        assert e.minimap.rebased == [True]
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_lost_tracking_recovers_from_a_stable_absolute_anchor():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    e.minimap.lost = True
    e.minimap.failures = 3
    absolute = {
        "method": "sift", "kind": "bootstrap", "map_id": 2, "floor_id": None,
        "x": 11634.7, "y": 8029.6, "scale": .463, "inliers": 52,
        "score": .88, "rotation": .0006, "stable": True, "captured_at": 5,
    }
    e.minimap_anchor_finder = SpyAnchorFinder(scheduled=absolute)
    try:
        packet = e._process([], None, False)
        assert packet["minimap"]["lost"] is False
        assert packet["minimap"]["absolute"] == absolute
        assert packet["minimap"]["reason"] == "절대 앵커 복구"
        assert packet["minimap"]["dx"] == 0.0 and packet["minimap"]["dy"] == 0.0
        assert e.minimap.rebased == [True]
        assert e.minimap.lost is False
        assert "absolute_recovery" in e.minimap_checker.cleared
        assert e.minimap_anchor_finder.anchored is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_minimap_anchor_command_updates_the_finder():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        asyncio.run(e.handle_command({
            "v": 2, "type": "app.minimap_anchor", "anchored": True,
            "enabled": True, "map_id": 2, "floor_id": None,
        }, None))
        assert e._app_anchor_known is True
        assert e.minimap_anchor_finder.anchored is True
        assert (e._minimap_map_id, e._minimap_floor_id) == (2, None)
        asyncio.run(e.handle_command({
            "v": 2, "type": "app.minimap_anchor", "anchored": False,
            "enabled": False, "map_id": None, "floor_id": None,
        }, None))
        assert e._app_anchor_known is False
        assert e.minimap_anchor_finder.anchored is False
        assert e.minimap_anchor_finder.enabled is False
        assert (e._minimap_map_id, e._minimap_floor_id) == (None, None)
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)
