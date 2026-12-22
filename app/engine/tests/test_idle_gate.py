"""절전 프리게이트: 딥 아이들에서 precheck로 detect를 건너뛰는 경로 검증.

detector가 아직 계약 API(has_lock/precheck)를 갖추지 못했어도 검증할 수
있도록 SpyDetector 스텁을 쓴다. 프레임·캡처는 전부 가짜다.
"""
import asyncio
import time
from types import SimpleNamespace
import cv2
import numpy as np
import pytest
from engine_main import Engine, capture_interval_ms
from minimap_place_cache import MinimapPlaceCache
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


def test_deep_idle_synthetic_frames_keep_last_menu_state():
    """안전망 전체 detect로 메뉴를 확인한 뒤, 합성 프레임에서도 숨김이 유지돼야 한다.

    합성 닫힘 detection에 menu_open이 없으면 트래커 step이 다시 돌아 마커가
    안전망 주기(2초)마다 깜빡인다.
    """
    spy = SpyDetector(precheck=False)
    real_detect = spy.detect

    def detect_with_menu(frame, exclusions=()):
        result = real_detect(frame, exclusions)
        result["menu_open"] = True
        return result

    spy.detect = detect_with_menu
    e = idle_engine(spy)
    try:
        e._last_full_at = 0.0  # 안전망 전체 detect가 즉시 도는 상태
        packet = e._process([], None, False)
        assert packet["detection"]["menu_open"] is True
        assert packet["minimap"]["visible"] is False
        detects_after_first = len(spy.detects)

        packet2 = e._process([], None, False)  # 절전 합성 프레임(detect 미호출)
        assert len(spy.detects) == detects_after_first
        assert packet2["detection"]["menu_open"] is True
        assert packet2["minimap"]["visible"] is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def _gameplay_frame() -> np.ndarray:
    rng = np.random.default_rng(3)
    noise = rng.integers(0, 256, (540, 960, 3), dtype=np.uint8)
    frame = cv2.resize(noise, (1920, 1080), interpolation=cv2.INTER_CUBIC)
    cv2.circle(frame, (168, 125), 15, (240, 242, 148), -1)  # 미니맵 받침(공식 중심)
    return frame


def _menu_engine(world_score=0.95):
    """월드 증거를 조절할 수 있는 SpyDetector 기반 엔진(가드 캡처용)."""
    spy = SpyDetector(precheck=False)
    spy.world_score_required = 0.85
    spy.open_score_required = 0.78
    state = {"menu": False, "world": world_score}
    real_detect = spy.detect

    def detect_dyn(frame, exclusions=()):
        result = real_detect(frame, exclusions)
        result["menu_open"] = state["menu"]
        result["evidence"] = {"world_compass": {"score": state["world"], "rect": None}}
        return result

    spy.detect = detect_dyn
    e = idle_engine(spy)
    holder = {"frame": _gameplay_frame()}
    e.capture = SimpleNamespace(
        capture=lambda: (holder["frame"], None),
        state=SimpleNamespace(message=lambda: {"ok": True}),
        provider=SimpleNamespace(),
    )
    e._last_full_at = 0.0
    return e, state, holder


def _process_full(e):
    e._last_full_at = 0.0  # 안전망 전체 detect 강제
    return e._process([], None, False)


def test_menu_exit_realigns_dxdy_to_guard():
    """애니메이션 동안 오염된 dx/dy를 복귀 시 가드 프레임과의 SIFT 대조로 되돌린다."""
    e, state, _holder = _menu_engine()
    try:
        e.minimap.dx, e.minimap.dy = 5.0, 7.0
        packet = _process_full(e)
        assert packet["minimap"]["visible"] is True
        assert e._menu_guard is not None
        assert (e._menu_guard["dx"], e._menu_guard["dy"]) == (5.0, 7.0)

        # 메뉴 진입: 가드가 있으면 복귀 재대조가 예약된다.
        state["menu"] = True
        packet2 = _process_full(e)
        assert packet2["minimap"]["visible"] is False
        assert e._menu_verify_pending is True

        # 열림/닫힘 애니메이션 동안 LK가 밟은 오염량을 흉내 낸다.
        e.minimap.dx, e.minimap.dy = 105.0, -40.0
        state["menu"] = False

        # 첫 복귀 프레임(기준 잡기)은 아직 깨끗한 연속이 아니므로 그대로 둔다.
        packet3 = _process_full(e)
        assert packet3["minimap"]["dx"] == 105.0

        # 두 번째 깨끗한 프레임에서 가드와 대조해 원래 위치로 되돌린다.
        packet4 = _process_full(e)
        assert packet4["minimap"]["dx"] == 5.0 and packet4["minimap"]["dy"] == 7.0
        assert e._menu_verify_pending is False
        # 대조 직후 현재 프레임이 새 가드로 즉시 캡처된다(재진입 시 가드 없음 방지).
        assert e._menu_guard is not None
        assert (e._menu_guard["dx"], e._menu_guard["dy"]) == (5.0, 7.0)

        # 곧바로 메뉴를 다시 열어도 재대조가 예약된다.
        state["menu"] = True
        _process_full(e)
        assert e._menu_verify_pending is True
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_menu_exit_realign_clears_lost():
    """애니메이션 구간에 lost가 확정돼도 대조가 무효화되지 않고 적용 시 해제된다."""
    e, state, _holder = _menu_engine()
    try:
        e.minimap.dx, e.minimap.dy = 5.0, 7.0
        _process_full(e)  # 가드 캡처
        state["menu"] = True
        _process_full(e)  # 메뉴 진입: 재대조 예약 + hold

        # 열림/닫힘 애니메이션 스텝에서 failures가 쌓여 lost가 확정된 상태.
        e.minimap.dx, e.minimap.dy = 105.0, -40.0
        e.minimap.lost = True
        state["menu"] = False

        # 대조 대기 중 lost 패킷이 앱 앵커를 버리게 하지 않는다.
        packet3 = _process_full(e)
        assert packet3["minimap"]["lost"] is False

        # 두 번째 프레임에서 대조가 적용되고 lost가 해제된다.
        packet4 = _process_full(e)
        assert packet4["minimap"]["dx"] == 5.0 and packet4["minimap"]["dy"] == 7.0
        assert packet4["minimap"]["lost"] is False
        assert e.minimap.lost is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def _settle_clean(e):
    """가드 캡처 + warmup 소진까지 깨끗한 프레임만 흘려보낸다."""
    e.minimap.dx, e.minimap.dy = 5.0, 7.0
    for _ in range(4):
        _process_full(e)


def test_tracking_disruption_arms_guard_verify_and_realigns():
    """ESC 빠른 토글처럼 menu_open이 안 켜져도 큰 이동량 스텝이 대조를 예약한다."""
    e, _state, holder = _menu_engine()
    try:
        clean = holder["frame"]
        _settle_clean(e)
        assert e._menu_guard is not None and e._menu_verify_pending is False

        # 패널이 밀려 들어오는 동안처럼 지형이 한 번에 크게 이동한 스텝.
        holder["frame"] = np.ascontiguousarray(np.roll(clean, 30, axis=1))
        _process_full(e)
        assert e._menu_verify_pending is True
        assert e._menu_verify_confident is False
        assert e.minimap.dx > 20.0  # 오염이 누적된 상태

        # 복귀 프레임에서는 지형이 실제로 30px 밀린 채 유지된다(정당한 이동).
        # SIFT 대조가 guard 이동량 + 실제 이동량을 그대로 인정해야 한다.
        _process_full(e)
        packet = _process_full(e)
        assert abs(packet["minimap"]["dx"] - 35.0) < 2.0
        assert abs(packet["minimap"]["dy"] - 7.0) < 2.0
        assert e._menu_verify_pending is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_disruption_verify_failure_discards_without_applying():
    """비확정 예약은 대조 실패 시 가드 이동량으로 되돌리지 않고 LK 누적을 유지한다."""
    e, _state, holder = _menu_engine()
    try:
        clean = holder["frame"]
        _settle_clean(e)
        holder["frame"] = np.ascontiguousarray(np.roll(clean, 30, axis=1))
        _process_full(e)
        assert e._menu_verify_pending is True

        # 대조할 지형이 없는 평탄 프레임(받침만 존재)으로 교체한다.
        # 받침은 롤된 프레임과 같은 위치(198)에 둬 위상상관 이동이 생기지 않게 한다.
        flat = np.full((1080, 1920, 3), 128, np.uint8)
        cv2.circle(flat, (198, 125), 15, (240, 242, 148), -1)
        holder["frame"] = flat
        for _ in range(40):
            _process_full(e)
        assert e._menu_verify_pending is False
        # 가드 이동량(5, 7)으로 되돌리지 않았다.
        assert abs(e.minimap.dx - 35.0) < 3.0
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_menu_guard_not_poisoned_by_weak_world_frames():
    """월드 증거가 약한 프레임(애니메이션 구간)은 가드를 덮어쓰지 않는다."""
    e, state, _holder = _menu_engine()
    try:
        e.minimap.dx, e.minimap.dy = 5.0, 7.0
        _process_full(e)
        assert e._menu_guard is not None
        guard_dxdy = (e._menu_guard["dx"], e._menu_guard["dy"])

        # 패널이 덮인 것처럼 월드 점수가 떨어진 프레임에서 dx가 튀어도
        # 가드는 그대로 유지되어야 한다.
        state["world"] = 0.5
        e.minimap.dx, e.minimap.dy = 60.0, 20.0
        _process_full(e)
        assert (e._menu_guard["dx"], e._menu_guard["dy"]) == guard_dxdy
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_menu_without_guard_no_realign():
    """가드가 없으면(메뉴가 첫 프레임) 복귀해도 dx/dy를 건드리지 않는다."""
    e, state, _holder = _menu_engine()
    try:
        e.minimap.dx, e.minimap.dy = 33.0, 11.0
        state["menu"] = True
        _process_full(e)
        assert e._menu_verify_pending is False
        state["menu"] = False
        _process_full(e)
        _process_full(e)
        assert (e.minimap.dx, e.minimap.dy) == (33.0, 11.0)
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_hud_absent_arms_guard_verify():
    """menu_open이 켜지지 않는 메뉴(인벤토리 등)도 HUD 부재 전이로 재대조를 예약한다."""
    e, state, holder = _menu_engine()
    try:
        e.minimap.dx, e.minimap.dy = 5.0, 7.0
        _process_full(e)  # 가드 캡처
        assert e._menu_guard is not None and e._menu_verify_pending is False

        # 인벤토리·캐릭터 화면처럼 월드 나침반 증거가 약한 화면으로 바꾼다.
        state["world"] = 0.2
        # 받침이 없는 회색 그라데이션 프레임(채도 0이라 받침 오검출 없음)으로
        # HUD 부재 판정을 강제한다. 마지막 검출을 1초 전으로 되돌려 0.5초
        # 연속 실패 조건을 즉시 충족시킨다.
        gradient = np.tile(np.linspace(40, 220, 1080, dtype=np.uint8)[:, None, None], (1, 1920, 3))
        holder["frame"] = np.ascontiguousarray(gradient)
        e.minimap._hud_last_hit_at = time.monotonic() - 1.0
        e.minimap._hud_miss_steps = 2
        packet = _process_full(e)
        assert packet["minimap"].get("hud") is False
        assert e._menu_verify_pending is True
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_world_confirmed_pedestal_miss_keeps_minimap_without_guard_realign():
    """월드 HUD가 확인된 프레임에서는 받침 미검출만으로 숨김/재대조 예약을 하지 않는다."""
    e, _state, holder = _menu_engine()
    try:
        _settle_clean(e)
        assert e._menu_guard is not None and e._menu_verify_pending is False
        guard_dxdy = (e._menu_guard["dx"], e._menu_guard["dy"])
        e.minimap.dx, e.minimap.dy = 5.0, 7.0

        # 설원처럼 받침(화살표 원판)이 검출되지 않는 월드 프레임. 배경 지형은
        # 그대로 두고 받침 주변만 인근 지형 픽셀로 덮어 LK 이동량을 0에 가깝게
        # 유지한다. 전체 detect는 월드 나침반을 0.95로 확인한다.
        clean = holder["frame"].copy()
        clean[95:155, 135:201] = holder["frame"][95:155, 215:281]
        holder["frame"] = np.ascontiguousarray(clean)
        e.minimap._hud_last_hit_at = time.monotonic() - 5.0
        e.minimap._hud_miss_steps = 10
        for _ in range(8):
            packet = _process_full(e)
            assert packet["minimap"]["visible"] is True
            assert packet["minimap"].get("hud") is True
            assert e._menu_verify_pending is False
        assert (e.minimap.dx, e.minimap.dy) == (5.0, 7.0)
        assert (e._menu_guard["dx"], e._menu_guard["dy"]) == guard_dxdy
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_guard_captured_on_clean_frames_without_world_evidence():
    """절전 합성 프레임(evidence 없음)에서도 깨끗한 프레임 2연속이면 가드를 캡처한다."""
    spy = SpyDetector(precheck=False)
    real_detect = spy.detect

    def detect_no_evidence(frame, exclusions=()):
        result = real_detect(frame, exclusions)
        result["evidence"] = {}
        return result

    spy.detect = detect_no_evidence
    e = idle_engine(spy)
    try:
        holder = {"frame": _gameplay_frame()}
        e.capture = SimpleNamespace(
            capture=lambda: (holder["frame"], None),
            state=SimpleNamespace(message=lambda: {"ok": True}),
            provider=SimpleNamespace(),
        )
        e.minimap.dx, e.minimap.dy = 5.0, 7.0
        _process_full(e)  # 기준 프레임(streak 1) — 아직 캡처하지 않는다
        assert e._menu_guard is None
        _process_full(e)  # 깨끗한 프레임 2연속 — 캡처
        assert e._menu_guard is not None
        assert (e._menu_guard["dx"], e._menu_guard["dy"]) == (5.0, 7.0)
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


def test_minimap_live_throttles_precheck_without_stopping_tracking():
    # 미니맵 추적은 30~60fps로 돌지만, 지도 열림 precheck는 100ms 간격으로
    # 낮춰 CPU를 줄인다. 간격이 지나면 다시 호출되어야 한다.
    spy = SpyDetector(precheck=False)
    e = idle_engine(spy)
    e._minimap_live = True
    e.frames.update = lambda frame: True
    e._last_precheck_at = time.monotonic()
    try:
        e._process([], None, False)
        assert not spy.prechecks                  # 직전 precheck에서 100ms 미경과
        e._last_precheck_at -= .11
        e._process([], None, False)
        assert len(spy.prechecks) == 1
        e._process([], None, False)
        assert len(spy.prechecks) == 1             # 다음 간격 전에는 다시 생략
        assert not spy.detects                     # precheck 미스는 detect를 부르지 않는다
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
    before = time.monotonic()
    e = idle_engine(spy, active_at=before - 1.0)
    try:
        old = e._active_at
        e._process([], None, False)
        assert len(spy.detects) == 1
        assert e._active_at >= before and e._active_at > old  # 열림은 활성 구간을 다시 2초 연장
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
        assert e._frame_interval() == pytest.approx(1 / 20)  # 미니맵 추적 중 기본 20fps
        e.config = {"fps": 10, "minimap_fps": 30}
        assert e._frame_interval() == pytest.approx(1 / 30)  # 30fps 설정
        e.config = {"fps": 10, "minimap_fps": 60}
        assert e._frame_interval() == pytest.approx(1 / 60)  # 최대 60fps
        e.config = {"fps": 10, "minimap_fps": 120}
        assert e._frame_interval() == pytest.approx(1 / 60)  # 상한 60fps
        e.config = {"fps": 10, "minimap_fps": 10}
        assert e._frame_interval() == pytest.approx(1 / 20)  # 하한 20fps
        e._minimap_live = False
        e.config = {"fps": 10}
        e._active_at = time.monotonic() - 10.0
        assert e._frame_interval() == 1.0            # 절전 조건 → 1초 폴링
        e.detector = SpyDetector(has_lock=False)
        assert e._frame_interval() == .25            # 잠금 없음(첫 열림 전) → 기본 간격
        e.detector = SpyDetector(has_lock=True)
        e.source = "fixture"
        assert e._frame_interval() == .25            # fixture는 절전 폴링 없음
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_transition_and_close_hold_keep_slow_polling_even_with_minimap_live():
    e = Engine()
    e.detector = SpyDetector(has_lock=True)
    e.source = "window"
    e.config = {"fps": 10, "minimap_fps": 60}
    try:
        e._minimap_live = True
        e._fast_until = time.monotonic() + .5
        assert e._frame_interval() == pytest.approx(.05)   # 전환 중 20fps
        e._fast_until = 0.0
        e._map_close_hold_until = time.monotonic() + 2.5
        assert e._frame_interval() == pytest.approx(.1)    # 닫힘 hold 10fps
        e._map_close_hold_until = 0.0
        assert e._frame_interval() == pytest.approx(1 / 60)  # 추적 중 설정 fps
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_capture_interval_uses_fastest_recognition_part():
    # 기본 minimap_fps=20, 전환 20fps, 지도 10fps → 가장 빠른 주기는 50ms.
    assert capture_interval_ms({"fps": 10, "minimap_fps": 20}) == pytest.approx(50.0)
    # 미니맵 설정이 더 빠르면 그 주기를 쓴다.
    assert capture_interval_ms({"fps": 10, "minimap_fps": 60}) == pytest.approx(1000 / 60)
    assert capture_interval_ms({"fps": 10, "minimap_fps": 40}) == pytest.approx(25.0)
    # 다른 인식 경로가 더 빠를 때도 그 주기를 쓴다.
    assert capture_interval_ms({"fps": 60, "minimap_fps": 20}) == pytest.approx(1000 / 60)
    assert capture_interval_ms({"fps": 10}) == pytest.approx(50.0)


def test_set_minimap_fps_command_updates_config_and_capture_interval():
    e = Engine()
    e.config = {"fps": 10, "minimap_fps": 20}
    calls = []
    e.capture = SimpleNamespace(set_capture_interval_ms=lambda ms: calls.append(ms))
    try:
        asyncio.run(e.handle_command({"v": 2, "type": "app.set_minimap_fps", "fps": 60}, None))
        assert e.config["minimap_fps"] == 60
        assert calls[-1] == pytest.approx(1000 / 60)
        e._minimap_live = True
        assert e._frame_interval() == pytest.approx(1 / 60)
        # 하한 20fps 밖의 값은 20으로 보정된다.
        asyncio.run(e.handle_command({"v": 2, "type": "app.set_minimap_fps", "fps": 5}, None))
        assert e.config["minimap_fps"] == 20
        assert calls[-1] == pytest.approx(50.0)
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


def test_map_close_wait_keeps_pending_polling_and_passes_loading_flag():
    """지도 닫힘 검증 중에는 10fps로 대기하고 추적기에 로딩 대기 상태를 넘긴다."""
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e._minimap_close_pending = True
        e._minimap_live = True
        e._fast_until = 0.0
        e._map_close_hold_until = 0.0
        assert e._frame_interval() == pytest.approx(.1)
        e._process([], None, False)
        assert e.minimap.last_step_kwargs.get("map_close_wait") is True
        e._minimap_close_pending = False
        e._process([], None, False)
        assert e.minimap.last_step_kwargs.get("map_close_wait") is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_wait_suppresses_blank_lost_with_real_tracker():
    """로딩 프레임이 이어져도 미니맵 lost로 앵커를 지우지 않는다."""
    from minimap_tracker import MinimapTracker
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    e.minimap = MinimapTracker()
    e._minimap_close_pending = True
    e._minimap_resume_at = 0.0
    e._map_close_hold_until = 0.0
    try:
        for _ in range(20):
            packet = e._process([], None, False)
            assert packet["minimap"]["visible"] is False
            assert packet["minimap"]["lost"] is False
            assert packet["minimap"]["reason"] == "미니맵 준비 중"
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
        self.last_gray = np.zeros((100, 100), np.uint8)
        self.rebased = []
        self.holds = []
        self.steps = 0
        self.suspect = True

    def reset(self, *, force_session=False):
        if force_session:
            self.session += 1

    def step(self, frame_bgr, **kwargs):
        self.steps += 1
        self.last_step_kwargs = kwargs
        return {"visible": True, "lost": self.lost, "warmup": 0, "dx": self.dx, "dy": self.dy,
                "reason": "테스트", "circle": {"x": 100., "y": 100., "radius": 50.}}

    def hold(self, *, reason=""):
        self.holds.append(reason)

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


def minimap_engine(detector, *, map_open=False):
    e = idle_engine(detector)
    e.map_open = map_open
    e.minimap = VisibleMinimap()
    e.minimap_checker = SpyScaleChecker()
    return e


def test_map_close_open_suppression_does_not_block_minimap_tracking():
    """열림 오탐 억제(2.5초)는 미니맵 추적 재개를 막지 않는다.

    지도가 닫힌 뒤 이 억제가 미니맵까지 막으면, 플레이어가 움직인 거리를
    LK가 놓쳐 마커가 이동 방향으로 밀려난다. 첫 미니맵 프레임은 닫힘
    애니메이션용 짧은 hold(_minimap_resume_at)로만 미룬다.
    """
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e._map_close_hold_until = time.monotonic() + 1.0
        packet = e._process([], None, False)
        assert packet["minimap"]["visible"] is True
        assert e.minimap.steps == 1
        calls_after_step = len(e.minimap_checker.calls)
        e._minimap_resume_at = time.monotonic() + 1.0
        packet = e._process([], None, False)
        assert packet["minimap"]["reason"] == "미니맵 준비 중"
        assert e.minimap.steps == 1
        assert len(e.minimap_checker.calls) == calls_after_step
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_periodic_scale_check_yields_to_big_map_calibration():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap_calibrator.reference = {"map_id": 2}
        # 재시도 간격 안에서는 calibrate가 None을 돌려주고 기준을 유지한다.
        e.minimap_calibrator._last_attempt_at = time.monotonic()
        e._process([], None, False)
        assert e.minimap_checker.calls == []
        assert "calibration_priority" in e.minimap_checker.cleared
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


def test_map_open_transition_holds_minimap_instead_of_accumulating_animation():
    spy = SpyDetector(map_open=False)
    spy.open_streak = 1
    e = minimap_engine(spy)
    try:
        packet = e._process([], None, False)
        assert packet["detection"]["map_open"] is False
        assert packet["minimap"]["visible"] is False
        assert packet["minimap"]["reason"] == "지도 여는 중"
        assert e.minimap.holds == ["지도 여는 중"]
        assert e.minimap.steps == 0
        assert e.minimap.dx == 5.0 and e.minimap.dy == -3.0
        assert e.minimap_checker.calls == []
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


def _terrain(seed: int = 3) -> np.ndarray:
    rng = np.random.default_rng(seed)
    noise = rng.integers(0, 256, (50, 50), dtype=np.uint8)
    return cv2.resize(noise, (100, 100), interpolation=cv2.INTER_CUBIC)


def _open_and_close_map(e, spy, *, expect_guard=True):
    spy.detect_map_open = True
    e._process([], None, False)
    if expect_guard:
        assert e._minimap_close_guard is not None
    spy.detect_map_open = False
    e.map_open = True
    packet = e._process([], None, False)
    assert packet["minimap"]["reason"] == "지도 닫힘"
    e.map_open = False
    e._minimap_close_verify = True
    e._minimap_close_verify_tries = 0
    e._minimap_close_pending = True
    e._minimap_resume_at = 0.0


def test_map_close_terrain_guard_keeps_anchor_when_same_terrain():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        terrain = _terrain()
        e.minimap.last_gray = terrain
        _open_and_close_map(e, spy)
        packet = e._process([], None, False)
        verify = packet["minimap"]["close_verify"]
        assert verify["ok"] is True
        assert verify["scale_factor"] == 1.0
        assert verify["inliers"] >= 0
        assert e.minimap.lost is False
        assert e._minimap_close_verify is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_terrain_guard_invalidates_anchor_after_teleport():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap.last_gray = _terrain(3)
        _open_and_close_map(e, spy)
        e.minimap.last_gray = _terrain(9)
        verify = None
        for _ in range(3):
            packet = e._process([], None, False)
            verify = packet["minimap"].get("close_verify")
        assert verify is not None and verify["ok"] is False
        assert packet["minimap"]["lost"] is True
        assert "텔레포트" in packet["minimap"]["reason"]
        assert e.minimap.lost is True
        assert e._minimap_close_verify is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_terrain_guard_without_reference_releases_immediately():
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap.visible = False
        e.minimap.last_gray = _terrain(3)
        _open_and_close_map(e, spy, expect_guard=False)
        assert e._minimap_close_guard is None
        # 기준이 없으면 첫 안정 프레임에서 비교 불가를 알리고 기존 앵커를 쓴다.
        packet = e._process([], None, False)
        verify = packet["minimap"]["close_verify"]
        assert verify["ok"] is None
        assert verify["reason"] == "비교 기준 없음"
        assert e.minimap.lost is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_guard_waits_for_calibration_after_large_move():
    """작은 미니맵 비교가 실패해도 큰 지도 기준 보정기가 있으면 바로 숨기지 않는다."""
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap.last_gray = _terrain(3)
        _open_and_close_map(e, spy)
        e.minimap_calibrator = SimpleNamespace(
            has_reference=True,
            calibrate=lambda *a, **k: None,
            clear=lambda *a, **k: None,
        )
        e.minimap.last_gray = _terrain(9)
        for _ in range(3):
            packet = e._process([], None, False)
            assert packet["minimap"].get("close_verify") is None
        assert e.minimap.lost is False
        assert e._minimap_close_pending is True
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_map_close_guard_drops_anchor_when_calibration_gives_up():
    """큰 지도 기준으로도 지형을 확인하지 못하면 옛 앵커를 버린다."""
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e.minimap.last_gray = _terrain(3)
        _open_and_close_map(e, spy)
        cal = SimpleNamespace(has_reference=True, clear=lambda *a, **k: None)
        calls = {"n": 0}

        def calibrate(*args, **kwargs):
            calls["n"] += 1
            if calls["n"] >= 3:
                cal.has_reference = False
                return {"ok": False, "reason": "지형 일치 실패"}
            return None

        cal.calibrate = calibrate
        e.minimap_calibrator = cal
        e.minimap.last_gray = _terrain(9)
        packet = None
        for _ in range(3):
            packet = e._process([], None, False)
        assert packet["minimap"]["lost"] is True
        assert "지도 닫힘 위치 확인 실패" in packet["minimap"]["reason"]
        assert e.minimap.lost is True
        assert e._minimap_close_pending is False
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)


def test_lost_minimap_emits_place_only_after_second_confirmation():
    """lost 프레임에서도 캐시 후보는 0.6초 뒤 재확인을 통과해야 패킷에 실린다."""
    spy = SpyDetector(map_open=False)
    e = minimap_engine(spy)
    try:
        e._minimap_place_enabled = True
        e._minimap_map_id = 2
        e._minimap_floor_id = None
        terrain = _terrain(5)
        e.minimap.last_gray = terrain
        e.minimap.lost = True
        entry = e.minimap_places.add_crop(
            terrain, center_atlas=(1000.0, 2000.0), scale=.833, capture_width=1920,
            map_id=2, floor_id=None, source="calibration",
            inliers=74, score=.87, rotation=.001,
        )
        assert entry is not None
        packet = e._process([], None, False)
        assert packet["minimap"]["lost"] is True
        assert "minimap_place" not in packet
        assert e._minimap_place_candidate is not None
        # 확인 대기 시간을 넘긴 것처럼 시각만 앞당긴다(실제 sleep 없음).
        e._minimap_place_candidate_at -= 1.0
        packet = e._process([], None, False)
        place = packet.get("minimap_place")
        assert place is not None
        assert place["cache_id"] == entry.id
        assert place["map_id"] == 2 and place["x"] == 1000.0 and place["y"] == 2000.0
        assert place["stable"] is True
        assert e._minimap_place_waiting_ack is True
    finally:
        e._worker.shutdown(wait=False, cancel_futures=True)
