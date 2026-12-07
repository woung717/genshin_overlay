"""detect 골든 재생성 — 반드시 '기준' detector(기본: git HEAD)로만 골든을 만든다.

사용법:
  .venv/bin/python app/engine/tests/regen_goldens.py
      `git show HEAD:app/engine/detector.py` 를 임시 파일로 추출해 importlib로
      로드하고, 코퍼스(테스트 모듈의 build_cases)를 실행해
      app/engine/tests/data/golden_detect.json 을 (재)생성한다.
  옵션:
    --output PATH   골든 출력 경로(기본: app/engine/tests/data/golden_detect.json)
    --ref REF       git ref(기본: HEAD)
    --detector PATH git 없는 환경에서 기준 detector.py 파일을 직접 지정.
                    (예: 다른 체크아웃에서 복사한 파일)

주의:
  - 작업 디렉터리의 detector.py로 골든을 만들면 안 된다. 골든은 '변경 전' 기준이어야
    검증 대상(변경 후 detector)과 비교할 수 있다.
  - 생성 후 test_detect_differential.py 가 통과하는지 반드시 확인할 것(하네스 셀프체크).
  - 코퍼스를 두 번 실행해 결과가 완전히 같은지(결정성) 확인한 뒤에만 파일을 쓴다.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import importlib.util
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

TESTS = pathlib.Path(__file__).resolve().parent
ROOT = TESTS.parents[2]
DEFAULT_OUTPUT = TESTS / "data" / "golden_detect.json"

sys.path.insert(0, str(TESTS))
sys.path.insert(0, str(TESTS.parent))
import test_detect_differential as corpus_mod  # noqa: E402


def detector_from_git(ref: str) -> tuple[bytes, str, str]:
    """`git show REF:app/engine/detector.py` 로 기준 소스와 HEAD 커밋을 얻는다."""
    show = subprocess.run(["git", "show", f"{ref}:app/engine/detector.py"],
                          cwd=ROOT, capture_output=True)
    if show.returncode != 0:
        raise SystemExit(
            f"git show {ref}:app/engine/detector.py 실패 (rc={show.returncode}): "
            f"{show.stderr.decode(errors='replace').strip()}\n"
            "git 없는 환경이면 --detector PATH 로 기준 detector를 직접 지정하세요."
        )
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT,
                          capture_output=True, text=True)
    commit = head.stdout.strip() if head.returncode == 0 else f"(ref {ref})"
    return show.stdout, commit, f"{ref}:app/engine/detector.py"


def detector_from_file(path: pathlib.Path) -> tuple[bytes, str, str]:
    return path.read_bytes(), "(--detector 파일 지정)", str(path)


def load_detector_module(source: bytes, module_name: str):
    """소스를 임시 파일에 쓰고 importlib로 임의 이름 로드. detector.py는 cv2/numpy만
    임포트하는 독립 모듈이라 어떤 이름으로든 로드할 수 있다."""
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="golden_detector_"))
    try:
        path = tmp / "detector.py"
        path.write_bytes(source)
        spec = importlib.util.spec_from_file_location(module_name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="detect 골든 재생성(기준: git HEAD detector)")
    parser.add_argument("--output", default=str(DEFAULT_OUTPUT))
    parser.add_argument("--ref", default="HEAD")
    parser.add_argument("--detector", default=None,
                        help="git 없는 환경에서 기준 detector.py 직접 지정")
    args = parser.parse_args()

    if args.detector:
        source, commit, source_desc = detector_from_file(pathlib.Path(args.detector))
    else:
        source, commit, source_desc = detector_from_git(args.ref)
    if not source.strip():
        raise SystemExit("추출된 detector 소스가 비어 있다 — git ref/경로를 확인하세요.")
    sha = hashlib.sha256(source).hexdigest()

    module = load_detector_module(source, "golden_head_detector")
    detector_cls = getattr(module, "MapUiDetector", None)
    if detector_cls is None:
        raise SystemExit("기준 detector에 MapUiDetector가 없다 — 잘못된 파일을 지정했을 가능성")

    cases = corpus_mod.build_cases(corpus_mod.make_fixture())
    print(f"코퍼스: {len(cases)} 케이스")
    print(f"기준 detector: {source_desc} (HEAD 커밋: {commit}, sha256 {sha[:12]})")

    # 결정성 셀프체크: 같은 기준 detector로 두 번 돌려 정규화 결과가 완전히 같아야 한다.
    runs = [[corpus_mod.normalize(raw) for raw in corpus_mod.run_corpus(detector_cls, cases)]
            for _ in range(2)]
    if runs[0] != runs[1]:
        for i, (a, b) in enumerate(zip(runs[0], runs[1])):
            if a != b:
                print(f"  첫 실행과 둘째 실행이 케이스 {i}({cases[i]['id']})에서 다름:\n    {a}\n    {b}",
                      file=sys.stderr)
        raise SystemExit("두 번 실행 결과가 다르다 — 프레임 제조/detector가 비결정적이다. 골든을 만들면 안 된다.")

    entries = []
    for case, output in zip(cases, runs[0]):
        entries.append({"id": case["id"], "note": case["note"], **output})
    golden = {
        "meta": {
            "description": "git HEAD detector의 detect 출력 골든. test_detect_differential.py가 "
                           "작업 디렉터리 detector로 같은 코퍼스를 돌려 이 골든과 비교한다.",
            "head_commit": commit,
            "detector_source": source_desc,
            "detector_sha256": sha,
            "case_count": len(entries),
            "generated_at": datetime.datetime.now().isoformat(timespec="seconds"),
            "rounding": "score/좌표는 소수 3자리 반올림(플랫폼 부동소수 노이즈 방지)",
        },
        "cases": entries,
    }
    out = pathlib.Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(golden, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"골든 작성: {out} ({len(entries)} 케이스)")
    print("다음 단계: cd app && npm run test-engine  (또는 .venv/bin/python -m pytest "
          "app/engine/tests/test_detect_differential.py -q) 로 셀프체크 통과를 확인하세요.")


if __name__ == "__main__":
    main()
