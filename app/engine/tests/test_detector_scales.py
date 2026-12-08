"""detector CPU 절감 유닛 테스트.
- 스케일 잠금: 잠금 획득, ±1 부분집합 스윝 절감, 스케일 변경 시 풀스윕 회복
- 커버리지(boxFilter): 제외 없으면 계산 생략, 같은 exclusions이면 캐시 재사용
- 절전 프리체크(precheck): fail-open 계약과 판정 상태 불변
"""
from __future__ import annotations

import sys
import pathlib

import cv2
import numpy as np
import pytest

APP = pathlib.Path(__file__).resolve().parents[2]
TEMPLATES = APP / "game-data" / "templates"
ATLAS = APP / "game-data" / "teyvat_full_map.png"

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from detector import MapUiDetector  # noqa: E402
from fixture_source import FixtureSource  # noqa: E402

requires = pytest.mark.skipif(
    not (TEMPLATES.exists() and ATLAS.exists()),
    reason="game-data 자산이 없다",
)

# 텍스처가 있는(균일 프레임이 아닌) 아틀라스 crop 중 precheck가 절전 판정을 유지하는 센터.
WORLD_CENTERS = ([11000.0, 4500.0], [9000.0, 5500.0], [7000.0, 6500.0])


def make_fixture():
    return FixtureSource(str(pathlib.Path(__file__).parents[1]), str(ATLAS), str(TEMPLATES), None)


def open_frame(fixture):
    return fixture.make_frame({"scene": "map_open", "w": 1920, "h": 1080, "zoom": 3.0,
                               "center_atlas": [10300.0, 4680.0]})


def world_frame(fixture, center):
    """UI 템플릿을 붙이지 않은 월드 뷰 프레임. FixtureSource의 _crop+resize만 직접 쓴다."""
    crop_w, crop_h = int(1920 / 3.0), int(1080 / 3.0)
    cx, cy = center
    crop = fixture._crop(int(round(cx - crop_w / 2.0)), int(round(cy - crop_h / 2.0)), crop_w, crop_h)
    return cv2.resize(crop, (1920, 1080), interpolation=cv2.INTER_AREA)


class CvCounter:
    """cv2 함수 호출 수를 세는 래퍼(monkeypatch용)."""

    def __init__(self, real):
        self.real, self.count = real, 0

    def __call__(self, *args, **kwargs):
        self.count += 1
        return self.real(*args, **kwargs)


@pytest.fixture
def match_calls(monkeypatch):
    counter = CvCounter(cv2.matchTemplate)
    monkeypatch.setattr(cv2, "matchTemplate", counter)
    return counter


@pytest.fixture
def box_calls(monkeypatch):
    counter = CvCounter(cv2.boxFilter)
    monkeypatch.setattr(cv2, "boxFilter", counter)
    return counter


@requires
def test_scale_lock_acquired_on_open_map():
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    det.expand_templates()
    d = det.detect(open_frame(make_fixture()))
    assert d["map_open"]
    # 1920×1080 프레임은 1600×900으로 축소되고, 1080p 기준 1x 템플릿은 0.833에 잠긴다.
    assert det.has_lock
    assert det._lock[:2] == (1600, 900)
    assert det._lock[2] == 0.833
    # reset은 스트릭만 지우고 잠금은 유지한다(닫힘·열림 사이 절전의 핵심).
    det.reset()
    assert det.has_lock


@requires
def test_scale_lock_cuts_matchtemplate_sweep(match_calls):
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    frame = open_frame(make_fixture())
    assert det.detect(frame)["map_open"]
    full_sweep = match_calls.count  # 잠금 없는 첫 detect: close+gear 전체 스케일 스윕

    assert det.detect(frame)["map_open"]  # 같은 프레임 재detect: ±4px 빠른 길
    fast_path = match_calls.count - full_sweep

    rolled = np.roll(frame, 40, axis=1)  # 빠른 길(±4px)이 실패하게 프레임 이동
    assert det.detect(rolled)["map_open"]
    locked_sweep = match_calls.count - full_sweep - fast_path

    # 빠른 길 < 잠금 부분집합(±1 조기 확정) < 풀스윕 순서로 호출 수가 감소한다.
    assert fast_path < locked_sweep < full_sweep


@requires
def test_scale_change_recovers_with_full_sweep_and_relocks():
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    fixture = make_fixture()
    frame = open_frame(fixture)
    assert det.detect(frame)["map_open"]
    assert det._lock[2] == 0.833

    # 세션 중 UI 스케일이 달라지는 상황: close/gear 템플릿을 1.5배로 붙은 수제 프레임.
    # 잠금 부분집합(0.833±1)에서 열림 점수가 나오지 않으므로 풀스윕으로 회복한다.
    handmade = frame.copy()
    for name, x, y in (("map_close", int(1920 * .87), int(1080 * .06)),
                       ("map_gear", int(1920 * .94), int(1080 * .6))):
        tpl = cv2.resize(cv2.imread(str(TEMPLATES / f"{name}.png"), cv2.IMREAD_COLOR), None, fx=1.5, fy=1.5)
        th, tw = tpl.shape[:2]
        handmade[y:y + th, x:x + tw] = tpl
    d = det.detect(handmade)
    assert d["map_open"]
    assert det._lock[:2] == (1600, 900)
    assert det._lock[2] == 1.25  # 1.5x 글리프(축소 35px)로 잠금이 갱신된다.


@requires
def test_coverage_skip_and_cache(box_calls):
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    frame = open_frame(make_fixture())

    det.detect(frame)  # exclusions 없음(기본 경로): 커버리지 계산 자체를 건너뛴다
    assert box_calls.count == 0

    exclusion = [{"x": 1750, "y": 600, "width": 170, "height": 150}]  # gear ROI와 겹치는 제외
    det.detect(frame, exclusion)
    first = box_calls.count
    assert first > 0  # 제외가 있으면 첫 detect는 계산한다

    det.detect(frame, exclusion)  # 같은 exclusions 재detect: 캐시로 신규 계산 0회
    assert box_calls.count == first


@requires
def test_precheck_gates_power_save():
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    fixture = make_fixture()
    frame = open_frame(fixture)
    closed = fixture.make_frame({"scene": "closed", "w": 1920, "h": 1080})
    assert det.detect(frame)["map_open"] and det.has_lock

    assert det.precheck(frame)  # (a) 지도 열림 fixture 프레임
    # close 밴드를 통째로 가리는 exclusion: 정방향·반전 매치 모두 무효화된다
    assert not det.precheck(frame, [{"x": 1450, "y": 0, "width": 470, "height": 260}])
    # (c) 닫힘 균일 프레임은 절전 판정
    assert not det.precheck(closed)
    # (b) UI 템플릿 없는 월드 뷰(텍스처 있는 아틀라스 crop 여러 center)도 절전 판정
    for center in WORLD_CENTERS:
        assert not det.precheck(world_frame(fixture, center))
    # (d) 잠금 없는 초기 상태와 해상도 변경은 fail-open
    assert MapUiDetector(str(TEMPLATES)).precheck(frame)
    small = cv2.resize(frame, (1280, 720), interpolation=cv2.INTER_AREA)
    assert det.precheck(small)

    # (e) precheck는 판정 상태를 절대 건드리지 않는다
    det2 = MapUiDetector(str(TEMPLATES))
    det2.open_frames_required = 1
    det2.detect(frame)
    det2.detect(closed)  # 스트릭이 섞인 상태에서 비교
    before = (det2.is_open, det2.open_streak, det2.close_streak,
              det2._lock, dict(det2._hits), dict(det2._last_scores))
    det2.precheck(frame)
    det2.precheck(closed)
    for center in WORLD_CENTERS:
        det2.precheck(world_frame(fixture, center))
    after = (det2.is_open, det2.open_streak, det2.close_streak,
             det2._lock, dict(det2._hits), dict(det2._last_scores))
    assert before == after


@requires
def test_precheck_is_cheap(match_calls):
    det = MapUiDetector(str(TEMPLATES))
    det.open_frames_required = 1
    frame = open_frame(make_fixture())
    det.detect(frame)
    match_calls.count = 0
    assert det.precheck(frame)
    # 잠금 스케일 ±1(총 ≤3스케일) × 정방향·반전 밴드
    assert match_calls.count <= 6


@requires
def test_neutral_band_close_requires_persistence():
    """중간대(0.68~0.78) 점수가 지속되면 닫힘으로 확정된다.

    월드 HUD 아이콘 오탐이 점수를 두 임계 사이에 걸치게 하면, 기존 '양쪽 스트릭
    리셋' 규칙에서는 닫힘이 영원히 확정되지 않아 지도가 열린 채로 남았다(배너
    고정·미니맵 비활성). 짧은 중간대는 기존처럼 상태를 유지해야 한다.
    """
    det = MapUiDetector(TEMPLATES)
    for _ in range(det.open_frames_required):
        det._update_streaks(0.9)
    assert det.is_open
    # 잠깐의 중간대(문턱 미만)는 상태 유지, 닫힘 지지 없음.
    for _ in range(det.neutral_frames_required - 1):
        det._update_streaks(0.75)
    assert det.is_open and det.close_streak == 0
    # 열림 지지가 한 프레임 끼면 중간대 누적은 리셋된다.
    det._update_streaks(0.75)
    assert det.close_streak == 1  # 문턱 도달 프레임이 닫힘 지지 1회
    det._update_streaks(0.9)
    assert det.neutral_streak == 0 and det.close_streak == 0 and det.is_open
    # 중간대가 계속되면 neutral 문턱 이후 매 프레임 닫힘 지지가 쌓여 닫힌다.
    for _ in range(det.neutral_frames_required + det.close_frames_required):
        det._update_streaks(0.75)
    assert not det.is_open


@requires
def test_strong_open_score_opens_in_two_frames():
    """고신뢰(0.795+) 점수 2프레임이면 기존 4프레임을 기다리지 않는다.

    실캡처 3456px 지도 열림은 0.80~0.86으로 안정되고 월드 HUD 오탐은 0.6
    미만이므로, 두 프레임 연속 고신뢰는 열림으로 확정해도 안전하다. 애매한
    점수(0.78~0.795)는 기존 4프레임 계약을 유지한다.
    """
    det = MapUiDetector(TEMPLATES)
    det._update_streaks(0.83)
    assert not det.is_open  # 1프레임만으로는 열지 않는다
    det._update_streaks(0.83)
    assert det.is_open

    slow = MapUiDetector(TEMPLATES)
    for _ in range(3):
        slow._update_streaks(0.79)  # open_score_required(0.78) 이상이지만 고신뢰 미만
    assert not slow.is_open
    slow._update_streaks(0.79)
    assert slow.is_open  # 기존 open_frames_required(4) 경로


@requires
def test_lock_updates_only_when_map_confirmed_open():
    """닫힘(월드) 프레임의 단일 앵커 오탐은 스케일 잠금을 오염시키지 않는다."""
    det = MapUiDetector(TEMPLATES)
    assert det._lock is None
    # 월드 프레임 오탐(열림 미확정) → 잠금 생성 금지.
    det._update_lock(0.463, None, 0.0, None, 1600, 1000)
    assert det._lock is None
    # 지도 열림 확정 프레임 → 실제 앵커 스케일로 잠금.
    for _ in range(det.open_frames_required):
        det._update_streaks(0.9)
    det._update_lock(0.926, None, 0.0, None, 1600, 1000)
    assert det._lock == (1600, 1000, 0.926)
    # 닫힘 전환 중 오탐은 기존 잠금을 바꾸지 않는다.
    det._update_streaks(0.60)
    det._update_lock(0.463, None, 0.0, None, 1600, 1000)
    assert det._lock == (1600, 1000, 0.926)
