"""detect CPU/시간 예산 벤치마크 — detector 최적화 전(old)과 후(new) 비교.

목적: map UI detector 교체 전후의 프레임당 처리 비용과 상태별 예상 CPU 부하를
측정한다. 측정 대상은 detect/precheck/minimap.step CV 파이프라인뿐이며
**화면 캡처 비용은 포함되지 않는다**(캡처는 환경·백엔드에 따라 달라져 여기서
측정할 수 없다 — 모든 아래 수치는 CV 처리 비용만이다).

사용법:
  .venv/bin/python app/benchmarks/detect-budget.py
      old: 자동으로 `git show HEAD:app/engine/detector.py` 를 임시 파일로 추출해 로드
      new: 작업 디렉터리 app/engine/detector.py
  .venv/bin/python app/benchmarks/detect-budget.py --old /path/old_detector.py \\
      --new /path/new_detector.py --iterations 50
  git 없는 환경: --old 를 직접 지정한다(예: 기준 커밋을 체크아웃한 복사본).

출력: 케이스별 중간값(ms) 표 + 상태별 예상 CPU 부하(한 코어 기준 %) 요약 표.
old와 new가 같은 소스면(셀프런) 두 열의 수치가 같아야 한다.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import pathlib
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
ENGINE = ROOT / "app" / "engine"
TEMPLATES = ROOT / "app" / "game-data" / "templates"
ATLAS = ROOT / "app" / "game-data" / "teyvat_full_map.png"

sys.path.insert(0, str(ENGINE))
import cv2  # noqa: E402
import numpy as np  # noqa: E402
from fixture_source import FixtureSource  # noqa: E402
from minimap_tracker import MinimapTracker  # noqa: E402

# 측정 상태별 폴링 주기 가정(요약 표용). 기존/신규 파이프라인의 운전 방식.
HZ = {
    ("지도 닫힘 절전", "new"): 1,     # 신규: 닫힘 안정 후 precheck만 저주기
    ("지도 닫힘 절전", "old"): 4,     # 기존: detect 4Hz 상시
    ("지도 닫힘 최근 2초", "new"): 4,  # 닫힘 전환 직후는 양쪽 다 detect 4Hz
    ("지도 닫힘 최근 2초", "old"): 4,
    ("미니맵 이동 중", "new"): 10,    # 신규: 이동 중 precheck 10Hz
    ("미니맵 이동 중", "old"): 10,    # 기존: detect 10Hz
    ("지도 열림 정지", "new"): 10,    # 신규: 잠금 빠른 길 10Hz
    ("지도 열림 정지", "old"): 30,    # 기존: 잠금 빠른 길 30Hz
    ("지도 드래그", "new"): 10,      # 신규: 잠금 스윕 10Hz
    ("지도 드래그", "old"): 30,      # 기존: 풀스윕 30Hz
}


def load_detector(source: bytes, name: str):
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="bench_detector_"))
    try:
        path = tmp / "detector.py"
        path.write_bytes(source)
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def head_detector_source() -> tuple[bytes, str]:
    proc = subprocess.run(["git", "show", "HEAD:app/engine/detector.py"],
                          cwd=ROOT, capture_output=True)
    if proc.returncode != 0:
        raise SystemExit(
            "git show HEAD:app/engine/detector.py 실패 — git 없는 환경이면 "
            "--old PATH 로 기준 detector를 직접 지정하세요: "
            + proc.stderr.decode(errors="replace").strip()
        )
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT,
                          capture_output=True, text=True)
    return proc.stdout, head.stdout.strip() if head.returncode == 0 else "?"


def precheck_caller(det):
    """새 detector의 precheck가 있으면 호출기를 반환. 시그니처는 (frame) 우선,
    실패 시 (frame, ()) 로 재시도 — detect exclusions 관례에 맞춘 방어 코드."""
    fn = getattr(det, "precheck", None)
    if not callable(fn):
        return None

    def call(frame):
        try:
            return fn(frame)
        except TypeError:
            return fn(frame, ())
    return call


class Bench:
    def __init__(self, detector_cls, frames: dict, iters: int):
        self.cls = detector_cls
        self.f = frames
        self.iters = iters
        self.rows: dict[str, float] = {}

    def _det(self):
        det = self.cls(str(TEMPLATES))
        if hasattr(det, "expand_templates"):
            det.expand_templates()
        return det

    @staticmethod
    def _median(fn, iters: int) -> float:
        ts = []
        for _ in range(iters):
            t0 = time.perf_counter()
            fn()
            ts.append((time.perf_counter() - t0) * 1000.0)
        return statistics.median(ts)

    def _reset(self, det) -> bool:
        """잠금(_hits)만 지우고 스케일 캐시는 유지 — reset이 없으면 인스턴스 재생성."""
        if hasattr(det, "reset"):
            det.reset()
            return True
        return False

    def closed_like(self, label: str, frame) -> None:
        """지도 닫힘 프레임 비용. map_open 6프레임으로 잠금(열림)을 확보한 상태에서
        precheck를 먼저 잰 뒤, 닫힘 프레임을 흘려 close 스트릭을 잠근 상태에서
        detect를 잰다(잠금 확보 후 상태 = 실제 운전에서 지도를 닫은 직후 상태)."""
        det = self._det()
        for _ in range(6):
            det.detect(self.f["open"])  # 잠금 확보
        pc = precheck_caller(det)
        if pc is not None:
            try:
                for _ in range(3):
                    pc(frame)
                self.rows[f"{label}/precheck"] = self._median(lambda: pc(frame), self.iters)
            except Exception as exc:  # precheck 시그니처/동작 변경 시에도 벤치마크는 계속
                self.rows[f"{label}/precheck"] = float("nan")
                print(f"  (주의) precheck {label} 측정 실패: {exc!r}")
        for _ in range(6):
            det.detect(frame)  # close 스트릭 안정화 + 캐시 웜업
        self.rows[f"{label}/detect"] = self._median(lambda: det.detect(frame), self.iters)

    def open_first(self) -> None:
        """map_open 최초 detect(잠금 없음 풀스윕). 스케일 캐시만 웜업하고 매 호출 전
        reset으로 잠금을 비운다(reset이 없으면 인스턴스 재생성 — imread 비용 포함)."""
        det = self._det()
        det.detect(self.f["open"])  # 스케일 캐시 웜업(1회 비용은 예산이 아니므로 제외)
        has_reset = hasattr(det, "reset")
        ts = []
        for _ in range(self.iters):
            if has_reset:
                det.reset()
            else:  # reset 폐지 시 폴백: 새 인스턴스(템플릿 로드 비용 포함됨)
                det = self._det()
            t0 = time.perf_counter()
            det.detect(self.f["open"])
            ts.append((time.perf_counter() - t0) * 1000.0)
        self.rows["map_open_first(풀스윕)"] = statistics.median(ts)
        if not has_reset:
            print("  (주의) reset() 없음 — 'map_open 최초' 항목에 템플릿 로드(imread) 비용 포함")

    def open_locked(self) -> None:
        """잠금 후 같은 프레임 재 detect(빠른 길)."""
        det = self._det()
        for _ in range(6):
            det.detect(self.f["open"])  # 잠금 + 열림 확정
        self.rows["map_open_locked(빠른길)"] = self._median(lambda: det.detect(self.f["open"]), self.iters)

    def open_drag(self) -> None:
        """드래그 프레임 detect(잠금 스윕): 베이스로 재잠금(타이밍 제외) → 드래그 detect."""
        det = self._det()
        for _ in range(6):
            det.detect(self.f["open"])
        ts = []
        for _ in range(self.iters):
            det.detect(self.f["open"])  # 베이스 재잠금 — 미측정
            t0 = time.perf_counter()
            det.detect(self.f["drag"])
            ts.append((time.perf_counter() - t0) * 1000.0)
        self.rows["map_open_drag(잠금스윕)"] = statistics.median(ts)

    def res2560(self) -> None:
        """2560×1440 map_open detect(고해상도 비용) — 잠금 없음 풀스윕 기준."""
        det = self._det()
        det.detect(self.f["res2560"])  # 해상도별 스케일 캐시 웜업
        has_reset = hasattr(det, "reset")
        ts = []
        for _ in range(self.iters):
            if has_reset:
                det.reset()
            else:
                det = self._det()
            t0 = time.perf_counter()
            det.detect(self.f["res2560"])
            ts.append((time.perf_counter() - t0) * 1000.0)
        self.rows["map_open_2560(풀스윕)"] = statistics.median(ts)

    def exclusion(self) -> None:
        """제외 사각형(오버레이)이 걸린 detect — 커버리지 경로. 1회차(캐시 콜드)와
        2회차 이후(캐시 웜)를 나눠 잰다. 기존 detector는 매 호출 재계산이라 차이가
        없어야 정상; 새 detector가 커버리지 캐시를 두면 1회차 > 2회차로 나타난다."""
        det = self._det()
        for _ in range(2):
            det.detect(self.f["open"])  # 잠금 확보
        ts = []
        for _ in range(self.iters):
            t0 = time.perf_counter()
            det.detect(self.f["open"], self.f["excl"])
            ts.append((time.perf_counter() - t0) * 1000.0)
        self.rows["exclusion_1회차"] = ts[0]
        self.rows["exclusion_2회차+"] = statistics.median(ts[1:] or ts)


def make_frames() -> dict:
    """벤치마크용 합성 프레임(코퍼스 레시피는 test_detect_differential.py와 동일값).
    커밋된 아틀라스/템플릿 자산만 사용하므로 결정적이다."""
    fixture = FixtureSource(str(ENGINE), str(ATLAS), str(TEMPLATES), None)
    w, h = 1920, 1080
    closed = fixture.make_frame({"scene": "closed", "w": w, "h": h})
    open_frame = fixture.make_frame({"scene": "map_open", "w": w, "h": h,
                                     "zoom": 3.0, "center_atlas": [10300.0, 4680.0]})
    worlds = {}
    for i, (zoom, center) in enumerate(((2.4, [10300.0, 4680.0]), (2.8, [10400.0, 4780.0]),
                                        (3.2, [9600.0, 4300.0])), 1):
        crop_w, crop_h = int(w / zoom), int(h / zoom)
        cx, cy = center
        x0, y0 = int(round(cx - crop_w / 2.0)), int(round(cy - crop_h / 2.0))
        worlds[f"world_{i}"] = cv2.resize(fixture._crop(x0, y0, crop_w, crop_h),
                                          (w, h), interpolation=cv2.INTER_AREA)
    gear = fixture.template_gear
    gw, gh = (gear.shape[1], gear.shape[0]) if gear is not None else (44, 44)
    gx, gy = int(w * 0.94), int(h * 0.6)
    return {"closed_uniform": closed, "open": open_frame,
            "drag": np.roll(open_frame, (0, 40), axis=(1, 0)), **worlds,
            "res2560": fixture.make_frame({"scene": "map_open", "w": 2560, "h": 1440,
                                           "zoom": 3.0, "center_atlas": [10300.0, 4680.0]}),
            "excl": ({"x": gx - 10, "y": gy - 10, "width": gw + 20, "height": gh + 20},)}


def fmt(ms) -> str:
    return "-" if ms is None else ("err" if ms != ms else f"{ms:.2f}")


def pct(ms, hz) -> str:
    if ms is None or ms != ms:
        return "n/a"
    return f"{ms:.2f}ms×{hz}Hz={ms * hz / 10:.2f}%"


def main() -> None:
    parser = argparse.ArgumentParser(description="detect CPU/시간 예산 벤치마크")
    parser.add_argument("--old", default=None,
                        help="기준 detector.py 경로(기본: git show HEAD:app/engine/detector.py 자동 추출)")
    parser.add_argument("--new", default=str(ENGINE / "detector.py"),
                        help="비교 대상 detector.py 경로(기본: 작업 디렉터리)")
    parser.add_argument("--iterations", type=int, default=30)
    args = parser.parse_args()

    if args.old:
        old_source, old_desc = pathlib.Path(args.old).read_bytes(), str(args.old)
    else:
        old_source, commit = head_detector_source()
        old_desc = f"HEAD:app/engine/detector.py (커밋 {commit})"
    new_source = pathlib.Path(args.new).read_bytes()
    old_sha, new_sha = hashlib.sha256(old_source).hexdigest(), hashlib.sha256(new_source).hexdigest()

    print("== detect CPU/시간 예산 벤치마크 ==")
    print(f"old(기준): {old_desc} sha256 {old_sha[:12]}")
    print(f"new(대상): {args.new} sha256 {new_sha[:12]}")
    if old_sha == new_sha:
        print("주의: old와 new가 동일 소스(셀프런) — 두 열의 수치가 같아야 정상.")
    print(f"측정: 각 {args.iterations}회 중간값(ms), CV 파이프라인만 포함(캡처 비용 제외)\n")

    frames = make_frames()
    old_cls = load_detector(old_source, "bench_detector_old").MapUiDetector
    new_cls = load_detector(new_source, "bench_detector_new").MapUiDetector

    rows = {}
    for tag, cls in (("old", old_cls), ("new", new_cls)):
        bench = Bench(cls, frames, args.iterations)
        bench.closed_like("closed_uniform", frames["closed_uniform"])
        for i in (1, 2, 3):
            bench.closed_like(f"world_{i}", frames[f"world_{i}"])
        bench.open_first()
        bench.open_locked()
        bench.open_drag()
        bench.res2560()
        bench.exclusion()
        rows[tag] = bench.rows

    # 참고: minimap.step 비용(지도 닫힘 절전 상태의 남은 per-frame 비용 평가용)
    tracker = MinimapTracker()
    for _ in range(3):
        tracker.step(frames["world_1"])
    minimap_ms = Bench._median(lambda: tracker.step(frames["world_1"]), args.iterations)

    labels = ["closed_uniform/detect", "closed_uniform/precheck",
              "world_1/detect", "world_1/precheck",
              "world_2/detect", "world_2/precheck",
              "world_3/detect", "world_3/precheck",
              "map_open_first(풀스윕)", "map_open_locked(빠른길)",
              "map_open_drag(잠금스윕)", "map_open_2560(풀스윕)",
              "exclusion_1회차", "exclusion_2회차+"]
    print("[케이스별 중간값 ms]")
    print(f"{'케이스':<26} {'old':>9} {'new':>9}   {'new.precheck':>12}")
    for label in labels:
        if label.endswith("precheck"):
            continue
        pc = rows["new"].get(f"{label.split('/')[0]}/precheck") if "/" in label else None
        print(f"{label:<26} {fmt(rows['old'].get(label)):>9} "
              f"{fmt(rows['new'].get(label)):>9}   {fmt(pc):>12}")
    print(f"{'minimap.step (참고)':<26} {minimap_ms:>9.2f} {'':>9}   {'':>12}")

    def closed_ref(tag, key) -> float | None:
        vals = [v for k, v in rows[tag].items()
                if k in ("closed_uniform/detect", "world_1/detect", "world_2/detect", "world_3/detect")]
        return max(vals) if vals else None

    def precheck_ref() -> float | None:
        vals = [v for k, v in rows["new"].items() if k.endswith("/precheck")]
        return max(vals) if vals else None

    old_closed, new_closed = closed_ref("old", "detect"), closed_ref("new", "detect")
    pre = precheck_ref()
    old_fast = rows["old"].get("map_open_locked(빠른길)")
    new_fast = rows["new"].get("map_open_locked(빠른길)")
    old_drag = rows["old"].get("map_open_drag(잠금스윕)")
    new_drag = rows["new"].get("map_open_drag(잠금스윕)")

    print("\n[상태별 예상 CPU 부하 — 한 코어 기준 %, 캡처 비용 미포함(측정 불가, CV 파이프라인만)]")
    print("닫힘 계열 수치는 균일+월드 3종의 최대 중간값(보수적)이다.")
    print(f"{'상태':<20} {'신규 파이프라인':>28}   {'기존 파이프라인':>28}")
    summary = [
        ("지도 닫힘 절전", pct(pre, HZ[("지도 닫힘 절전", "new")]), pct(old_closed, HZ[("지도 닫힘 절전", "old")])),
        ("지도 닫힘 최근 2초", pct(new_closed, HZ[("지도 닫힘 최근 2초", "new")]), pct(old_closed, HZ[("지도 닫힘 최근 2초", "old")])),
        ("미니맵 이동 중", pct(pre, HZ[("미니맵 이동 중", "new")]), pct(old_closed, HZ[("미니맵 이동 중", "old")])),
        ("지도 열림 정지", pct(new_fast, HZ[("지도 열림 정지", "new")]), pct(old_fast, HZ[("지도 열림 정지", "old")])),
        ("지도 드래그", pct(new_drag, HZ[("지도 드래그", "new")]), pct(old_drag, HZ[("지도 드래그", "old")])),
    ]
    for state, new_cell, old_cell in summary:
        print(f"{state:<20} {new_cell:>28}   {old_cell:>28}")
    if pre is None:
        print("precheck 없음: '지도 닫힘 절전/미니맵 이동 중'의 신규 열은 새 detector에 precheck가 생긴 뒤 다시 돌려 채운다.")
    print(f"{'참고 minimap.step':<20} {pct(minimap_ms, 10):>28}   {'(지도 닫힘 상태 잔여 per-frame 비용, 파이프라인 공통)':>28}")


if __name__ == "__main__":
    main()
