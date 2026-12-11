"""detect 골든 차등 테스트 — detector 최적화가 detect 출력을 바꾸지 않음을 보증.

- 코퍼스는 커밋된 자산(아틀라스/템플릿 PNG)과 고정 시드만으로 프레임을 제조하므로
  어떤 환경에서도 결정적이다. 하나의 MapUiDetector 인스턴스로 코퍼스 전체를 순서대로
  detect 호출해 스트릭/잠금 상태가 자연스럽게 흐르게 한다.
- 골든(data/golden_detect.json)은 regen_goldens.py가 git HEAD 커밋의 detector로
  생성한 출력이다(작업 디렉터리 파일로 만들면 골든이 무의미해진다).
- 이 테스트는 작업 디렉터리의 detector로 같은 코퍼스를 돌려 골든과 비교한다.
  허용 차이: score/evidence score ±0.02, masked_regions rect ±1px,
  map_open/method/open_frames/close_frames/evidence name 집합은 완전 일치.
- detector를 함수 안에서 런타임 임포트하는 이유: regen_goldens.py가 이 모듈의
  코퍼스 빌더를 재사용하는데, 그때 작업 중인 detector의 일시적 오류가 골든
  재생성까지 막아서는 안 되기 때문이다.
"""
from __future__ import annotations

import json
import pathlib
import sys

import cv2
import numpy as np
import pytest

ENGINE_DIR = pathlib.Path(__file__).resolve().parents[1]
APP = ENGINE_DIR.parent
TEMPLATES = APP / "game-data" / "templates"
ATLAS = APP / "game-data" / "teyvat_full_map.png"
GOLDEN = pathlib.Path(__file__).resolve().parent / "data" / "golden_detect.json"

sys.path.insert(0, str(ENGINE_DIR))
from fixture_source import FixtureSource  # noqa: E402

requires = pytest.mark.skipif(
    not (TEMPLATES.exists() and (APP / "game-data" / "data").exists()),
    reason="game-data 자산이 없다",
)

W, H = 1920, 1080
CLOSE_POS = (int(W * 0.87), int(H * 0.06))
ZOOM_TOP_POS = (int(W * 0.019), int(H * 0.414))


def make_fixture() -> FixtureSource:
    """코퍼스 빌더 전용 fixture(manifest 시나리오가 아니라 개별 entry를 직접 만든다)."""
    return FixtureSource(str(ENGINE_DIR), str(ATLAS), str(TEMPLATES), None)


def _atlas_backdrop(fixture: FixtureSource, w: int, h: int, zoom: float, center) -> np.ndarray:
    """FixtureSource의 _crop+resize만 쓴 아틀라스 배경(UI 템플릿 paste 없음)."""
    crop_w, crop_h = int(w / zoom), int(h / zoom)
    cx, cy = center
    x0 = int(round(cx - crop_w / 2.0))
    y0 = int(round(cy - crop_h / 2.0))
    crop = fixture._crop(x0, y0, crop_w, crop_h)
    return cv2.resize(crop, (w, h), interpolation=cv2.INTER_AREA)


def _ui_scale_frame(fixture: FixtureSource, scale: float = 1.5) -> np.ndarray:
    """게임 UI 배율 변경: close/zoom 템플릿을 scale배 확대해 표준 위치에 배치.

    직전 잠금(1.0배)과 크기·위치가 달라 빠른 길이 실패하고 풀스윕으로 회복된다.
    """
    canvas = _atlas_backdrop(fixture, W, H, 3.0, [10400.0, 4780.0])
    for tpl, pos in ((fixture.template_close, CLOSE_POS), (fixture.template_zoom_top, ZOOM_TOP_POS)):
        if tpl is None:
            continue
        th, tw = tpl.shape[:2]
        big = cv2.resize(tpl, (max(8, round(tw * scale)), max(8, round(th * scale))),
                         interpolation=cv2.INTER_AREA)
        fixture._paste_template(canvas, big, pos)
    return canvas


def _zoom_exclusions(fixture: FixtureSource) -> tuple:
    """zoom 앵커(왼쪽 스트립)를 덮는 사각형 1개 — 제외 영역 커버리지 경로 점검용.

    사각형이 잠금 창(±4px)과 겹치므로 빠른 길도 건너뛰고, 커버리지 필터가
    zoom 후보를 무효화한다. exclusion 처리가 깨지면 이 케이스가 잡아낸다.
    """
    tpl = fixture.template_zoom_top
    gw, gh = (tpl.shape[1], tpl.shape[0]) if tpl is not None else (44, 44)
    gx, gy = ZOOM_TOP_POS
    return ({"x": gx - 10, "y": gy - 10, "width": gw + 20, "height": gh + 20},)


def build_cases(fixture: FixtureSource) -> list[dict]:
    """차등 테스트 코퍼스. 리스트 순서 = detect 호출 순서(스트릭 상태가 흐른다)."""
    closed = fixture.make_frame({"scene": "closed", "w": W, "h": H})
    open_a = fixture.make_frame({"scene": "map_open", "w": W, "h": H,
                                "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    open_b = fixture.make_frame({"scene": "map_open", "w": W, "h": H,
                                "zoom": 3.0, "center_atlas": [10400.0, 4780.0]})
    zoom16 = fixture.make_frame({"scene": "map_open", "w": W, "h": H,
                                 "zoom": 1.6, "center_atlas": [10450.0, 4850.0]})
    noise = fixture.make_frame({"scene": "map_open", "w": W, "h": H,
                                "content": "noise", "seed": 31337})
    res2560 = fixture.make_frame({"scene": "map_open", "w": 2560, "h": 1440,
                                  "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    res1280 = fixture.make_frame({"scene": "map_open", "w": 1280, "h": 720,
                                  "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    worlds = [_atlas_backdrop(fixture, W, H, zoom, center)
              for zoom, center in ((2.4, [10300.0, 4680.0]), (2.8, [10400.0, 4780.0]),
                                   (3.2, [9600.0, 4300.0]))]
    drag = np.roll(open_a, (0, 40), axis=(1, 0))
    uiscale = _ui_scale_frame(fixture, 1.5)
    excl = _zoom_exclusions(fixture)

    cases: list[dict] = []

    def add(cid, frame, exclusions=(), note=""):
        cases.append({"id": cid, "frame": frame, "exclusions": tuple(exclusions), "note": note})

    for i in range(1, 7):
        add(f"closed_{i:02d}", closed, note="균일 닫힘 프레임 — close 스트릭 재현")
    for i in range(1, 5):
        add(f"open_a_{i:02d}", open_a, note="표준 map_open 풀스윕 — 4프레임째 열림 확정")
    for i in range(1, 3):
        add(f"open_a_repeat_{i:02d}", open_a, note="같은 center 반복 — 잠금 빠른 길")
    for i in range(1, 3):
        add(f"open_b_{i:02d}", open_b, note="center 이동 — 배경만 다른 빠른 길")
    for i in range(1, 3):
        add(f"zoom16_{i:02d}", zoom16, note="zoom 1.6 — 배경 스케일 변화")
    for i in range(1, 3):
        add(f"noise_{i:02d}", noise, note="content=noise — 아틀라스 인식 불가, UI는 유지")
    for i in range(1, 3):
        add(f"res2560_{i:02d}", res2560, note="2560×1440 — 스케일 집합 변화(다운스케일)")
    for i in range(1, 3):
        add(f"res1280_{i:02d}", res1280, note="1280×720 — 스케일 집합 변화(다운스케일 없음)")
    for i, world in enumerate(worlds, 1):
        add(f"world_{i:02d}", world, note="월드 뷰(UI 없음) — 지도 닫힘 실세계 시뮬레이션")
    for i in range(1, 3):
        add(f"drag_{i:02d}", drag, note="np.roll 이동 프레임 — 잠금 스윕(재잠금)")
    for i in range(1, 3):
        add(f"uiscale_{i:02d}", uiscale, note="UI 1.5배 확대 — 풀스윕 회복 경로")
    for i in range(1, 3):
        add(f"excl_{i:02d}", open_a, excl, note="zoom 앵커 제외 사각형 — 커버리지 경로")
    return cases


def run_corpus(detector_cls, cases: list[dict]) -> list[dict]:
    """하나의 detector 인스턴스로 코퍼스 전체를 순서대로 detect 호출해 raw 출력 반환."""
    det = detector_cls(str(TEMPLATES))
    if hasattr(det, "expand_templates"):
        det.expand_templates()
    return [det.detect(case["frame"], case["exclusions"]) for case in cases]


def _round3(value) -> float:
    return round(float(value), 3)


def normalize(raw: dict) -> dict:
    """골든 저장/비교용 정규화: 부동소수 노이즈를 막기 위해 소수 3자리 반올림."""
    evidence = {name: {"score": _round3(ev.get("score", 0.0))}
                for name, ev in raw["evidence"].items()}
    rects = [{key: _round3(rect[key]) for key in ("x", "y", "width", "height")}
             for rect in raw["masked_regions"]]
    return {"map_open": bool(raw["map_open"]), "method": raw["method"],
            "score": _round3(raw["score"]),
            "open_frames": int(raw["open_frames"]), "close_frames": int(raw["close_frames"]),
            "masked_regions": rects, "evidence": evidence}


def compare_case(cid: str, got: dict, exp: dict) -> list[str]:
    """한 케이스의 현재 출력(got)과 골든(exp) 비교. 불일치 설명 목록 반환."""
    fails = []
    if got["map_open"] != exp["map_open"]:
        fails.append(f"[{cid}] map_open: 골든={exp['map_open']} 현재={got['map_open']}")
    if got["method"] != exp["method"]:
        fails.append(f"[{cid}] method: 골든={exp['method']!r} 현재={got['method']!r}")
    if abs(got["score"] - exp["score"]) > 0.02:
        fails.append(f"[{cid}] score: 골든={exp['score']} 현재={got['score']} (|차|>0.02)")
    if got["open_frames"] != exp["open_frames"]:
        fails.append(f"[{cid}] open_frames: 골든={exp['open_frames']} 현재={got['open_frames']}")
    if got["close_frames"] != exp["close_frames"]:
        fails.append(f"[{cid}] close_frames: 골든={exp['close_frames']} 현재={got['close_frames']}")
    if len(got["masked_regions"]) != len(exp["masked_regions"]):
        fails.append(f"[{cid}] masked_regions 개수: 골든={len(exp['masked_regions'])} "
                     f"현재={len(got['masked_regions'])}")
    else:
        for i, (g, e) in enumerate(zip(got["masked_regions"], exp["masked_regions"])):
            for key in ("x", "y", "width", "height"):
                if abs(g[key] - e[key]) > 1:
                    fails.append(f"[{cid}] masked_regions[{i}].{key}: "
                                 f"골든={e[key]} 현재={g[key]} (|차|>1px)")
    got_names, exp_names = set(got["evidence"]), set(exp["evidence"])
    if got_names != exp_names:
        fails.append(f"[{cid}] evidence name 집합: 골든={sorted(exp_names)} 현재={sorted(got_names)} "
                     f"(추가={sorted(got_names - exp_names)} 제거={sorted(exp_names - got_names)})")
    else:
        for name in sorted(exp_names):
            g = got["evidence"][name]["score"]
            e = exp["evidence"][name]["score"]
            if abs(g - e) > 0.02:
                fails.append(f"[{cid}] evidence[{name}].score: 골든={e} 현재={g} (|차|>0.02)")
    return fails


@requires
def test_detect_matches_golden():
    from detector import MapUiDetector  # 작업 디렉터리 detector(비교 대상) — 런타임 임포트
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    cases = build_cases(make_fixture())
    ids = [case["id"] for case in cases]
    golden_ids = [entry["id"] for entry in golden["cases"]]
    assert ids == golden_ids, (
        f"코퍼스와 골든의 케이스 목록이 다릅니다(골든 재생성 필요): "
        f"코퍼스={ids} 골든={golden_ids}"
    )
    outputs = [normalize(raw) for raw in run_corpus(MapUiDetector, cases)]
    failures = []
    for case, got, exp in zip(cases, outputs, golden["cases"]):
        failures.extend(compare_case(case["id"], got, exp))
    assert not failures, (
        "detector 출력이 골든(git HEAD 기준)과 다릅니다:\n" + "\n".join(failures)
    )
