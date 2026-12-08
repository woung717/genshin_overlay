"""엔진 유닛 테스트.
- 검출기 hysteresis(열림·닫힘 임계·프레임 수) 검증
- 매처(중심·zoom 복원 오차) 검증 - fixture 합성 프레임 사용(실게임 캡처 없음)
- 좌표 변환과 캡처 DIP 프리젠테이션
"""
from __future__ import annotations

import sys
import os
import pathlib
import pytest

APP = pathlib.Path(__file__).resolve().parents[2]
TEMPLATES = APP / "game-data" / "templates"
DATA = APP / "game-data" / "data"
ATLAS = APP / "game-data" / "teyvat_full_map.png"

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from detector import MapUiDetector  # noqa: E402
from engine_main import detail_panel  # noqa: E402
from matcher import AtlasMatcher  # noqa: E402
from fixture_source import FixtureSource  # noqa: E402

requires = pytest.mark.skipif(
    not (TEMPLATES.exists() and DATA.exists()),
    reason="game-data 자산이 없다",
)


def test_detail_panel_ignores_small_map_ui_anchors():
    w, h = 3456, 2234
    gear = {"x": 50, "y": 2078, "width": 91, "height": 91}
    close = {"x": 3294, "y": 63, "width": 43, "height": 43}
    panel = {"x": 2500, "y": 0, "width": 956, "height": h}
    assert detail_panel([gear, close], w, h) is None
    assert detail_panel([gear, panel, close], w, h) is panel


@requires
def test_detector_opens_with_hysteresis():
    det = MapUiDetector(str(TEMPLATES))
    det.expand_templates()
    det._strong_open_score = 2.0  # 4프레임 기본 히스테리시스 경로만 검증
    fixture = FixtureSource(str(pathlib.Path(__file__).parents[1]), str(ATLAS), str(TEMPLATES), None)
    open_frame = fixture.make_frame({"scene": "map_open", "w": 1920, "h": 1080, "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    closed_frame = fixture.make_frame({"scene": "closed", "w": 1920, "h": 1080})
    for i in range(3):
        det.detect(closed_frame)
        assert not det.is_open
    for i in range(det.open_frames_required - 1):
        d = det.detect(open_frame)
        assert not d["map_open"]
    d = det.detect(open_frame)
    assert d["map_open"]
    # 연속 프레임이 임계에 못 미치면 닫힘 판정이 뒤늦게 잡힌다
    closes = 0
    for _ in range(det.close_frames_required):
        d = det.detect(closed_frame)
        if d["map_open"]:
            closes += 1
        else:
            break
    assert not d["map_open"]


@requires
def test_matcher_center_zoom_accuracy():
    matcher = AtlasMatcher(str(DATA / "map_index.npz"))
    fixture = FixtureSource(str(pathlib.Path(__file__).parents[1]), str(ATLAS), str(TEMPLATES), None)
    for true_zoom, center in ((3.0, [10300.0, 4680.0]), (1.6, [10450.0, 4850.0])):
        frame = fixture.make_frame({"scene": "map_open", "w": 1920, "h": 1080, "zoom": true_zoom, "center_atlas": center})
        r = matcher.match(frame)
        assert r is not None
        cx, cy = r["center_atlas"]
        assert abs(cx - center[0]) < 3.0
        assert abs(cy - center[1]) < 3.0
        assert abs(r["zoom"] - true_zoom) / true_zoom < 0.05


@requires
def test_matcher_fails_on_noise():
    import numpy as np
    matcher = AtlasMatcher(str(DATA / "map_index.npz"))
    noisy = np.random.default_rng(42).integers(0, 255, (1080, 1920, 3), dtype=np.uint8)
    assert matcher.match(noisy) is None


@requires
def test_floor_match_scope():
    matcher = AtlasMatcher(str(DATA / "map_index.npz"), str(DATA / "floor_index.npz"))
    # 층 rect 없는 지역 프레임은 floor 매칭이 확정되지 않다
    import numpy as np
    blank = np.zeros((720, 1280, 3), dtype=np.uint8)
    assert matcher.match_floor(blank) is None
