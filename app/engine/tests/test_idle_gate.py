"""절전 프리게이트: 딥 아이들에서 precheck로 detect를 건너뛰는 경로 검증.

detector가 아직 계약 API(has_lock/precheck)를 갖추지 못했어도 검증할 수
있도록 SpyDetector 스텁을 쓴다. 프레임·캡처는 전부 가짜다.
"""
import time
from types import SimpleNamespace
import numpy as np
from engine_main import Engine

FRAME = np.zeros((480, 800, 3), np.uint8)


class SpyDetector:
    """has_lock/precheck/detect/reset 호출을 기록하는 detector 스텁."""

    def __init__(self, has_lock=True, precheck=True, map_open=False):
        self.has_lock = has_lock
        self.precheck_result = precheck
        self.detect_map_open = map_open
        self.open_streak = 0
        self.close_streak = 0
        self.detects = []
        self.prechecks = []
        self.resets = 0

    def precheck(self, frame_bgr, exclusions=()):
        self.prechecks.append((frame_bgr, exclusions))
        return self.precheck_result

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
    try:
        before = e._active_at
        packet = e._process([], None, False)
        assert len(spy.detects) == 1                 # 4폴링째 안전망 전체 검사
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
        assert e._frame_interval() == .1             # 미니맵 추적 중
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
