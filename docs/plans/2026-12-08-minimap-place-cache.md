# 미니맵 장소 캐시(Place Cache) 구현 계획 — 2026-12-08

> 상태: **Phase 0~4 구현 완료**. 2×/3× 키프레임 저장·같은 레벨 매칭과
> 1×→2× 교차 레벨 복구까지 지원한다. 기준 버전: `v0.1.22`.
> 세션 메모리 캐시를 디스크에 영구 저장하며, 설정 `minimap.placeCache`가
> 개발 빌드에서 기본 켜짐, 패키지 빌드에서 기본 꺼짐이다.
> 관련 문서: `docs/plans/2026-12-08-minimap-dynamic-scale-correction.md`,
> `docs/plans/2026-12-08-overlay-performance-optimization.md`
> 목표: 큰 지도 또는 자동 보정으로 **위치가 검증된 미니맵 장면**을 캐시하고,
> 이후 같은 장면이 다시 나타나면 atlas 전체를 스캔하지 않고 캐시 매칭만으로
> 앵커를 복구해 마커를 표시한다.
> 원칙: **검증되지 않은 위치는 표시하지 않는다.** 캐시는 큰 지도 앵커를
> 대체하는 기능이 아니라, 이미 방문해 검증한 장소를 빠르게 다시 찾는 보조
> 수단이다.

---

## 0. 요약

- 현재 미니맵 위치는 `큰 지도에서 잡은 앵커 + 미니맵 dx/dy 누적`으로만
  유지된다. 앵커가 없거나 `lost`가 되면 큰 지도를 다시 열어야 한다.
- 앱이 저장하는 미니맵 관련 캐시는 **지도/층별 배율(`scaleByMap`)** 뿐이다.
  앵커·추적값·장면 특징점은 저장하지 않는다.
- 제안은 **검증된 장면 키프레임(place keyframe)** 캐시다.
  - 미니맵 크롭의 SIFT 특징점 + 그 중심의 atlas 좌표 + 배율 + map/floor를
    한 묶음으로 저장한다.
  - 앵커가 없거나 `lost`일 때만 현재 크롭을 캐시 키프레임들과 매칭한다.
  - 2프레임 연속 일치 + 품질 게이트를 통과할 때만 앵커를 복원한다.
  - atlas 전체를 주기적으로 스캔하지 않는다.
- 1차는 **세션 메모리 캐시**로 시작하고, 라이브 검증 후 **디스크 영구 캐시**로
  확장한다. 2×/3× 확대는 1차 범위에서 제외한다.
- 기대 효과:
  - 앱 재시작 후 이전에 방문한 장소에서 큰 지도 없이 마커 복구
  - 텔레포트로 떠났다가 다시 돌아온 장소에서 빠른 복구
  - 지도 닫힘 검증/자동 보정이 실패한 직후의 빈 화면 감소
- 비용:
  - 키프레임 1개 약 150~250KB(SIFT 300~500개), 200개 기준 약 30~50MB
  - 캐시 조회 1회 약 25~50ms, `lost`/앵커 없음 상태에서만 backoff로 실행

### 0.1 Phase 0~1 구현 결과 (2026-12-08)

- **Phase 0**: `minimap_tracker.py`에 `ratio_good`, `match_score`,
  `fit_similarity`를 모듈 수준으로 추출했다. 기존 `MinimapScaleChecker`와
  `match_close_terrain`은 같은 코어를 쓰며 동작·상수는 유지된다.
- **Phase 1**: `minimap_place_cache.py`에 세션 메모리 캐시를 추가했다.
  - 자동 보정 성공 프레임만 `source=calibration`으로 저장
  - 1× 키프레임만 저장(2×/3× 제외)
  - 전역 FLANN 인덱스로 키프레임 descriptor를 한 번에 매칭
  - inliers/reproj/rotation/zoom/score/center shift/모호성 게이트
  - lost 진입 후 1·2·4·8·15초 backoff, 0.6초 뒤 2차 확인
  - `engine.minimap.place` 전송, `app.minimap_anchor` ack 수신 후
    tracker 재기준화
- **앱**: `handleMinimapPlace` 적용/거부 규칙, `minimapPlaceAccepted` /
  `minimapPlacePose` 순수 함수, 앵커/배율 동기화(5초 스로틀), ack 직후
  lost 재전송을 흡수하는 0.5초 유예를 추가했다.
- **설정**: `minimap.placeCache`. 개발 빌드 기본 `true`, 패키지 빌드 기본
  `false`. 명시적으로 저장한 값이 있으면 그 값을 따른다.
- **검증**:
  - 엔진 186 passed / 2 skipped
  - 앱 328 passed, typecheck·build 통과
  - 실제 `live-2026-12-08` 1× 시퀀스 fixture 리플레이: 21/21 복구,
    위치 오차 p95 약 1.6 atlas px (목표 8px 이내)
- **남은 범위**: 추적 중 경로 저장(Phase 2), 디스크 영구 캐시(Phase 3),
  2×/3×·계측(Phase 4).

### 0.2 Phase 2~4 구현 결과 (2026-12-09)

- **Phase 2 — 경로 캐시 쓰기**
  - `app.minimap_anchor`에 `scale_verified`를 추가했다. 자동 보정/장소 캐시
    배율이거나 지도·층별 저장 배율이 있을 때만 true다.
  - 엔진이 앵커 수신 시점의 `dx/dy`·세션을 함께 보관하고, 정상 추적 중
    현재 atlas 위치를 계산해 2초/80 atlas px 간격으로 키프레임을 저장한다.
  - 수동 앵커, 장소 캐시 복원 앵커, 검증되지 않은 기본 배율은 경로 저장에서
    제외한다. 보정/닫힘 검증 직후에는 앱 앵커가 동기화될 때까지 저장을 멈춘다.
  - 큰 지도 앵커가 확정된 순간, 열기 직전 월드 프레임(close guard)도
    키프레임으로 저장한다.
- **Phase 3 — 디스크 영구 캐시**
  - `minimap_place_store.py`: `index.json` + 항목별 `.npz`, `index.lock`,
    임시 파일 + `os.replace()` 원자 쓰기.
  - atlas stamp 불일치/포맷 버전/손상 index는 `stale/`로 이동하고 빈 캐시로
    시작한다. 손상된 개별 항목은 건너뛴다.
  - `last_used_at` LRU, 30일 TTL, 256개/64MB 제한을 캐시와 저장소 양쪽에서
    적용한다. 원본 스크린샷은 저장하지 않는다.
  - 경로는 앱 데이터의 `minimap-places/`이며,
    `GENSHIN_OVERLAY_MINIMAP_PLACES`로 덮어쓸 수 있다.
  - 앱 재시작 직후처럼 추적은 정상이지만 앵커가 없을 때도 캐시 조회를
    시작해 큰 지도 없이 마커를 복구한다.
- **Phase 4 — 설정 UI/계측 (부분 완료)**
  - 설정 창에 `검증된 장소 캐시로 추적이 끊긴 마커 복구` 토글과 캐시
    키프레임 수/복구 횟수 상태를 추가했다.
  - 엔진 `engine.status`에 `minimap_place` 통계(entries/lookups/hits/
    restores/last_reason/disk)를 싣는다.
  - 2×/3× 키프레임 저장·매칭은 보류한다. 기존 상대 추적·큰 지도 보정을
    유지한다.
- **검증**:
  - 엔진 209 passed / 2 skipped
  - 앱 328 passed, typecheck·build 통과
  - 실제 1× fixture 리플레이 21/21, 위치 오차 p95 약 1.6 atlas px 유지
  - 저장소 왕복/손상/stamp 무효화/TTL/LRU/락 테스트 추가
- **남은 범위**: 저텍스처 fallback, threshold 자동 튜닝.
  Windows 패키지에서 디스크 캐시·경로 저장 라이브 검증 필요.

### 0.3 Phase 4 — 2×/3× 장소 캐시 복구 (2026-12-09)

- **원인**: 1× 키프레임의 배율을 그대로 적용하면 2×/3× 미니맵에서 마커가
  중심 쪽에 몰려 보인다. 기존 매칭 게이트도 1× 범위 밖을 `wrong_zoom`으로
  거부해 2×/3×에서는 캐시 복구 자체가 되지 않았다.
- **저장**: 1×/2×/3× 크롭을 모두 키프레임으로 저장한다. `zoom_level`은
  디스크 인덱스에 그대로 기록되며, 추적/큰 지도 앵커/자동 보정 경로 모두
  현재 배율 레벨로 저장한다.
- **매칭**: 같은 배율 레벨 키프레임을 우선한다. 1× 키프레임만 있는 장소는
  SIFT가 측정한 줌 비율로 2×까지 교차 레벨 복구하고, 3×는 실제 3× 키프레임이
  있을 때 복구한다(1× 크롭에서 3× 지형 특징을 복원하기에는 정보가 부족).
- **배율 보정**: 복원 결과의 atlas/capture 배율은 측정된 z를 그대로 쓰지 않고
  키프레임이 속한 1×/2×/3× 사다리로 스냅한다. 따라서 2×/3×에서 복원해도
  마커 투영이 현재 배율로 퍼져 보인다.
- **모호성**: 같은 장소의 여러 배율 키프레임이 동시에 맞아도 한 장소로 묶고,
  같은 레벨 키프레임을 대표 후보로 쓴다.
- **로그**: `minimap place cache add/candidate/emit`에 `zoom`, `entry_zoom`을
  남긴다.
- **캐시 삭제(2026-12-09)**: 설정 UI에 `장소 캐시 삭제` 버튼을 추가했다.
  `app.minimap_place_clear` 명령으로 엔진의 메모리 키프레임과
  `index.json`/`entries`/`stale` 파일을 모두 삭제하고, 엔진이 연결되지
  않았으면 앱이 캐시 디렉터리를 직접 비운다. 삭제 후 엔진 상태를 다시 보내
  UI의 키프레임 수가 즉시 0으로 갱신된다.
- **검증**: 합성 2×/3× 프레임, 같은 장소 다중 레벨 선호, 3× 디스크 왕복,
  캐시 삭제, 실픽스처 1× 시퀀스를 포함한 엔진 테스트 통과
  (215 passed / 2 skipped), 앱 329 passed.

---

## 1. 배경

### 1.1 현재 위치 결정 경로

```text
[큰 지도]
  capture → MapUiDetector(map_open) → AtlasMatcher
  → map_id / floor_id / affine / player(atlas)
  → 앱: minimapAnchor = player, scale = affine 배율

[월드]
  capture → MinimapTracker.step()
  → LK로 dx/dy 누적 (capture px)
  → MinimapScaleChecker가 1.5초마다 SIFT로 배율/위치 drift 보정
  → 앱: player = anchor - track × scale
  → player를 미니맵 원에 투영해 마커 표시

[지도 닫힘]
  → 엔진: 열기 직전 프레임 ↔ 첫 안정 월드 프레임 비교
  → 같은 지형: center_shift로 앵커 재기준화
  → 다른 지형: 텔레포트로 보고 lost, 앵커 폐기
  → 2.4초 자동 보정 실패 시 7.5초 앱 안전망이 앵커 폐기
```

### 1.2 현재 캐시의 범위

| 저장 대상 | 위치 | 수명 | 내용 |
|---|---|---|---|
| `MinimapTracker.reference` | 엔진 메모리 | 현재 세션 | 최근 프레임 + SIFT descriptor |
| `MinimapScaleChecker.reference` | 엔진 메모리 | 현재 세션 | 체커 기준 프레임 + descriptor |
| `minimap_calibrator.reference` | 엔진 메모리 | 지도 1세션 | 큰 지도 프레임 + affine |
| `scaleByMap` | 앱 settings(SQLite) | 영구 | map/floor별 미니맵 배율 |
| `minimapAnchor` / `minimapTrack` | 앱 main 메모리 | 세션 | 현재 위치·누적 이동량 |
| `marker_cache` | 앱 SQLite | 영구 | 마커 좌표 데이터(위치 캐시 아님) |

즉, **장소 → atlas 위치**를 저장하는 캐시는 없다. 앱을 재시작하거나
`lost`가 되면 이전에 방문한 장소라도 큰 지도를 다시 열어야 한다.

### 1.3 왜 단순 앵커 저장으로는 부족한가

- `minimapAnchor`만 디스크에 저장하면 앱 재시작 직후 마지막 위치를 표시할 수
  있다. 하지만 그 사이 게임에서 텔레포트했다면 **같은 map/floor의 전혀 다른
  장소**에 옛 마커가 표시된다.
- map/floor만 키로 캐시해도 같은 맵 안 텔레포트를 구분하지 못한다.
- 따라서 캐시 키에는 반드시 **미니맵 화면의 지형 특징**이 포함되어야 한다.

### 1.4 참고: atlas 절대 앵커의 이전 실험

`v0.1.20`에는 미니맵을 atlas 전체 인덱스에 직접 매칭하는 절대 앵커 기능이
있었다. 1× 실픽스처에서 21/21 성공, 기존 큰 지도 앵커와 0.1~0.2 atlas px
차이를 확인했지만, atlas 전체를 주기적으로 스캔하는 구조라 제거됐다.

이 계획은 그 매칭 코어(마스킹, SIFT, RANSAC, 2회 확인)를 재사용하되,
**검증된 장소 키프레임만** 대상으로 검색한다. 전체 atlas 스캔이 없고,
후보 수가 제한되어 오탐·비용·예측 가능성이 개선된다.

---

## 2. 목표와 비목표

### 2.1 목표

1. 큰 지도/자동 보정으로 검증된 미니맵 장면을 키프레임으로 저장한다.
2. 앵커가 없거나 `lost`일 때 캐시에서 현재 장소를 찾아 앵커를 복원한다.
3. 복원된 앵커로 마커를 표시하되, 오탐 가능성이 있으면 숨긴다.
4. 앱 재시작 후에도 방문한 장소를 기억한다(2단계).
5. 기존 큰 지도 앵커·상대 추적·닫힘 검증 구조를 깨지 않는다.

### 2.2 비목표

- 처음 가는 장소를 큰 지도 없이 인식하는 범용 atlas 검색
- atlas 전체를 주기적으로 스캔하는 절대 재앵커
- 수동 앵커(`manual`)를 자동으로 덮어쓰기
- 2×/3× 확대에서의 완전한 부트스트랩(1차에서는 제외)
- 캐시만으로 층(지상/지하) 전환을 확정하기
- 마커 데이터/로스터 캐시(`marker_cache`)와의 통합

---

## 3. 핵심 아이디어

### 3.1 장소 키프레임

```text
PlaceKeyframe =
  map_id, floor_id
  atlas_center = (x, y)        # 미니맵 크롭 중심의 atlas 좌표
  scale_1920                   # atlas px / capture px, 1920px 기준 정규화
  crop_size                    # 캡처 시 미니맵 크롭 한 변(px)
  zoom_level                   # 1x / 2x / 3x (1차는 1x만 저장)
  keypoints[N, 2]              # 크롭 좌표 기준 SIFT keypoint
  descriptors[N, 128]          # SIFT descriptor
  atlas_stamp                  # atlas 인덱스/지도 데이터 버전
  source                       # calibration | map_player | close_verify | tracking
  quality                      # inliers, score, reproj, rotation
  created_at, last_used_at
```

### 3.2 매칭 → 현재 atlas 위치

캐시 키프레임 R과 현재 프레임 C를 SIFT로 맞추면
`estimateAffinePartial2D`가 R→C 유사변환을 준다.

```text
z      = R→C 지형 확대율
shift  = R 중심이 C에서 이동한 capture px (C 좌표계)
s_ref  = R의 atlas px / capture px
s_cur  = s_ref / z

C 중심의 atlas 좌표 = R.atlas_center - shift × s_cur
```

이 식은 현재 앱의 `minimapCorrectionPose()`와 같은 방향 규약이다.
`shift`가 양수면 R 중심이 C 중심보다 오른쪽/아래에 있으므로, 현재 중심은
R 중심에서 그 반대 방향으로 이동한 것으로 계산한다.

### 3.3 캐시는 "지도 타일"이 아니라 "검증된 장면"이다

큰 지도 atlas 전체를 캐시하는 것이 아니라, 실제로 플레이어가 방문해
앵커가 검증된 미니맵 크롭만 저장한다. 따라서 캐시 크기가 작고, 저장된
장면 자체가 "이 위치가 맞다"는 검증 증거가 된다.

---

## 4. 데이터 모델

### 4.1 필드 정의

| 필드 | 타입 | 설명 |
|---|---|---|
| `id` | string | `map:floor:timestamp:random` 형태의 고유 ID |
| `map_id` | int | atlas 지도 ID |
| `floor_id` | int \| null | `null`이면 지상 |
| `atlas_center` | `[float, float]` | 미니맵 크롭 중심의 atlas 좌표 |
| `scale_1920` | float | atlas px / capture px × `capture_width / 1920` |
| `crop_size` | int | 캐시 당시 미니맵 크롭 한 변(짝수) |
| `zoom_level` | 1 \| 2 \| 3 | 배율 레벨. 1차는 1만 저장 |
| `keypoints` | `float32[N,2]` | 크롭 좌상단 기준 좌표 |
| `descriptors` | `float32[N,128]` | SIFT descriptor. `allow_pickle=False` |
| `atlas_stamp` | string | atlas 인덱스 stamp의 SHA-1 |
| `source` | enum | `calibration`, `map_player`, `close_verify`, `tracking` |
| `quality` | object | `inliers`, `score`, `reproj`, `rotation`, `delta` |
| `created_at` | int(ms) | 생성 시각 |
| `last_used_at` | int(ms) | 마지막 매칭 성공 시각(LRU) |

### 4.2 배율 정규화

캡처 해상도가 바뀌어도 같은 의미를 갖도록 저장은 1920px 기준으로 한다.

```text
scale_1920 = scale × capture_width / 1920
scale_now  = scale_1920 × 1920 / current_capture_width
```

1× 기준값은 라이브 실측 `0.833`이다. `zoom_level`은 다음 비율로 판정한다.

```text
ratio = scale_1920 / 0.833
ratio 0.72~1.30  → 1×
ratio 0.42~0.58  → 2× (참고, 1차 저장 제외)
ratio 0.28~0.39  → 3× (참고, 1차 저장 제외)
```

### 4.3 map/floor 범위

- 키프레임은 반드시 `map_id`와 `floor_id`를 가진다.
- 조회 시 현재 map/floor 힌트가 있으면 그 범위만 검색한다.
- 힌트가 없으면(앱 재시작 직후 등) 전체 캐시를 검색하되, 상위 후보가
  서로 다른 map/floor이면 모호성으로 거부한다.
- 같은 지도 안 지상/지하 전환은 캐시만으로 확정하지 않는다. 큰 지도
  보정이 확인한 `floor_id`를 우선한다.

### 4.4 예시 index.json

```json
{
  "version": 1,
  "atlas_stamp": "7f3c1d2a...",
  "entries": [
    {
      "id": "2:349:1733749200123:ab12",
      "map_id": 2,
      "floor_id": 349,
      "atlas_center": [9468.2, 4223.7],
      "scale_1920": 0.278,
      "crop_size": 360,
      "zoom_level": 1,
      "atlas_stamp": "7f3c1d2a...",
      "source": "calibration",
      "quality": {"inliers": 74, "score": 0.873, "reproj": 1.2, "rotation": 0.0004},
      "created_at": 1733749200123,
      "last_used_at": 1733749200123
    }
  ]
}
```

---

## 5. 저장소 설계

### 5.1 위치와 구조

```text
~/.genshin-overlay/minimap-places/
  index.json
  index.lock
  entries/
    2_349_1733749200123_ab12.npz
    2_349_1733749201456_cd34.npz
  stale/
    atlas-7f3c1d2a/          # atlas stamp 불일치 시 이동
```

- 앱 데이터와 같은 루트(`~/.genshin-overlay`)를 쓰되 앱 SQLite와 분리한다.
- 테스트/개발에서는 `GENSHIN_OVERLAY_MINIMAP_PLACES` 환경변수로 경로를
  바꿀 수 있게 한다.
- `index.json`은 메타데이터만, `.npz`는 keypoints/descriptors만 저장한다.

### 5.2 NPZ 포맷

```python
np.savez_compressed(
    path,
    keypoints=keypoints.astype(np.float32),
    descriptors=descriptors.astype(np.float32),
)
```

- `np.load(..., allow_pickle=False)`만 사용한다.
- 로드 시 shape/dtype/NaN/Inf를 검증하고, 손상된 항목은 로그 후 건너뛴다.
- descriptor는 `float32`, keypoints는 `float32`로 고정한다.

### 5.3 원자적 쓰기

1. `entries/<id>.npz.tmp`에 쓴다.
2. `os.replace()`로 최종 파일명으로 바꾼다.
3. 새 index를 `index.json.tmp`에 쓰고 `os.replace()`로 교체한다.
4. 중간 실패 시 tmp 파일만 남기고 index는 이전 상태를 유지한다.

엔진 워커 스레드만 쓰기 때문에 별도 DB 트랜잭션은 필요 없다. 다만 엔진이
중복 실행될 수 있으므로 `index.lock`(O_EXCL)으로 한 번에 하나만 쓰게 한다.
락을 얻지 못하면 이번 쓰기는 건너뛴다.

### 5.4 용량과 LRU

| 항목 | 기본값 | 비고 |
|---|---:|---|
| 최대 키프레임 | 256개 | map/floor별 최소 1개 유지 |
| 최대 디스크 | 64MB | 초과 시 LRU 제거 |
| TTL | 30일 | `last_used_at` 기준 |
| 키프레임당 feature | 300~500개 | 1× 360px 크롭 기준 |
| 예상 키프레임 크기 | 150~250KB | 500개 SIFT + 메타 |
| 예상 전체 용량 | 30~50MB | 200개 기준 |

- `last_used_at`은 캐시 매칭이 **성공**했을 때만 갱신한다. 실패한 조회로
  오래된 항목이 살아남지 않게 한다.
- 제거는 `last_used_at` 오래된 순서로 하되, 최근 7일 내 사용된 항목은
  우선 보존한다.
- 같은 장소에 키프레임이 과도하게 쌓이지 않도록 dedupe한다(5.5).

### 5.5 중복 제거

새 키프레임의 `(map_id, floor_id, atlas_center)`가 기존 항목과 **24 atlas px
이내**이고 `scale_1920` 차이가 **2% 이내**이면 같은 장소로 본다.

- 새 품질(inliers, score)이 기존보다 유의미하게 좋으면 descriptor를 교체한다.
- 그렇지 않으면 `last_used_at`만 갱신하고 저장을 생략한다.
- 같은 위치라도 지형이 크게 바뀐 경우(게임 업데이트)는 atlas stamp가
  바뀌므로 전체 캐시가 무효화된다.

### 5.6 무효화

- **atlas stamp 변경**: `AtlasMatcher.stamp`의 SHA-1이 index의 값과 다르면
  전체 캐시를 `stale/atlas-<stamp>/`로 이동하고 새로 시작한다.
- **캐시 포맷 버전 변경**: `version`이 다르면 전체 폐기.
- **손상된 index**: 파싱 실패 시 `stale/corrupt-<timestamp>/`로 이동하고
  빈 캐시로 시작한다. 엔진은 계속 동작해야 한다.
- **게임 지도 데이터 변경**: atlas stamp에 포함되므로 자동 처리된다.

### 5.7 프라이버시

- 원본 스크린샷은 저장하지 않는다. keypoints/descriptors와 atlas 좌표만
  저장한다.
- 디버그용 썸네일은 기본적으로 저장하지 않는다. 필요하면 개발 빌드에서만
  `GENSHIN_OVERLAY_MINIMAP_PLACES_DEBUG=1`로 활성화한다.
- 캐시 디렉터리는 사용자 홈의 앱 데이터에만 두고 외부로 전송하지 않는다.

---

## 6. 캐시 쓰기 경로

### 6.1 원칙

- **절대 위치가 검증된 순간에만** 쓴다.
- 상대 추적만으로 만든 추정 위치는 쓰지 않는다.
- 캐시 매칭으로 복원한 앵커는 v1에서 다시 캐시에 쓰지 않는다(자기 강화
  방지). 큰 지도/자동 보정이 같은 장소를 다시 확인하면 그때 갱신한다.
- 한 번에 너무 많이 쓰지 않도록 시간·거리 간격을 둔다.

### 6.2 경로 A — 자동 보정 성공 (1차 핵심)

`MinimapCalibrator.calibrate()`가 `ok=True`를 반환한 직후:

```text
calibration = {
  ok: true,
  scale: atlas px / capture px,
  anchor_x, anchor_y: 미니맵 크롭 중심의 atlas 좌표,
  map_id, floor_id,
  inliers, score, rotation
}
```

엔진은 현재 `frame`에서 `mm_circle` 크롭을 만들고, `tracking_mask(radius)`로
HUD를 가린 뒤 `MinimapPlaceCache.add(...)`를 호출한다.

- 장점: scale과 atlas 좌표가 동시에 검증된다.
- 라이브 로그 기준 `자동 보정 적용`이 inliers 50~150으로 자주 성공하므로
  키프레임 확보가 빠르다.
- 지도가 닫힌 직후 자동 보정이 성공하는 경로와, 지도가 열린 상태에서
  보정이 성공하는 경로 모두 동일하게 처리한다.

### 6.3 경로 B — 큰 지도 플레이어 앵커

큰 지도에서 `location.player`와 `affine`이 확인된 순간:

- `player`의 atlas 좌표는 `affine`으로 계산한다.
- 캐시에 쓸 미니맵 프레임은 **지도가 열리기 직전의 마지막 월드 프레임**
  (`_minimap_close_guard`)을 사용한다.
- 이 경로는 미니맵 배율(scale)이 필요하다. 앱이 `app.minimap_anchor`로
  현재 scale을 보내주거나, `scaleByMap` 값을 엔진에 전달해야 한다.
- 2단계(앵커 동기화)에서 구현한다.

### 6.4 경로 C — 지도 닫힘 검증 성공

`_resolve_minimap_close_verify()`가 `ok=True`를 반환한 순간:

- `center_shift`와 `scale_factor`로 현재 위치를 계산할 수 있다.
- 하지만 엔진은 앱의 `anchor` 절대 좌표를 모른다. 앱이 닫힘 시점 앵커를
  `app.minimap_anchor`로 동기화하면 이 경로도 캐시 쓰기에 사용할 수 있다.
- 2단계에서 구현한다. 1차에서는 경로 A만으로 충분하다.

### 6.5 경로 D — 추적 중 주기 저장

`app.minimap_anchor`로 앵커/배율이 동기화된 뒤:

```text
현재 atlas 위치 = anchor + (dx - anchor_dx) × scale
```

- 2초마다 또는 atlas 기준 80px 이동할 때마다 현재 프레임을 키프레임 후보로
  저장한다.
- 같은 장소 dedupe(5.5)를 적용한다.
- 걸어서 이동한 경로를 따라 캐시가 쌓이므로, 나중에 같은 길로 돌아왔을 때
  매칭 확률이 높아진다.
- 2단계에서 구현한다.

### 6.6 쓰기 품질 게이트

| 조건 | 기준 |
|---|---|
| 크롭 크기 | 40px 이상, `crop_size` 짝수 |
| 특징점 수 | 80개 이상 |
| 보정 inliers | 30 이상 |
| 보정 score | 0.55 이상 |
| 회전 | 2° 이내 |
| 배율 | 1× 범위(0.72~1.30) |
| map/floor | 유효한 값 |
| atlas stamp | 현재 stamp와 일치 |

게이트를 통과하지 못하면 조용히 건너뛰고, 디버그 로그만 남긴다.

---

## 7. 캐시 조회 경로

### 7.1 트리거

다음 중 하나일 때만 조회한다.

1. 앱이 `app.minimap_anchor { anchored: false }`를 보낸 직후(앱 시작/리셋).
2. 엔진 `minimap.lost`가 `true`가 된 직후(텔레포트/추적 실패).
3. 지도 닫힘 검증이 실패해 앵커가 폐기된 직후.
4. 위 상태에서 일정 시간(예: 1초) 동안 큰 지도가 열리지 않았을 때.

다음에서는 조회하지 않는다.

- 정상 추적 중(앵커가 있고 `lost=false`)
- 큰 지도가 열려 있는 동안
- 지도 닫힘 검증이 아직 진행 중인 동안(검증이 우선)
- 수동 앵커(`manual`)가 설정된 동안
- 2×/3× 확대(1차)

### 7.2 우선순위

```text
지도 닫힘 검증 > 자동 보정 > 장소 캐시 > lost 유지(숨김)
```

- 닫힘 검증이 진행 중이면 캐시 조회를 시작하지 않는다.
- 자동 보정 기준(`minimap_calibrator.has_reference`)이 남아 있으면 그 결과를
  먼저 기다린다.
- 둘 다 실패/불가능할 때만 캐시를 조회한다.

### 7.3 상태 머신

```text
                 ┌─────────────────────────────┐
                 │ anchor 있음, tracking 정상  │
                 └──────────────┬──────────────┘
                                │ lost / anchor 없음
                                ▼
                 ┌─────────────────────────────┐
                 │ place lookup 대기 (backoff) │
                 └──────────────┬──────────────┘
                                │ 1s, 2s, 4s, 8s...
                                ▼
                 ┌─────────────────────────────┐
                 │ 캐시 후보 매칭               │
                 └──────┬───────────────┬──────┘
                        │ 실패          │ 성공
                        ▼               ▼
                 ┌────────────┐  ┌──────────────────┐
                 │ backoff    │  │ 0.6s 뒤 재확인    │
                 └────────────┘  └──────┬───────────┘
                                        │ 일치
                                        ▼
                                 ┌──────────────────┐
                                 │ place 전송        │
                                 │ (stable=true)     │
                                 └──────┬───────────┘
                                        │ 앱 적용 + ack
                                        ▼
                                 ┌──────────────────┐
                                 │ tracker 재기준화  │
                                 │ lost=false       │
                                 └──────────────────┘
```

- 첫 후보를 바로 적용하지 않는다. `0.6초` 뒤 같은 장소인지 한 번 더 확인한다.
- 두 후보가 map/floor 동일, 중심 8 atlas px 이내, 배율 2% 이내일 때만
  `stable=true`로 보낸다.
- 앱이 적용하면 `app.minimap_anchor { anchored: true, x, y, scale }`로 ack한다.
- 엔진은 ack를 받은 뒤 `dx=0, dy=0`, `lost=false`, 현재 프레임을 새 추적
  기준으로 설정한다. ack 전에는 `lost`를 유지해 잘못된 상대 추적을 시작하지
  않는다.
- 앱이 거부하면 후보를 버리고 backoff를 늘린다.

### 7.4 조회 예산

| 상태 | 첫 시도 | 재시도 |
|---|---|---|
| 앵커 없음 | 즉시 | 1s, 2s, 4s, 8s, 15s |
| lost | 즉시 | 1s, 2s, 4s, 8s, 15s |
| 지도 닫힘 실패 | 0.5s | 1s, 2s, 4s |
| 연속 실패 | - | 최대 15s 간격 유지 |

- 큰 지도가 열리면 대기 상태를 초기화한다.
- 캐시가 비어 있으면 조회 자체를 하지 않는다.
- 조회는 최대 1프레임에 1회. 20fps에서 매 프레임 SIFT를 돌리지 않는다.

---

## 8. 매칭 알고리즘

### 8.1 전처리

캐시 저장과 조회 모두 같은 전처리를 쓴다.

```python
gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
gray = cv2.GaussianBlur(gray, (3, 3), 0)
gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
mask = tracking_mask(radius, player_center=detected_center)
```

- `tracking_mask`로 중앙 화살표, 페이몬, 별, 눈, 퀘스트, N 컴퍼스 등을
  제외한다.
- 플레이어 받침 중심이 검출되면 `player_center`로 중앙 홀을 옮긴다.
  검출이 흔들리면 v1에서는 공식 원 중심을 쓴다(현재 `MinimapTracker`와 동일).
- 캐시에는 전처리된 이미지 자체를 저장하지 않고, 그 이미지에서 뽑은
  keypoints/descriptors만 저장한다.

### 8.2 매칭 단계

```text
1. 현재 미니맵 크롭을 전처리하고 SIFT keypoints/descriptors를 계산한다.
2. 전역 캐시 descriptor 인덱스에 knnMatch(k=2)를 수행한다.
3. ratio test(0.75)로 good match를 고른다.
4. trainIdx → cache entry id로 그룹화한다.
5. 각 entry별로 good match가 10개 이상이면
   estimateAffinePartial2D(RANSAC, threshold=3.0)를 수행한다.
6. entry별 품질 게이트를 통과한 후보만 남긴다.
7. 후보를 inliers/score 순으로 정렬한다.
8. 상위 후보가 2등보다 충분히 우세하지 않으면 모호성으로 거부한다.
9. 최종 후보를 0.6초 뒤 다시 매칭해 일치하는지 확인한다.
```

### 8.3 품질 게이트

| 항목 | 기준 | 비고 |
|---|---:|---|
| good matches | ≥ 10 | ratio 0.75 |
| inliers | ≥ 24 | 1차 보수적. fixture로 조정 |
| median reproj | ≤ 2.0px | RANSAC inlier 기준 |
| rotation | ≤ 3° | 미니맵은 북쪽 고정 |
| scale factor `z` | 0.80~1.25 | 같은 1× 레벨 |
| match score | ≥ 0.55 | `MinimapScaleChecker._score` 재사용 |
| center shift | ≤ crop_size × 0.6 | 텔레포트/오매칭 방지 |
| 후보 우세 | top inliers ≥ runner × 1.4 + 4 | 모호성 거부 |

- `score`는 현재 `MinimapScaleChecker._score(inliers, reproj, rotation)`를
  재사용한다.
- `z`를 키프레임 레벨 대비 1×/2×/3× 비율로 스냅할 수 없으면 거부한다.
- 후보의 `map_id`/`floor_id`가 현재 힌트와 다르면 힌트가 확실한 경우 거부한다.
  힌트가 없으면 후보 자체의 map/floor를 사용하되 모호성 검사를 강화한다.

### 8.4 2회 확인

```text
t=0.0  first  = match(cache, frame)
t=0.6  second = match(cache, frame)

consistent =
  first.map_id == second.map_id
  and first.floor_id == second.floor_id
  and hypot(first.x-second.x, first.y-second.y) <= 8 atlas px
  and abs(second.scale/first.scale - 1) <= 0.02
```

- 같은 장소에 1×/2×/3× 키프레임이 있으면 두 조회가 서로 다른 `cache_id`를
  고를 수 있으므로, 위치·배율 일치를 우선한다.
- 두 결과가 모두 품질 게이트를 통과해야 한다.
- 일치하지 않으면 `confirm_mismatch`로 기록하고 backoff한다.
- 2회 확인 사이에 프레임이 크게 바뀌면(로딩/컷신) 후보를 버린다.

### 8.5 전역 캐시 인덱스

키프레임이 많아져도 조회 비용을 낮추기 위해 descriptor를 하나의 인덱스로
묶는다.

```text
all_descriptors = concat(entry.descriptors)
entry_ids       = [entry.id] * len(entry.descriptors)
flann           = cv2.FlannBasedMatcher(...)
flann.add([all_descriptors])
flann.train()
```

- 캐시 추가/삭제 시 인덱스를 재빌드한다(디바운스 2초).
- 조회는 전체 descriptor에 한 번만 knnMatch하고, trainIdx를 entry로
  그룹화한다. entry별 BFMatcher를 반복하지 않는다.
- 항목이 32개 이하이면 BFMatcher가 더 단순하고 빠를 수 있으므로 threshold를
  두고 선택한다.
- 인덱스 재빌드 비용은 200개 기준 수십 ms 수준으로 예상한다.

### 8.6 실패 사유

| reason | 의미 | 처리 |
|---|---|---|
| `no_entries` | 캐시 없음 | 조회 중지, 큰 지도 대기 |
| `no_frame` | 미니맵 프레임 없음 | 다음 프레임 |
| `no_match` | good match 부족 | backoff |
| `low_inliers` | RANSAC inliers 부족 | backoff |
| `low_score` | score 부족 | backoff |
| `bad_rotation` | 회전 초과 | backoff |
| `wrong_zoom` | 1× 범위 밖 | 8초 뒤 재시도 |
| `ambiguous` | 상위 후보 경합 | backoff |
| `confirm_mismatch` | 2회 확인 불일치 | backoff |
| `stale` | atlas stamp 불일치 | 캐시 클리어 |

---

## 9. 프로토콜과 앱 변경

### 9.1 새 메시지: `engine.minimap.place`

엔진 → 앱. 캐시 매칭이 2회 확인을 통과했을 때 한 번 보낸다.

```ts
export interface MinimapPlaceMessage {
  v: typeof PROTOCOL_VERSION;
  type: 'engine.minimap.place';
  /** 미니맵 세션. 앱은 현재 세션과 다르면 무시한다. */
  session: number;
  /** 캐시 키프레임 ID. 중복 적용 방지용. */
  cache_id: string;
  map_id: number;
  floor_id: number | null;
  /** 미니맵 크롭 중심의 atlas 좌표 */
  x: number;
  y: number;
  /** atlas px / 현재 capture px */
  scale: number;
  /** 1920px 기준 정규화 배율(로그/검증용, 선택) */
  scale_1920?: number;
  method: 'sift';
  inliers: number;
  score: number;
  rotation: number;
  stable: true;
  captured_at?: number;
}
```

검증 규칙:

- `session`: 0 이상 정수
- `cache_id`: 비어 있지 않은 문자열
- `map_id`: 양의 정수
- `floor_id`: `null` 또는 양의 정수
- `x`, `y`, `scale`: 유한한 수, `scale > 0`
- `inliers`: 0 이상 정수
- `score`, `rotation`: 유한한 수
- `stable`: 반드시 `true`

`ENGINE_MESSAGE_TYPES`에 추가하고 `validateMessage()`에 케이스를 넣는다.
프로토콜 버전은 기존 `2`를 유지한다(필드 추가는 하위 호환).

### 9.2 새 명령: `app.minimap_anchor`

앱 → 엔진. 앵커/배율/가용 상태를 동기화한다.

```ts
export interface MinimapAnchorCommand {
  v: typeof PROTOCOL_VERSION;
  type: 'app.minimap_anchor';
  anchored: boolean;
  enabled?: boolean;
  map_id?: number | null;
  floor_id?: number | null;
  /** anchored=true일 때 현재 플레이어 atlas 좌표 */
  x?: number;
  y?: number;
  /** atlas px / 현재 capture px */
  scale?: number;
  source?: 'player' | 'center' | 'manual' | 'auto' | 'place';
}
```

전송 시점:

- 엔진 hello/재연결 직후 현재 상태
- 앵커 설정/해제/재기준화 직후
- 배율 변경 직후
- 수동 앵커 변경 직후
- 정상 추적 중에는 5초에 1회 이하로 throttle

엔진은 이 정보를 다음에 사용한다.

- 캐시 조회를 시작할지 판단(`anchored=false`)
- 캐시 쓰기 경로 B/D에서 scale과 기준 track 확보
- 수동 앵커 보호(`source=manual`)
- 캐시 적용 후 ack 확인

### 9.3 앱 적용 규칙

`handleMinimapPlace(place, msg)`:

```text
if mapOpen: reject
if place.session != minimapSession: reject
if minimapAnchorSource == 'manual': reject
if minimapCloseVerifyPending: reject  # 닫힘 검증 우선
if minimapAnchor != null and !minimapLost: reject
if place.captured_at가 2초 이상 과거: reject
apply:
  minimapAnchor = { mapId, floor, x, y }
  minimapAnchorSource = 'place'
  minimapTrack = { dx: 0, dy: 0 }
  minimapLost = false
  minimapAnchorPending = false
  persist scale (scaleByMap)
  clear candidateCache / markerStateCache / roster
  broadcastMinimapState()
  pushMarkers()
  log('장소 캐시 적용 ...')
  send app.minimap_anchor { anchored: true, x, y, scale, source: 'place' }
```

- `place`가 유효 앵커와 80 atlas px 이내로 일치하면 조용히 무시하거나
  배율만 갱신할 수 있다. v1은 무시한다(불필요한 튐 방지).
- `place`가 유효 앵커와 멀리 떨어져 있고 `lost=false`이면 거부한다. 이는
  잘못된 캐시 매칭이 정상 추적을 덮어쓰는 것을 막는다.
- `manual` 앵커는 지도/층이 바뀌어도 자동으로 덮지 않는다.
- `minimapCloseVerifyPending` 중에는 항상 거부한다. 닫힘 검증이 실패해
  `minimapAnchor=null`이 된 뒤에만 캐시를 적용한다.

### 9.4 앱 로그

```text
장소 캐시 적용 cache=2:349:... map=2 floor=349 anchor=9468,4224 scale=0.278
  inliers=74 score=0.873 shift=-3.3,-12.4
장소 캐시 무시 reason=유효 앵커 유지 cache=...
장소 캐시 무시 reason=수동 앵커 cache=...
장소 캐시 무시 reason=지도 닫힘 검증 중 cache=...
```

### 9.5 엔진 로그

```text
minimap place cache add id=... map=2 floor=349 atlas=9468.2,4223.7 scale=0.278
  source=calibration inliers=74 score=0.873
minimap place cache lookup entries=12 map=2 floor=349
minimap place cache candidate id=... inliers=... score=... atlas=...
minimap place cache confirm ok=True delta=2.1 scale=0.998
minimap place cache miss reason=ambiguous
minimap place cache clear reason=atlas_stamp
```

로그는 캐시 이벤트당 1줄로 제한하고, 프레임마다 반복하지 않는다.

---

## 10. 안전 정책

### 10.1 오탐 방지

- 캐시는 **검증된 절대 위치**에서만 쓴다.
- 2프레임 연속 일치 + 8 atlas px/2% 일치를 요구한다.
- 상위 후보와 2등 후보의 inliers 차이가 작으면 거부한다.
- map/floor가 다르면 원칙적으로 거부한다.
- 1× 범위를 벗어나면 거부한다.
- atlas stamp가 다르면 캐시 전체를 무효화한다.
- 캐시 매칭으로 복원한 앵커는 v1에서 다시 캐시에 쓰지 않는다.

### 10.2 표시 우선순위

```text
검증된 닫힘/자동 보정 > 장소 캐시 > 표시하지 않음
```

- 불확실하면 마커를 숨긴다.
- 캐시 후보가 애매하면 `lost`를 유지하고 큰 지도 재개방을 기다린다.
- 사용자가 수동 앵커를 설정했으면 자동 복구가 이를 덮지 않는다.

### 10.3 텔레포트

- 텔레포트 후에는 기존 `minimap.lost`/닫힘 검증이 먼저 동작한다.
- 캐시 조회는 `lost`가 된 뒤에만 시작한다.
- 텔레포트한 장소가 캐시에 있으면 새 위치로 앵커를 복원한다.
- 캐시에 없으면 마커를 숨기고 큰 지도를 기다린다. 옛 위치를 표시하지 않는다.

### 10.4 앱 재시작

- 엔진은 디스크 캐시를 로드한 뒤 미니맵이 안정되면 조회를 시작한다.
- 앱은 앵커가 없으므로 캐시 후보를 받아들일 수 있다.
- map/floor 힌트가 없으면 전체 캐시를 검색하되, 모호성 검사를 강화한다.
- 앱이 `manual` 앵커를 복원한 경우에는 캐시를 적용하지 않는다.

### 10.5 2×/3× 확대

- 1×/2×/3× 키프레임을 모두 저장하고, 같은 배율 레벨을 우선 매칭한다.
- 1× 키프레임만 있는 장소는 SIFT가 측정한 줌 비율로 2×까지 교차 레벨
  복구한다. 3×는 실제 3× 키프레임이 있을 때만 복구한다(1× 크롭에서 3×
  지형 특징을 복원하기에는 정보가 부족하다).
- 복원 배율은 현재 1×/2×/3× 레벨로 스냅해 마커 투영이 몰리지 않게 한다.
- 2×/3×에서도 기존 상대 추적과 큰 지도 보정은 그대로 유지한다.

### 10.6 캐시 오염

- 캐시 쓰기는 큰 지도/자동 보정 성공 경로에서만 한다.
- 캐시 매칭 결과를 다시 캐시에 쓰지 않는다.
- 손상된 캐시 항목은 삭제하고 계속 진행한다.
- atlas stamp/포맷 버전이 다르면 전체를 stale로 이동한다.

---

## 11. 성능과 용량

### 11.1 키프레임 비용

| 항목 | 예상 |
|---|---:|
| SIFT 검출/기술(360×360) | 8~15ms |
| descriptor 300개 저장 | 약 154KB |
| descriptor 500개 저장 | 약 256KB |
| 메타데이터/인덱스 | 항목당 1~2KB |
| 200개 캐시 디스크 | 약 31~51MB |

### 11.2 조회 비용

| 항목 | 예상 |
|---|---:|
| 현재 프레임 SIFT | 8~15ms |
| 전역 FLANN knnMatch | 10~25ms |
| entry별 RANSAC(후보 1~3개) | 5~15ms |
| 2회 확인 총합 | 25~50ms |
| 조회 빈도 | lost/앵커 없음에서만, 최대 1회/1s |

- 기존 1.5초 상대 체커(약 11ms)와 별개로 동작한다.
- 정상 추적 중에는 캐시 조회를 하지 않으므로 평균 CPU 영향은 거의 없다.
- `lost` 상태에서만 최대 1초 간격으로 시도하므로 1코어의 2~5% 수준이다.
- 2회 확인은 0.6초 간격이므로 첫 후보와 두 번째 후보 사이에 다른 조회를
  겹치지 않게 한다.

### 11.3 쓰기 비용

- 자동 보정 성공 시 1회: SIFT 8~15ms + 파일 쓰기.
- 추적 중 주기 저장(2단계): 2초에 1회 이하, dedupe로 대부분 생략.
- 인덱스 재빌드: 캐시 변경 시 2초 디바운스, 200개 기준 수십 ms.
- 디스크 I/O는 엔진 워커 스레드에서 수행하고, 프레임 루프를 막지 않도록
  쓰기 큐를 사용한다.

---

## 12. 테스트 계획

### 12.1 엔진 단위 테스트

새 파일: `app/engine/tests/test_minimap_place_cache.py`

| 테스트 | 내용 |
|---|---|
| `test_add_and_match_same_frame` | 같은 프레임을 캐시에 넣고 매칭하면 동일 atlas 좌표 |
| `test_match_shifted_frame` | 합성 이동 프레임에서 center shift만큼 위치 보정 |
| `test_rejects_different_terrain` | 다른 지형은 `same=False`/후보 없음 |
| `test_rejects_low_inliers` | 특징점 부족 프레임 거부 |
| `test_rejects_wrong_rotation` | 회전 5° 이상 거부 |
| `test_rejects_wrong_zoom` | 2×/3× 후보 거부 |
| `test_ambiguous_candidates_rejected` | 비슷한 두 장소 후보 경합 시 거부 |
| `test_confirm_consistency` | 0.6초 뒤 8px/2% 일치만 stable |
| `test_dedupe_same_place` | 24px/2% 이내 중복 저장 방지 |
| `test_lru_eviction` | 256개/64MB 초과 시 오래된 항목 제거 |
| `test_atlas_stamp_invalidates` | stamp 변경 시 캐시 클리어 |
| `test_corrupt_entry_skipped` | 손상 NPZ/index가 엔진을 죽이지 않음 |
| `test_atomic_index_write` | tmp 파일 실패 시 이전 index 유지 |
| `test_no_raw_screenshot` | 원본 이미지가 디스크에 저장되지 않음 |

### 12.2 엔진 통합 테스트

`app/engine/tests/test_idle_gate.py` 확장:

- 자동 보정 성공 시 캐시 add 호출
- `lost` 진입 시 캐시 lookup 예약
- 캐시 후보 stable 시 `engine.minimap.place` 전송
- 앱 ack(`app.minimap_anchor`) 후 `lost=false`, dx/dy=0, tracker 재기준화
- 닫힘 검증 중에는 캐시 lookup을 시작하지 않음
- 수동 앵커에서는 캐시 lookup/apply 비활성
- 큰 지도가 열리면 대기 상태 초기화
- atlas stamp 변경 시 캐시 클리어

`app/engine/tests/test_minimap.py`:

- 캐시 매칭 결과의 `center_shift`/`scale`이 기존 `match_close_terrain`과
  같은 방향 규약인지
- 1×/2×/3× 배율 판정

### 12.3 앱 테스트

`app/tests/minimap.test.ts`:

- `applyMinimapPlace` 순수 함수: 앵커/트랙/배율/소스 설정
- 유효 앵커가 있으면 거부
- `lost`이면 적용
- `manual`이면 거부
- 닫힘 검증 중이면 거부
- 세션 불일치/과거 timestamp 거부
- 적용 후 scale 저장 값

`app/tests/protocol.test.ts`:

- `engine.minimap.place` 필수 필드/타입 검증
- `app.minimap_anchor` 명령 검증
- 잘못된 map/floor/scale/inliers 거부

### 12.4 픽스처 리플레이

`research/fixtures/live-2026-12-08`:

- `truth/minimap_pose.json`의 실제 미니맵 시퀀스(1×)로 캐시 생성
- 4프레임 간격으로 캐시에 넣고, 나머지 프레임을 조회해 절대 위치 오차 측정
- 목표: 기존 큰 지도 앵커 대비 **p95 8 atlas px 이내**, 성공률 90% 이상
- 2×/3× 재현 프레임은 후보에서 제외되는지 확인
- teleport 시퀀스(다른 지형)에서 오탐 0건

추가 fixture 후보:

- 같은 장소를 두 번 방문한 녹화
- 앱 재시작을 흉내 낸 캐시 로드 시퀀스
- 비슷한 지형(숲/절벽) 연속 프레임
- 지도/층 전환 프레임

### 12.5 라이브 검증 체크리스트

1. 큰 지도를 열어 앵커를 잡고 닫는다.
2. 미니맵을 걸어 다니며 `minimap place cache add`가 쌓이는지 확인한다.
3. 같은 장소에서 앱을 재시작해 큰 지도 없이 마커가 표시되는지 확인한다.
4. 웨이포인트로 다른 곳에 텔레포트한 뒤 닫아 옛 마커가 표시되지 않는지 확인한다.
5. 캐시에 있는 장소로 다시 텔레포트해 마커가 복원되는지 확인한다.
6. 캐시에 없는 장소로 텔레포트하면 마커가 숨겨지는지 확인한다.
7. 수동 앵커를 설정하고 자동 캐시가 덮지 않는지 확인한다.
8. 2×/3×로 확대했을 때 캐시 후보가 적용되지 않는지 확인한다.
9. atlas 업데이트 후 캐시가 자동 무효화되는지 확인한다(가능하면 스테이징).
10. CPU/지연이 기존 대비 유의미하게 증가하지 않는지 확인한다.

### 12.6 수용 기준

- 캐시에 있는 장소로 텔레포트 후 **2초 이내** 마커 복원
- 복원 위치 오차 **p95 8 atlas px 이내**(큰 지도 기준 대비)
- 캐시에 없는 장소/비슷한 지형에서 **오탐 0건**
- 앱 재시작 후 캐시 장소에서 **3초 이내** 마커 복원
- 기존 엔진/앱 테스트 전부 통과
- 정상 추적 중 추가 프레임 지연 **p95 5ms 이내**

---

## 13. 구현 단계

### Phase 0 — 매칭 헬퍼 추출

목표: 기존 `MinimapScaleChecker`의 SIFT 매칭 로직을 캐시와 공유한다.

작업:

- `_match_sift_images`, `_ratio_good`, `_score`를 모듈 수준 함수로 추출하거나
  `MinimapPlaceCache`가 `MinimapScaleChecker` 인스턴스를 내부에서 사용하게 한다.
- 기존 동작/상수는 바꾸지 않는다.
- `app/engine/tests/test_minimap.py` 전체 통과 확인.

종료 조건:

- 기존 테스트 167개 통과, 동작 변화 없음.

### Phase 1 — 세션 메모리 캐시 + 자동 보정 쓰기 + lost 조회

목표: 가장 안전한 최소 기능. 앱 재시작/디스크는 아직 없음.

작업:

- 새 파일 `app/engine/minimap_place_cache.py`
  - `PlaceKeyframe` dataclass
  - `MinimapPlaceCache.add_crop(...)`
  - `MinimapPlaceCache.match(...)`
  - `MinimapPlaceCache.clear()`
- `engine_main.py`
  - `self.minimap_places = MinimapPlaceCache()`
  - 자동 보정 성공 시 `add_crop`
  - `minimap.lost` 시 lookup 예약
  - stable 후보를 `engine.minimap.place`로 전송
  - `app.minimap_anchor` ack 처리(최소 필드)
- `protocol.ts`
  - `MinimapPlaceMessage` + validation
  - `MinimapAnchorCommand` + validation
- `main.ts`
  - `handleMinimapPlace` 적용/거부 규칙
  - `notifyEngineMinimapAnchor` throttle
- 설정 플래그 `minimap.placeCache`(기본 false, 개발 빌드에서 true)
- 테스트: 위 12.1/12.2/12.3의 핵심 케이스.

종료 조건:

- 합성/픽스처에서 캐시 매칭 성공
- `lost` 후 캐시로 앵커 복원
- 유효 앵커/수동 앵커에서는 적용되지 않음

### Phase 2 — 앵커 동기화 + 추적 중 캐시 쓰기

목표: 방문 경로를 따라 캐시를 쌓아 커버리지를 높인다.

작업:

- `app.minimap_anchor`에 `x`, `y`, `scale`, `source` 포함
- 엔진이 앵커 + dx/dy로 현재 atlas 위치를 계산
- 2초/80 atlas px 간격으로 키프레임 후보 저장
- 지도 플레이어 앵커/닫힘 검증 성공 경로에서도 저장
- dedupe/LRU 적용
- 테스트: 경로 저장, 중복 제거, 수동 앵커 보호

종료 조건:

- 한 번 큰 지도를 연 뒤 걸어 다니면 캐시가 경로를 따라 쌓임
- 같은 경로로 돌아왔을 때 캐시 매칭 성공률 향상

### Phase 3 — 디스크 영구 캐시 + 재시작 부트스트랩

목표: 앱 재시작 후에도 방문 장소를 기억한다.

작업:

- `MinimapPlaceStore` 추가(index.json + NPZ + atomic write + lock)
- 엔진 configure 시 atlas stamp 확인 후 로드
- LRU/TTL/용량 제한
- 손상/버전 불일치 처리
- 앱 시작 시 `app.minimap_anchor { anchored: false }` 전송
- 테스트: 재시작 시뮬레이션, stamp 변경, 손상 파일, 용량 제한
- 라이브 검증 후 설정 기본값 true 검토

종료 조건:

- 앱 재시작 후 캐시 장소에서 큰 지도 없이 마커 복원
- atlas stamp 변경 시 캐시 자동 무효화
- 캐시가 없거나 손상되어도 엔진 정상 동작

### Phase 4 — 튜닝/2×·3×/계측

목표: 안정화 후 범위 확장.

작업:

- 2×/3× 키프레임 저장/매칭 실험(같은 zoom level끼리만)
  - **2026-12-09 구현 완료**: 같은 레벨 우선, 1×→2× 교차 레벨 허용,
    복원 배율을 현재 레벨로 스냅. 상세는 0.3절.
- 저텍스처 지형용 NCC/template fallback 검토
- 캐시 hit/miss/오탐 통계
- 설정 UI 노출(`미니맵 장소 캐시`)
- threshold/fixture 기반 자동 튜닝

종료 조건:

- 2×/3×에서 오탐 없이 제한적 복구
- 캐시 통계로 품질 모니터링 가능

---

## 14. 파일별 변경 예상

| 파일 | 변경 |
|---|---|
| `app/engine/minimap_place_cache.py` | 신규: 키프레임, 매칭, 전역 인덱스 |
| `app/engine/minimap_place_store.py` | 신규(Phase 3): 디스크 저장/LRU/무효화 |
| `app/engine/minimap_tracker.py` | 매칭 헬퍼 공유, 필요 시 `match_similarity` 노출 |
| `app/engine/engine_main.py` | 캐시 생성/쓰기/조회, place 전송, ack 처리 |
| `app/engine/tests/test_minimap_place_cache.py` | 신규 단위 테스트 |
| `app/engine/tests/test_idle_gate.py` | 통합 테스트 확장 |
| `app/engine/tests/test_minimap.py` | 배율/방향 규약 테스트 |
| `app/electron/protocol.ts` | `engine.minimap.place`, `app.minimap_anchor` 스키마 |
| `app/electron/main.ts` | place 적용/거부, anchor 동기화, 로그 |
| `app/electron/minimap.ts` | `applyMinimapPlace` 순수 함수(또는 기존 pose 함수 재사용) |
| `app/tests/minimap.test.ts` | 앱 적용 규칙 테스트 |
| `app/tests/protocol.test.ts` | 새 메시지/명령 검증 |
| `app/electron/engine-client.ts` | `setMinimapAnchor` 명령 |
| `docs/plans/2026-12-08-minimap-place-cache.md` | 이 문서 |

---

## 15. 로그와 계측

### 15.1 엔진 로그

- `minimap place cache add ...`
- `minimap place cache lookup entries=N map=... floor=...`
- `minimap place cache candidate ...`
- `minimap place cache confirm ok=True/False ...`
- `minimap place cache miss reason=...`
- `minimap place cache clear reason=...`
- `minimap place cache load entries=N stamp=...`

### 15.2 앱 로그

- `장소 캐시 적용 ...`
- `장소 캐시 무시 reason=...`
- `장소 캐시 앵커 동기화 ...`
- `장소 캐시 저장/삭제`는 엔진 로그로 충분하므로 앱에서는 생략

### 15.3 진단 지표

| 지표 | 의미 |
|---|---|
| `cache_entries` | 현재 키프레임 수 |
| `cache_hit_rate` | lookup 대비 stable 성공 비율 |
| `cache_match_ms` | 조회 지연 |
| `cache_false_apply` | 앱이 적용 후 큰 지도와 불일치한 횟수 |
| `cache_stale_clears` | atlas stamp 무효화 횟수 |
| `cache_disk_bytes` | 캐시 디스크 사용량 |

- `cache_false_apply`는 큰 지도 보정 결과와 비교해 사후 측정한다.
- 오탐이 1건이라도 확인되면 threshold를 올리고, 필요하면 기능을 기본 off로
  되돌린다.

---

## 16. 롤아웃과 롤백

### 16.1 설정

`minimap` settings에 `placeCache`를 추가한다.

```json
{
  "enabled": true,
  "auto": true,
  "dynamicScale": true,
  "placeCache": false,
  "scaleByMap": { "2": 0.833, "2:349": 0.278 }
}
```

- Phase 1: 기본 `false`. 개발 빌드/테스트에서만 `true`.
- Phase 3: fixture + 라이브 검증 후 기본 `true` 검토.
- 설정 UI에는 고급 옵션으로 노출하거나, 초기에는 JSON 설정만 지원한다.

### 16.2 배포 순서

1. Phase 1 코드 + 테스트를 feature flag off로 배포.
2. 개발 빌드에서 캐시 add/lookup 로그만 확인.
3. fixture 리플레이로 오탐/정확도 측정.
4. 라이브에서 `placeCache=true`로 소규모 검증.
5. Phase 3 디스크 캐시는 별도 릴리즈로 배포.
6. 문제 시 `placeCache=false`로 즉시 비활성화.

### 16.3 롤백

- 설정 `placeCache=false`: 엔진/앱 모두 캐시 조회/쓰기 중지.
- 캐시 디렉터리 삭제: `~/.genshin-overlay/minimap-places`.
- atlas stamp 변경: 자동 무효화.
- 프로토콜 필드는 optional이므로 구버전 앱/엔진과 혼용해도 큰 지도 앵커는
  계속 동작한다.

---

## 17. 열린 결정

1. **앱 재시작 시 map/floor 힌트**
   - 앱이 마지막 map/floor를 저장해 엔진에 보낼지, 캐시 전체를 검색할지.
   - 권장: 앱이 마지막 map/floor를 설정에 저장하고 `app.minimap_anchor`에
     힌트로 보낸다. 단, 힌트가 틀릴 수 있으므로 캐시 후보 자체의 map/floor를
     우선한다.
2. **2×/3× 지원 시점**
   - 2026-12-09 Phase 4에서 구현 완료. 같은 레벨 키프레임 우선, 1×→2× 교차
     레벨은 제한적으로 허용한다.
3. **디스크 캐시 기본값**
   - Phase 3까지는 opt-in, 라이브 오탐 0건 확인 후 default on.
4. **키프레임 밀도**
   - 2초/80 atlas px가 기본. 지형이 단조로운 곳(사막/설원)은 더 촘촘히,
     특징점이 많은 곳은 더 듬성듬성 저장하는 적응형 정책 검토.
5. **저장 위치**
   - 엔진 전용 디렉터리(`~/.genshin-overlay/minimap-places`) 권장.
     앱 SQLite에 넣으면 스키마/동시성 결합이 커진다.
6. **NCC/template fallback**
   - 저텍스처 지형에서 SIFT 실패가 많으면 Phase 4에서 추가. 초기에는 숨김.

---

## 18. 부록

### 18.1 방향 규약 확인

현재 `minimapCorrectionPose()`와 `match_close_terrain()`은 다음 규약을 쓴다.

```text
match(R, C) → z, shift
  z     = R→C 지형 확대율
  shift = R 중심이 C에서 이동한 capture px (C 좌표계)

s_new = s_ref / z
C 중심 atlas = R 중심 atlas - shift × s_new
```

캐시 매칭도 같은 규약을 사용하므로, 기존 닫힘 검증/동적 보정과 결과를
교차 검증할 수 있다. 회귀 테스트에서 같은 합성 프레임에 대해 두 경로의
`center_shift` 부호와 크기가 일치하는지 확인한다.

### 18.2 코드 참조

- `app/engine/minimap_tracker.py`
  - `MinimapTracker.step`, `last_gray`, `last_crop_origin`
  - `MinimapScaleChecker._match_sift_images`, `_score`
  - `match_close_terrain`, `tracking_mask`
- `app/engine/minimap_calibrator.py`
  - `MinimapCalibrator.calibrate` (scale/anchor/inliers 반환)
- `app/engine/engine_main.py`
  - `_snapshot_minimap_close_guard`
  - `_resolve_minimap_close_verify`
  - `minimap_message`
  - 자동 보정 적용 블록
- `app/electron/main.ts`
  - `applyMinimapCloseVerification`
  - `handleMinimap`
  - `minimapScaleFor`, `minimapSettings`
- `app/electron/minimap.ts`
  - `minimapCorrectionPose`
  - `minimapCloseVerificationPose`
  - `minimapScaleToReference`
- `app/electron/protocol.ts`
  - `MinimapMessage`, `MinimapCalibrationMessage`,
    `MinimapCloseVerificationMessage`
- `app/engine/matcher.py`
  - `AtlasMatcher.stamp`

### 18.3 픽스처

- `research/fixtures/live-2026-12-08/truth/minimap_pose.json`
  - 1× 미니맵 시퀀스, `truth_dx/dy`, `player_center`
- `research/fixtures/live-2026-12-08/truth/map_warps.json`
  - 큰 지도 affine, 플레이어 atlas 좌표, warp 아이콘 ground truth
- `research/fixtures/live-2026-12-08/minimap/sequence/`
  - 실제 미니맵 프레임 시퀀스
- `research/fixtures/live-2026-12-08/frames/map_open.png`
  - 큰 지도-open 기준 프레임

### 18.4 이전 실험 수치

`v0.1.20` atlas 절대 앵커 실험(제거됨):

| 항목 | 결과 |
|---|---|
| 1× 시퀀스 21프레임 | 21/21 성공, inliers 43~65 |
| 기존 큰 지도 앵커와 차이 | 0.1~0.2 atlas px |
| 매칭 비용(360×360) | median 35ms, max 45ms |
| 2× | 12 inliers, 불안정 |
| 3× | 실패 |

이 수치는 캐시 매칭의 상한을 가늠하는 참고값이다. 캐시는 후보 수가 적어
더 빠르고, 2회 확인/모호성 게이트로 오탐을 줄인다.

### 18.5 라이브 로그 참고

- `2026-12-08 22:44:18 minimap close verify same method=sift inliers=95
  shift=-3.3,-12.4` → 앵커가 없어 앱에서 무시됨. 캐시가 있었다면 이 상황을
  메울 수 있다.
- `2026-12-08 22:47:30 minimap close verify failed · anchor dropped` →
  자동 보정도 실패한 경우. 캐시 조회가 다음 안전망이 된다.
- `자동 보정 적용 ... inliers=50~150` → 키프레임을 만들 수 있는 검증된
  절대 위치가 자주 생긴다.

---

## 19. 다음 단계

1. 이 문서 리뷰 후 Phase 1 범위를 확정한다.
2. `MinimapPlaceCache`의 최소 매칭 코어를 fixture로 먼저 검증한다.
3. Phase 1을 feature flag off로 구현하고 테스트한다.
4. 라이브에서 add/lookup 로그와 오탐 여부를 확인한다.
5. 문제가 없으면 Phase 2(추적 중 저장), Phase 3(디스크 영속화)로 진행한다.
