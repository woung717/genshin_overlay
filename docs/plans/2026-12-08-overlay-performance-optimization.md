# 오버레이 성능 최적화 계획 — 2026-12-08

> 상태: 구현·벤치마크 완료. 결과: `research/OVERLAY_PERFORMANCE_2026-12-08.md`
> 입력 자료: `화면 기록 2026-12-08 오전 10.58.47.mov`
> 목표: 지도/미니맵 마커 정확도, 화면 전환 반응, following 반응, 초기 표시 속도,
> 연산 처리량을 같은 테스트 셋과 같은 지표로 측정해 개선한다.
> 벤치마크/픽스처는 앱 런타임과 분리해 `research/benchmarks`, `research/fixtures`에 둔다.

---

## 0. 입력 영상 분석

| 항목 | 값 |
|---|---|
| 해상도 | `3456 × 2234` (16:10.34, 게임 창 전체) |
| 길이 | `19.77s` |
| 프레임 | 1103 (가변 240fps, 평균 약 55.8fps) |
| 주요 UI | 큰 지도, 오른쪽 상세 패널, 월드 HUD, 좌상단 미니맵 |

### 구간

| 시간 | 씬 | 용도 |
|---|---|---|
| `0.0 ~ 1.1s` | 월드 + 미니맵 | 미니맵 정지 상태 |
| `1.1 ~ 1.5s` | 큰 지도 열림 전환 | 초기 마커 표시 속도 |
| `1.5 ~ 15.2s` | 큰 지도 정지 | 마커 위치 정확도, 패널 전환 |
| `~7.3s`, `~9.5s`, `~11.8s`, `~14.1s` | 상세 패널 열림/닫힘/전환 | 패널 상태에서 마커 유지·숨김 |
| `15.2 ~ 15.5s` | 큰 지도 닫힘 전환 | 마커 숨김 지연 |
| `15.5 ~ 19.8s` | 월드 + 미니맵, 캐릭터 이동 | 미니맵 정확도, following 반응 속도 |

### 예비 측정

- 큰 지도 SIFT 위치 인식: **112 ~ 205ms/프레임** (3456px 입력, 1280px 쿼리 기준)
- 큰 지도 정합 affine residual: 약 **0.16px** (쿼리 좌표계)
- 큰 지도 화면에는 워프 아이콘 약 10개가 보이며, 화면 중심에서 최대 약 1,500px
  떨어진 지점까지 ground truth를 확보할 수 있다.
- 영상의 큰 지도는 한 가지 pose(중심·배율)가 대부분이므로, 원거리 오차 검증은
  워프 아이콘의 radial bucket과 아틀라스 크롭 기반 합성 stress case를 함께 사용한다.

---

## 1. 공통 테스트 셋과 벤치마크

### 1.1 테스트 셋 위치

```
research/fixtures/live-2026-12-08/
  manifest.json          # 씬, 프레임, 해상도, 타임스탬프, truth 경로
  frames/                # 큰 지도/전환/월드 key frame (원본 해상도 PNG)
  minimap/               # walking 구간 미니맵 크롭 (원본 해상도, JPEG q95)
  truth/
    map_warps.json       # 프레임별 게임 워프 아이콘 화면 좌표
    minimap_pose.json    # 프레임별 미니맵→아틀라스 정합 truth
```

- 큰 지도 key frame은 위치 정확도 측정을 위해 **PNG 원본 해상도**로 보관한다.
- following 측정용 미니맵 크롭은 좌상단 미니맵 영역만 잘라 용량을 줄인다.
- 영상 원본(약 196MB)은 저장소에 커밋하지 않는다. fixture는 재생성 스크립트와
  manifest를 함께 두어 원본에서 언제든 다시 만들 수 있게 한다.

### 1.2 Ground truth

#### 큰 지도 워프 아이콘

1. 게임 화면에서 워프 아이콘을 템플릿 매칭 + NMS로 검출한다.
2. 각 아이콘을 `marker_cache`의 `label_id=3`(워프 포인트) 좌표와 최근접 매칭한다.
3. 자동 매칭 결과를 프레임별로 수동 검증해 `truth/map_warps.json`에 고정한다.
4. 아이콘의 실제 기준점이 **핀 끝(tip)** 인지 **아이콘 중심**인지 확인해 기록한다.

#### 미니맵 truth

1. 게임 미니맵 크롭을 아틀라스와 SIFT/위상 상관으로 독립 정합한다.
2. 프레임별 `미니맵 px → 아틀라스 px` 배율과 중심을 저장한다.
3. 앱의 `minimapAnchor + dx/dy` 추적 결과와 비교해 위치 오차와 following lag를
   분리 측정한다.
4. 미니맵에 보이는 워프 아이콘은 별도로 검출해 마커 표시 위치의 화면 기준
   ground truth로 사용한다.

### 1.3 벤치마크 지표

| 목표 | 지표 | 단위 |
|---|---|---|
| 큰 지도 정확도 | 워프 아이콘 기준 마커 오차 p50/p95/max, radial bucket별(<400, 400~800, >800px) | capture px, DIP |
| 미니맵 정확도 | 워프 아이콘/아틀라스 truth 기준 마커 오차 p50/p95 | capture px |
| 숨김 지연 | 지도 UI 소실 첫 프레임 → 마커 숨김 broadcast까지 | ms |
| 초기 표시(큰 지도) | 지도 열림 고신뢰 프레임 → 첫 마커 paint까지 | ms |
| 초기 표시(미니맵) | 지도 닫힘/월드 복귀 프레임 → 첫 미니맵 마커 paint까지 | ms |
| Following | 실제 미니맵 변위 대비 앱 shift의 cross-correlation lag, 방향 전환 오차, jitter | ms, px |
| 연산량 | capture/detect/motion/match/minimap 단계별 ms/프레임, CPU 사용률, p95 비용 | ms, % |

### 1.4 벤치마크 하네스

- 새 파일: `research/benchmarks/overlay-performance.py`
- 입력: `research/fixtures/live-2026-12-08/manifest.json`
- 출력: `baseline.json`, `after.json`, `summary.md`
- 재생 모드
  - `--mode map`: 프레임별 detector → motion → matcher → projection을 실제 엔진과
    동일한 순서로 실행
  - `--mode minimap`: 미니맵 크롭 시퀀스로 tracker/calibrator 재생
  - `--mode latency`: 지도 열림/닫힘 전환 프레임을 10/15/20fps 가정으로 재생
  - `--mode compute`: 단계별 시간과 cProfile 통계 수집
- 기존 `app/benchmarks/zoom-alignment.py`, `live-tracking.py`의 엔진 구성 방식을
  재사용한다.

---

## 2. 목표별 조사·최적화

### A. 큰 지도 마커 위치 정확도 (워프 기준)

사용자 관찰: **중앙에서 멀어질수록 일치도가 떨어진다.**

#### 조사

1. **게임 지도 ↔ 아틀라스 정합 잔차**
   - SIFT 대응점의 affine residual을 화면 radial bucket별로 분리한다.
   - similarity affine으로 충분한지, full affine/호모그래피가 필요한지 비교한다.
   - 현재 `fit_pairs()`는 `estimateAffinePartial2D`를 사용한다
     (`app/engine/matcher.py`).

2. **HoYoLAB 좌표 ↔ 실제 게임 아이콘**
   - 현재 변환: `atlas = remote * 0.5 + HOYOLAB_ATLAS_OFFSETS[map_id]`
     (`app/electron/browser-focus.ts`).
   - 워프 아이콘 ground truth로 per-map scale/offset(또는 6-param affine)을 피팅한다.
   - 오차가 화면 중심이 아니라 **HoYoLAB 변환 원점에서의 거리**에 비례하는지
     확인한다. 이 경우 저장 좌표를 직접 변경하지 않고 표시 시점 보정 테이블을
     적용해 HoYoLAB sync 의미를 보존한다.

3. **렌더러 좌표 변환**
   - atlas → capture px → DIP 변환(`app/electron/projection.ts`)과 3456px 캡처 /
     1920px 기준 배율 차이를 검증한다.
   - 패널/HUD clipping이 마커 위치를 자르는지, 위치 자체를 바꾸는지 분리한다.

4. **아이콘 앵커 의미**
   - 게임 워프 핀의 기준점과 오버레이 원 중심의 시각적 오프셋을 측정한다.
   - 필요하면 마커 렌더링에 앵커 오프셋을 적용한다.

#### 최적화 후보

- per-map 워프 기준 보정 테이블(scale/offset 또는 full affine)
- 필요 시 `estimateAffinePartial2D` → full affine 전환
- 마커 앵커 오프셋 보정
- 원거리 마커 회귀 테스트 추가

#### 관련 파일

- `app/engine/matcher.py`
- `app/electron/browser-focus.ts`
- `app/electron/projection.ts`
- `app/electron/main.ts` (`activeMarkerPose`, `pushMarkers`)

---

### B. 화면 변경 시 마커 빠른 숨김

#### 조사

- `지도 UI 소실 첫 프레임 → detector.close_frames > 0 → markers:set [] → overlay hide`
  구간을 프레임 단위로 계측한다.
- 다음 경우를 분리한다.
  - 지도 닫기 애니메이션 시작
  - 상세 패널 닫힘
  - 월드 HUD로 완전히 전환된 프레임
- 10fps 폴링 자체의 지연과 검출 비용을 분리한다.
- 현재 `MapUiDetector`의 `open_frames_required=4`, `close_frames_required=5`,
  `neutral_frames_required=6` 히스테리시스가 숨김에 미치는 영향을 측정한다
  (`app/engine/detector.py`).

#### 최적화 후보

- **시각적 숨김은 첫 증거 소실 프레임에 즉시** 수행하고, 닫힘 상태 확정은 기존
  히스테리시스로 유지한다.
- 지도 열림 상태에서 close 앵커만 싸게 확인하는 고속 경로를 추가한다.
- 숨김 broadcast를 SIFT/검증 작업보다 먼저 보내도록 `_process`/`step` 순서를 보장한다.
- 지도 닫힘 전환 중에는 폴링 간격을 일시적으로 단축한다.
- 고신뢰 열림 증거가 있는 프레임에서만 즉시 숨김을 적용해 오탐을 막는다.

#### 관련 파일

- `app/engine/detector.py`
- `app/engine/engine_main.py`
- `app/electron/main.ts` (`handleDetection`)

---

### C. 미니맵 마커 위치 정확도

#### 조사

- 미니맵 원 비율(`CENTER_X_RATIO=0.0875`, `CENTER_Y_RATIO=0.06510`,
  `RADIUS_RATIO=0.05208`, `app/engine/minimap_tracker.py`)을 실제 3456×2234
  화면의 원 검출 결과와 비교한다.
- 오차를 다음으로 분해한다.
  - 큰 지도에서 잡은 앵커 오차
  - 자동 보정 배율 오차
  - 누적 dx/dy drift
  - 플레이어 화살표 검출 오차
- 지도/층별 저장 배율과 실제 미니맵 지형 배율을 워프 아이콘 기준으로 비교한다.
- 시간에 따라 drift가 커지는지 확인한다.

#### 최적화 후보

- 미니맵 원/중심을 해상도별로 실측 보정
- 지도 닫힘 직후 첫 프레임에서 배율 보정 즉시 시도
- 저빈도(2~5초) 미니맵↔아틀라스 keyframe 정합으로 누적 drift 보정
- 플레이어 화살표 검출을 앵커 갱신에 더 안정적으로 활용
- 층/지도별 보정값 검증 테스트 추가

#### 관련 파일

- `app/engine/minimap_tracker.py`
- `app/engine/minimap_calibrator.py`
- `app/engine/player_marker.py`
- `app/electron/minimap.ts`
- `app/electron/main.ts` (`handleMinimap`)

---

### D. 미니맵 following 반응 속도

현재 미니맵은 10fps로 추적하고, 매 프레임 `goodFeaturesToTrack` + 양방향 LK를
수행한다. 렌더러는 `markers:shift`를 받아 Pixi 컨테이너와 DOM 히트 레이어를 함께
이동한다.

#### 조사

- 60fps 월드 구간에서 실제 미니맵 변위 truth와 앱 `dx/dy`의 cross-correlation lag를
  측정한다.
- 엔진 10fps, `_flow_delta` 비용, IPC, renderer 반영 단계별 지연을 분해한다.
- 방향 전환·정지 시 overshoot/jitter를 측정한다.
- `minimapRosterShift` fast path가 실제로 사용되는 비율을 확인한다
  (`app/electron/main.ts`).

#### 최적화 후보

- 미니맵 추적을 **20~30fps 경량 경로**로 분리
  - 특징점 수 축소
  - 이전 프레임 특징점 재사용, inlier 충분 시 재검출 생략
  - 작은 `winSize`/`maxLevel`
- 렌더러에서 속도 추정 + **60fps 예측/보간**(One Euro filter, 예측 상한)
- shift broadcast를 상태 broadcast와 분리해 즉시 전송
- 큰 점프/텔레포트 시 예측 즉시 리셋
- 예측은 정확도 가드(최근 inlier/response)가 있을 때만 활성화

#### 관련 파일

- `app/engine/minimap_tracker.py`
- `app/engine/engine_main.py` (`_frame_interval`)
- `app/electron/main.ts` (`pushMarkers`, `markers:shift`)
- `app/src/overlay/MarkerCanvas.tsx`

---

### E. 큰 지도/미니맵 초기 마커 표시 속도

#### 현재 예상 지연 경로

- 큰 지도
  1. 지도 UI 4프레임 확정(10fps)
  2. motion settle 20ms
  3. SIFT 112~205ms
  4. post-match 재캡처/검증(detector + motion)
  5. SQLite roster 조회
  6. Pixi/DOM 렌더
- 미니맵
  1. 지도 닫힘 후 `_minimap_resume_at` 0.35s 유예
  2. tracker warmup 2프레임
  3. calibrator 시도(최대 0.8s 간격)
  4. anchor/scale 준비 후 첫 마커

#### 최적화 후보

- 큰 지도 열림을 고신뢰 2프레임으로 단축
- 열림 확정 프레임에서 바로 SIFT 시작
- post-match 검증은 비동기로 돌리고, 동일 프레임이면 재캡처 생략
- 지도 세션 간 local SIFT index/roster 캐시 유지
- 같은 map/floor의 마지막 pose가 있으면 검증 중 임시 표시
- 미니맵은 지도 닫힘 직후 보존 앵커 + 저장 배율로 **즉시 표시**, 보정은
  백그라운드 적용
- 아이콘 텍스처/Pixi pool 사전 준비

#### 관련 파일

- `app/engine/engine_main.py`
- `app/engine/detector.py`
- `app/electron/main.ts` (`handleDetection`, `handleMinimap`)
- `app/src/overlay/MarkerCanvas.tsx`
- `app/src/overlay/icon-assets.ts`

---

### F. 연산 처리량 최소화

#### 프로파일링 대상

- 큰 지도 정지 상태에서 매 프레임 도는 `MapUiDetector.detect` 템플릿 스윕
- `MotionGate.observe` LK
- 미니맵 `goodFeaturesToTrack` + 양방향 LK
- SIFT/FLANN, post-match 재캡처
- 불필요한 broadcast/React/Pixi 갱신
- 미리보기 JPEG 생성

#### 최적화 후보

- **변화 없는 프레임 게이트**
  - 축소 grayscale signature/hash로 정지 프레임을 감지
  - detector/motion/minimap heavy path 생략
  - 주기적 안전 검사는 유지
- 지도 열림 정지 시 full detect는 2~5fps, close 앵커 확인은 매 프레임 저비용
- 미니맵 특징점 재사용, 불필요한 full detect 제거
- post-match 검증을 프레임 변화가 있을 때만 수행
- 미리보기 JPEG 생성 주기/조건 최적화
- broadcast 병합 및 중복 `pushMarkers` 제거
- OpenCV 스레드/해상도 튜닝은 측정 후 적용

#### 관련 파일

- `app/engine/engine_main.py`
- `app/engine/detector.py`
- `app/engine/motion_gate.py`
- `app/engine/minimap_tracker.py`
- `app/electron/main.ts`

---

## 3. 서브에이전트 역할 (최대 3개)

| 역할 | 담당 | 산출물 |
|---|---|---|
| **A. Testset/Truth** | 프레임 추출, 씬 manifest, 워프 아이콘 검출·수동 검증, 벤치마크 하네스 골격 | `research/fixtures/live-2026-12-08/*`, `research/benchmarks/overlay-performance.py` |
| **B. Profiling** | baseline 단계별 CPU/지연 측정, 숨김·초기 표시·following 병목 분해 | `baseline.json`, 프로파일 리포트 |
| **C. Accuracy Analysis** | 큰 지도/미니맵 변환 모델 피팅, radial error 분석, 미니맵 truth 비교 | `truth/*.json`, 분석 리포트 |

- 서브에이전트는 프로덕션 코드를 수정하지 않고 분석·측정 산출물만 만든다.
- 프로덕션 코드 수정, 통합, 최종 벤치마크는 메인 에이전트가 수행한다.
- 같은 파일을 동시에 수정하지 않도록 작업 디렉터리를 분리한다.

---

## 4. 진행 순서

1. **Phase 0 — Baseline**
   - 테스트 셋/fixture 생성
   - truth 작성 및 검증
   - 벤치마크 하네스 구현
   - 현재 수치 `baseline.json` 저장
2. **Phase 1 — 정확도**
   - 큰 지도 워프 오차 원인 분리 및 수정
   - 미니맵 정확도 수정
3. **Phase 2 — 지연**
   - 지도 닫힘 숨김 지연 개선
   - 큰 지도/미니맵 초기 표시 속도 개선
4. **Phase 3 — Following**
   - 20~30fps 경량 미니맵 추적
   - 60fps 예측/보간
5. **Phase 4 — 연산량**
   - 정지 프레임 게이트
   - 캐시/폴링 적응/브로드캐스트 병합
6. **Phase 5 — 회귀 검증**
   - `npm test`
   - `npm run test:engine`
   - `npm run typecheck`
   - fixture selftest
7. **Phase 6 — 최종 보고**
   - 항목별 baseline → after → 개선율 표

---

## 5. 목표치

Phase 0 baseline 측정 후 현실적인 수치로 확정하되, 1차 목표는 다음과 같다.

| 항목 | 1차 목표 |
|---|---|
| 큰 지도 워프 마커 오차 p95 | ≤ 6px (3456px 캡처 기준) |
| 원거리(>800px) 오차 p95 | 근거리와 동등 수준, radial 증가 없음 |
| 지도 닫힘 → 마커 숨김 p95 | ≤ 120ms |
| 미니맵 워프 마커 오차 p95 | ≤ 5px |
| 미니맵 following lag p95 | ≤ 80ms |
| 큰 지도 첫 마커 표시 p95 | ≤ 700ms |
| 미니맵 첫 마커 표시 p95 | ≤ 250ms |
| 큰 지도 정지 CPU/프레임 | -50% |
| 월드 미니맵 CPU/프레임 | -35% |

---

## 6. 최종 보고 형식

| 항목 | Baseline | After | 개선 |
|---|---:|---:|---:|
| 큰 지도 워프 오차 p50/p95 | 측정 예정 | 측정 예정 | % |
| 원거리(>800px) 오차 p95 | 측정 예정 | 측정 예정 | % |
| 지도 닫힘 → 마커 숨김 p50/p95 | 측정 예정 | 측정 예정 | % |
| 미니맵 워프 오차 p50/p95 | 측정 예정 | 측정 예정 | % |
| 미니맵 following lag p50/p95 | 측정 예정 | 측정 예정 | % |
| 큰 지도 첫 마커 표시 p50/p95 | 측정 예정 | 측정 예정 | % |
| 미니맵 첫 마커 표시 p50/p95 | 측정 예정 | 측정 예정 | % |
| 큰 지도 정지 CPU/프레임 | 측정 예정 | 측정 예정 | % |
| 월드 미니맵 CPU/프레임 | 측정 예정 | 측정 예정 | % |

추가로 다음을 함께 기록한다.

- 측정 환경(해상도, DPI, 캡처 방식, Python/OpenCV 버전)
- 테스트 셋 프레임 수와 ground truth 개수
- 변경 전후 p50/p95/max 및 radial bucket 표
- 회귀 테스트 결과
- 적용하지 못한 항목과 이유

---

## 7. 리스크와 대응

| 리스크 | 대응 |
|---|---|
| 영상의 큰 지도가 한 pose뿐이라 원거리 정확도 표본 부족 | 워프 아이콘 radial bucket + 아틀라스 크롭 합성 stress case 병행 |
| 워프 아이콘 검출이 다른 HUD 아이콘과 혼동 | 수동 검증 truth 고정, 템플릿 마스크/NMS 사용 |
| HoYoLAB 좌표 보정이 sync 의미를 훼손 | 저장 좌표 대신 표시 시점 보정 테이블 우선 |
| following 예측이 정지 시 jitter 유발 | 예측 상한 + 속도 deadband + One Euro filter |
| 숨김 즉시화로 월드 HUD 오탐 | 고신뢰 지도 열림 증거가 있을 때만 단일 프레임 숨김 |
| 캐시 유지로 지도/층 전환 오탐 | map_id/floor/해상도 키로 캐시 무효화 |
| 테스트 셋 용량 증가 | key frame만 PNG, 이동 구간은 미니맵 크롭만 보관 |

---

## 8. 참고 코드 맵

| 영역 | 파일 |
|---|---|
| 엔진 루프/상태 | `app/engine/engine_main.py` |
| 지도 UI 검출 | `app/engine/detector.py` |
| 아틀라스 정합 | `app/engine/matcher.py` |
| 모션 게이트 | `app/engine/motion_gate.py` |
| 미니맵 추적 | `app/engine/minimap_tracker.py` |
| 미니맵 보정 | `app/engine/minimap_calibrator.py` |
| 플레이어 마커 | `app/engine/player_marker.py` |
| 마커 투영/포즈 | `app/electron/projection.ts`, `app/electron/minimap.ts` |
| 앱 상태/브로드캐스트 | `app/electron/main.ts` |
| 마커 렌더 | `app/src/overlay/MarkerCanvas.tsx`, `app/src/overlay/storeSync.ts` |
| HoYoLAB 좌표 변환 | `app/electron/browser-focus.ts` |
| 기존 벤치마크 | `app/benchmarks/*.py` |
| 기존 테스트 | `app/tests/*.test.ts`, `app/engine/tests/*` |
