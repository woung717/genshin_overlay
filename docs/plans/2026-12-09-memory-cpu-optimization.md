# 메모리·CPU 절감 — 2026-12-09

> 범위: Python 엔진의 메모리 개선 4항목, CPU 개선 1·2항목
> 관련 코드: `app/engine/matcher.py`, `app/engine/engine_main.py`
> 검증: `npm run test:engine` 226 passed / 2 skipped, `npm test` 398 passed

## 배경

Go 마이그레이션을 검토했지만, 엔진 메모리의 대부분은 Python 인터프리터가 아니라
SIFT descriptor/FLANN 인덱스와 층(floor) 참조 캐시였다. 같은 데이터를 Go로
옮겨도 OpenCV C++ 메모리는 그대로 필요하므로, 먼저 Python 안에서 수명과
해상도를 줄였다.

측정 전 기준(실행 중 엔진): physical footprint **1.2GB**, peak 1.4GB.
`AtlasMatcher` 초기화만 600MB, floor 참조 8개 캐시 시 966MB,
32개면 1.64GB까지 증가했다.

## 메모리 변경

### 1. Floor 참조 이미지 축소 + LRU 바이트 예산

- `FloorResolver._resize_reference()`가 SIFT 입력을 최대 480px로 줄인다.
  rect 매핑은 리사이즈된 이미지 크기를 기준으로 하므로 atlas 좌표는 그대로다.
- 캐시를 `OrderedDict` LRU로 바꾸고 **최대 12개 / 96MB(추정)** 로 제한했다.
  (`GENSHIN_OVERLAY_FLOOR_MAX_SIDE`, `..._CACHE_ENTRIES`, `..._CACHE_BYTES`로 조정)
- 맵이 닫힐 때는 로컬/anchor 캐시만 비우고 floor 참조는 12개 LRU로 유지한다.
  참조가 이미 작아졌으므로 매번 다시 만드는 CPU를 피한다. 캡처 중지 시
  `release_floor_index()`가 floor 참조까지 해제한다.

측정(같은 8개 후보 floor):

| 항목 | 이전 | 이후 |
|---|---:|---:|
| Floor 참조 8개 준비 후 RSS(리졸버 단독) | 891.6MB | **177.5MB** |
| 8개 후보 준비 시간 | 421ms | **178ms** |
| 전체 matcher + 8개 참조 RSS | 1.2GB+ | **714.8MB** |

480px에서도 `372/373` 실제 층 자산 구분과 16개 표본 층 식별 테스트가 통과했다.
(작은 rect 하나는 원래부터 화면에 충분히 보이지 않아 실패)

### 2. Floor index 지연 로드 + descriptor 해제

- `AtlasMatcher`가 시작할 때 `floor_index.npz`(100MB)와 FLANN 트리를 만들지 않는다.
- `ensure_floor_index()`가 첫 지도 매칭 때 로드하며, SIFT query와 병렬로 시작한다.
- `warm_floor_index()`를 캡처 시작 시 백그라운드로 제출해 첫 지도 열기 지연을 줄인다.
- `background_reanchor=False`(프로덕션 엔진 설정)이면 트리 학습 후 원본
  descriptor 100MB를 즉시 해제한다.
- `app.stop_capture`에서 `release_floor_index()`로 트리까지 해제한다.

| 상태 | 이전 | 이후 |
|---|---:|---:|
| 앱 시작~캡처 전 matcher RSS | ~600MB | **237MB** |
| 캡처 중 floor index 로드 후 | ~600MB | ~598MB (동일 수준, lazy) |
| 캡처 중지 후 보유 인덱스 | floor index 유지 | floor index 해제 |

### 3. Anchor matcher 중복 트리 해제

- `background_reanchor`가 켜진 개발/벤치마크 설정에서만 생기는 중복 FLANN
  트리(+359MB)를 `release_caches()`/`close()`가 해제하도록 했다.
- 프로덕션 엔진은 `background_reanchor=False`라 원래 이 비용이 없지만,
  개발 도구에서 맵을 닫은 뒤 메모리가 남지 않게 한다.

### 4. 인덱스 로드 복사 제거

- `load_index()`의 `.astype(np.float32)`를 `np.asarray(..., dtype=np.float32)`로
  바꿔 이미 float32인 150MB 블록을 불필요하게 복사하지 않는다.

> 참고: macOS allocator는 큰 C++/NumPy 블록을 해제해도 RSS high-water를
> 즉시 돌려주지 않는다. 따라서 `release_*` 직후 Activity Monitor 숫자가 바로
> 떨어지지는 않을 수 있다. 대신 **세션 중 증가 상한**이 크게 낮아진다.

## CPU 변경

### 1. OpenCV 스레드 수 제한

- `engine_main.configure_cv_threads()`가 기본 `GENSHIN_OVERLAY_CV_THREADS=2`로
  `cv2.setNumThreads()`를 설정한다.
- 기존 기본값은 14스레드였다. 작은 템플릿 매칭을 코어 전체로 펼치면 총 CPU와
  efficiency core wake-up이 커진다.
- 3456px fixture 측정(median):

| 스레드 | map detect | world precheck | map match |
|---:|---:|---:|---:|
| 1 | 28.34ms | 37.20ms | 393.1ms |
| 2 | 5.26ms | 14.55ms | 208.4ms |
| 4 | 5.14ms | 13.04ms | 225.4ms |
| 14 | 4.99ms | 13.68ms | 226.8ms |

2스레드는 14스레드와 wall time이 거의 같고, 총 CPU 시간은 precheck 기준
29.02→28.05ms로 소폭 낮다. 1스레드는 지나치게 느려 사용하지 않는다.

### 2. 미니맵 추적과 지도 열림 precheck 분리

- 미니맵 live일 때 `_frame_interval()`은 계속 20fps를 유지한다.
- 하지만 `_process()`의 저가 `precheck`는 별도 간격(100ms=10fps)으로 제한했다.
  기존에는 20fps마다 전체 프레임 템플릿 스윕이 돌았다.
- 지도 열림 감지 지연은 최대 100ms 추가되지만, 기존 첫 마커 표시가
  ~900ms인 점을 고려하면 체감 영향은 작다.

벤치마크 정책 모델(3456px, 2스레드, 1코어 대비):

| 항목 | 이전(20fps precheck) | 이후(10fps precheck) | 변화 |
|---|---:|---:|---:|
| 월드 미니맵 이동 CPU | 46.5% | **34.7%** | -25.2% |
| 큰 지도 정지 CPU | 3.96% | 4.12% | 측정 오차 |

참고로 기존 14스레드 + 20fps precheck(legacy 10fps 모델) 대비로는
월드 CPU가 103.3% → 34.7%로 줄지만, 이 수치에는 기존 정지 프레임 게이트
개선도 포함되어 있다. 이번 변경분만 분리하면 위 표의 -25%다.

지도 열림/첫 마커 지연은 20회 반복에서 각각 605.8→616.9ms,
804.4→833.1ms로 측정 오차 범위였다. Floor index는 캡처 시작 시
백그라운드로 681.7ms에 준비되며, 이 비용은 첫 지도 열기에서 보이지 않는다.

## 검증

```sh
cd app
npm run test:engine      # 226 passed, 2 skipped
npm test                 # 398 passed
npm run typecheck        # 통과
```

실제 앱은 재시작해야 새 엔진 코드가 적용된다. 현재 실행 중인
프로세스는 변경 전 코드를 유지한다.

## 후속 후보

- Floor 참조를 런타임 SIFT 대신 오프라인에서 미리 계산해 저장하면
  층 후보를 만들 때의 SIFT/이미지 디코드 피크를 없앨 수 있다.
- Floor index를 uint8 descriptor 또는 ORB 이진 descriptor로 저장하면
  로드/트리 메모리를 추가로 줄일 수 있다. 층 식별 정확도 회귀 검증 필요.
- `_local` 인덱스는 줌아웃 시 전역 인덱스에 가까운 크기가 될 수 있다.
  feature 수 상한을 두면 지도 열기 피크를 더 낮출 수 있다.
- 장시간 월드 플레이에서 floor index까지 일정 시간 후 해제하는 정책은
  다음 지도 열기 지연을 지불하므로, 실사용 로그로 trade-off를 확인한다.
