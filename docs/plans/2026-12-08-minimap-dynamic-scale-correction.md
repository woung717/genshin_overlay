# 미니맵 동적 배율·위치 보정 계획 — 2026-12-08

> 상태: Phase 0~3 + 위치 drift 누적 보정(17절) + atlas 절대 앵커 부트스트랩·재앵커(18절) 구현 완료. 전체 테스트/타입체크 통과.
> 관련 문서: `docs/plans/2026-12-08-overlay-performance-optimization.md`
> 목표: 미니맵이 표시된 상태에서 배율이 1×/2×/3×로 바뀌어도 큰 지도를 다시 열지 않고
> 마커의 배율과 위치를 자동으로 보정한다.
> 원칙: 기존 **큰 지도 anchor + 미니맵 dx/dy 오프셋** 모델을 유지하고, 같은 상태를
> 주기적으로 재보정하는 레이어로 붙인다. HoYoLAB 저장 좌표와 표시 시점 affine 보정은
> 건드리지 않는다.

---

## 0. 요약

- 현재 미니맵 배율은 **큰 지도를 닫을 때만** 갱신되고, `scaleByMap`에는 map/floor당
  값 하나만 저장된다. 미니맵이 보이는 상태에서 배율이 바뀌면 저장 배율이 낡아
  마커가 중심 쪽으로 잘못 몰린다.
- 로그상 실제 배율은 `0.833 / 0.417 / 0.278` 세 레벨에 집중되어 있다.
  `0.833/2 = 0.4165`, `0.833/3 = 0.2777`이므로 **1×/2×/3× 확대 레벨**로 해석된다.
- 권장 방식은 두 단계다.
  1. **매 프레임(거의 무료):** 기존 LK 대응점에 similarity fit을 추가해 배율 변화를
     감지하고, 변화가 의심되면 즉시 정밀 체크를 트리거한다.
  2. **1~2초마다(5~9ms):** 이전 체크 프레임과 현재 미니맵 ROI를 SIFT로 맞춰
     배율과 위치를 동시에 계산한다. 필요 시 ORB 1×/2×/3× 후보 검색으로 보완한다.
- 보정은 **현재 프레임의 dx/dy와 같은 패킷에서 원자적으로** 적용하고, 적용 직후
  `track=0`, `scale=새 배율`, `anchor=보정된 플레이어`로 재기준화한다.
- 1920 캡처(200×200 ROI) 기준 추가 CPU는 **1코어의 약 0.3~1.5%** 수준이다.
  별도 캡처 스트림은 만들지 않고 기존 20fps 프레임에서 ROI만 크롭한다.

---

## 1. 문제 정의

### 1.1 현재 구조

```text
큰 지도 열림
  → 엔진 SIFT로 map/floor/affine/player 인식
  → 앱이 anchor(atlas)와 scale(atlas px / capture px) 설정
  → 지도 닫힘 시 minimap_calibrator가 큰 지도 프레임 ↔ 미니맵 지형을 비교해
    scale/anchor 재보정

월드(미니맵 표시)
  → MinimapTracker가 지형 이동량 dx/dy(capture px)를 누적
  → 앱: player = anchor - track × scale
  → player로 마커를 미니맵 원에 투영
```

- `anchor`는 atlas 좌표다.
- `track`은 마지막 앵커 이후 미니맵 지형의 누적 이동량이다.
- `scale`은 atlas px / capture px이며, 1920px 캡처 기준으로 정규화해 저장한다.
- 마커 atlas 좌표는 그대로 두고 `player`만 갱신한다.

### 1.2 관측된 배율 변화

`app_log`의 `자동 보정 적용` 로그를 집계하면 다음과 같다.

| 관측 배율 | 횟수(대략) | 해석 |
|---|---:|---|
| `0.831~0.834` | 81 | 1× |
| `0.416~0.418` | 46 | 2× (0.833/2) |
| `0.277~0.279` | 43 | 3× (0.833/3) |

대표 사례:

```text
12-07 21:11:50  자동 보정 적용 scale=0.416  (직전 0.833)
                마커 17개 → 8개
```

배율이 2배로 확대되면 같은 미니맵 원 안에 더 좁은 월드가 보이므로 화면에 들어오는
마커 수가 줄어든다. 로그의 마커 수 변화와도 일치한다.

### 1.3 실패 모드

1. **배율이 낡음**: 미니맵이 2×/3×로 바뀌어도 앱은 이전 `scale`로 투영한다.
   마커가 실제보다 중심 쪽(또는 바깥쪽)에 그려진다.
2. **이동량이 잘못 누적됨**: 배율이 바뀐 뒤 LK 이동량은 새 capture 스케일로
   누적되는데, 앱은 옛 `scale`을 곱한다. 배율 오차가 이동 오차로 누적된다.
3. **복구가 번거로움**: 현재는 큰 지도를 다시 열어 자동 보정을 받아야 한다.
4. **저장값 하나**: `scaleByMap`은 map/floor당 값 하나만 저장하므로 1×/2×/3×를
   기억하지 못한다. 마지막으로 본 레벨이 다음 세션까지 남는다.

---

## 2. 목표와 비목표

### 2.1 목표

- 미니맵이 보이는 상태에서 배율이 바뀌면 **1~2초 안에** 배율과 위치를 보정한다.
- 큰 지도를 다시 열지 않아도 마커가 올바른 반경/위치에 유지된다.
- 보정 중 마커가 사라지거나 깜빡이지 않는다.
- 기존 큰 지도 인식, 자동 보정, 마커 투영, 로스터 fast path를 그대로 재사용한다.
- CPU 추가 부담을 1코어 기준 평균 1.5% 이하로 유지한다.

### 2.2 비목표

- HoYoLAB 동기화 좌표를 변경하지 않는다.
- 큰 지도 matcher/affine 구조를 변경하지 않는다.
- 표시 시점의 atlas affine 보정 테이블을 다시 도입하지 않는다.
- 모든 지형에서 절대 위치를 보장하지 않는다. 특징점이 부족하면 보정을 건너뛴다.
- 1차 구현에서 60fps 수준의 부드러운 줌 보간까지 하지 않는다. 필요하면 후속
  단계에서 fast guard의 scale factor를 매 프레임 반영한다.

---

## 3. 검증 근거 (오프라인)

게임을 조작하지 않고 저장된 fixture(`research/fixtures/live-2026-12-08`)와
`app/game-data/teyvat_full_map.png`만 사용했다. 측정 환경은 이 Mac,
Python 3.14, OpenCV 5.0.0, numpy 2.5.4다.

### 3.1 비용

| 작업 | 200×200 (1920 캡처) | 360×360 (3456 캡처) |
|---|---:|---:|
| SIFT 1장 detect+compute | 4.64ms | 10.8ms |
| SIFT 매칭 + RANSAC | 0.42ms | 0.87ms |
| SIFT 양쪽(캐시 없음) | ~9.7ms | ~21.7ms |
| ORB 1장 | 1.55ms | 3.85ms |
| ORB 1×/2×/3× 후보 검색 | 9.34ms | ~23ms |
| 기존 LK + similarity fit | 1.08ms/frame | 2.16ms/frame |
| 기존 LK 점에 RANSAC만 추가 | 0.04ms/frame | 0.03ms/frame |
| 전체 프레임에서 ROI 크롭+gray | 0.03ms | 0.03ms |

- 1~2초 주기 SIFT 체크는 1920 캡처에서 **0.26~0.51% of one core**.
- ORB 3후보 fallback은 이벤트 시에만 **~0.47~0.93%**.
- 매 프레임 SIFT는 1920에서도 약 9%, 3456에서는 약 21%라 권장하지 않는다.

### 3.2 정확도

| 시나리오 | 결과 |
|---|---|
| 실제 1초/2초 프레임 SIFT | 배율 `0.9999` (오차 <0.02%), inliers 248~330 |
| 인위적 2× 확대 | 55 inliers (360), 배율 오차 0.05% |
| 인위적 3× 확대 | direct 9~16 inliers, scale-normalized 16(200)/24~32(360) |
| ORB 1×/2×/3× 후보 검색 | 1× 267~461, 2× 126~251, 3× 27~44 inliers |
| atlas 직접 매칭 1× | 117 inliers, 배율 오차 0.18%, anchor 오차 0.1px |
| atlas 직접 매칭 2×/3× 확대 | 8 inliers 또는 180° flip → 불안정 |
| 배율+이동 수식 검증 | +20px 이동 시 atlas delta가 정확히 `20 × scale`만큼 변함 |
| 1초 실제 이동의 SIFT delta 오차 | 약 0.4~1.2 atlas px (기존 트래킹 p95 4.7 capture px 이내) |

**결론:** 주력은 **미니맵 프레임 간 similarity 매칭**이다. atlas 직접 매칭은
1×에서 절대 재앵커용으로만 선택적으로 사용하고, 2×/3× 확대에서는 쓰지 않는다.

---

## 4. 설계 개요

```text
┌─────────────────────────────────────────────────────────────┐
│ Engine (Python)                                             │
│                                                             │
│  매 프레임: MinimapTracker LK                              │
│    - dx/dy 누적                                             │
│    - 기존 대응점에 similarity fit (z_frame)                 │
│    - |z_frame-1| 크면 scale_suspect=True                    │
│                                                             │
│  1~2초 또는 suspect 시: MinimapScaleChecker                │
│    - reference frame(R) ↔ current frame(C)                  │
│    - SIFT primary, ORB 1×/2×/3× fallback                   │
│    - z, center_shift, inliers, rotation 계산                │
│    - correction payload 생성                                │
└──────────────────────────┬──────────────────────────────────┘
                           │ engine.minimap + correction
                           ▼
┌─────────────────────────────────────────────────────────────┐
│ Electron main (TypeScript)                                  │
│                                                             │
│  기존: track = msg.dx/dy, player = anchor - track*scale     │
│  보정: reference_track으로 p_ref 계산                       │
│        s_new = s_ref / z                                    │
│        p_new = p_ref - s_new * center_shift                 │
│        anchor = p_new, track = 0, scale = s_new             │
│        scale 저장, 로스터/캐시 무효화, pushMarkers          │
└─────────────────────────────────────────────────────────────┘
```

핵심 원칙:

1. **단일 권한**: 보정을 실제로 적용하는 주체는 주기 체커 하나다. fast guard는
   트리거만 담당하고 앱 상태를 직접 바꾸지 않는다.
2. **원자적 적용**: 보정 패킷은 현재 프레임의 dx/dy와 함께 도착하고, 앱은 한 번에
   anchor/track/scale을 갱신한다. 이미 반영된 이동량에 보정량을 더하지 않는다.
3. **큰 지도 우선**: 지도 열림/닫힘/자동 보정 중에는 주기 체커를 멈춘다.
4. **실패는 무시**: 매칭이 약하면 아무것도 바꾸지 않고 기존 추적을 유지한다.

---

## 5. 엔진 설계

### 5.1 Fast LK scale guard (매 프레임)

`MinimapTracker._flow_delta()`는 이미 양방향 LK와 inlier 필터를 수행한다.
여기에 다음을 추가한다.

```python
# 기존 inlier 대응점 q0 -> q1
model, inliers = cv2.estimateAffinePartial2D(
    q0, q1, method=cv2.RANSAC, ransacReprojThreshold=2.0,
    maxIters=1000, confidence=0.99,
)
z_frame = hypot(model[0,0], model[1,0])
rot = atan2(model[1,0], model[0,0])
```

- 비용: 기존 점 재사용 시 **0.03~0.04ms/frame**.
- `|log(z_frame)| > 0.02`가 2프레임 연속이거나, `|z_frame-1| > 0.15`가 1프레임이면
  `scale_suspect = True`로 설정한다.
- `scale_suspect`는 **즉시 정밀 체크를 트리거**할 뿐, dx/dy나 앱 배율을 직접
  바꾸지 않는다. 이중 적용을 막기 위해 적용 권한은 5.2에 둔다.
- 부드러운 줌은 LK가 잘 추적하지만, 1차 구현에서는 체커가 최종 배율을 잡는다.
  후속 단계에서 `z_frame`을 매 프레임 누적해 부드럽게 반영할 수 있다.
- LK 실패가 2회 이상 연속이거나 `lost` 직전이어도 체크를 트리거한다.

### 5.2 주기 정밀 체커 (1~2초)

새 `MinimapScaleChecker`(또는 `MinimapTracker` 내부 메서드)를 둔다.

#### Reference frame

체크 기준 프레임 R은 다음 조건이 모두 만족된 첫 안정 프레임에서 만든다.

- 미니맵 visible, not lost, warmup 종료
- 큰 지도 닫힘/열림 hold 종료
- `minimap_calibrator.has_reference == False`
- 캡처 복귀/래스터 변경/세션 리셋 직후가 아님
- map/floor가 마지막 앵커와 일치

R에 저장하는 값:

```text
gray ROI (200×200 또는 360×360)
mask (tracking_mask)
shape (raster 변경 감지)
track.dx, track.dy (현재 누적 이동량)
captured_at
map_id, floor_id
capture_width
SIFT/ORB descriptors (lazy)
```

`MAX_REFERENCE_AGE_MS`(예: 5초)를 넘기면 체크를 시도한 뒤, 실패하면 보정 없이
R을 현재 프레임으로 교체한다. 플레이어가 너무 멀리 이동해 겹치는 지형이
부족해지는 것을 막기 위해서다.

#### SIFT primary

```text
M = estimateAffinePartial2D(src=R points, dst=C points)
L = M[:, :2], t = M[:, 2]
z = hypot(L[0,0], L[1,0])
rot = atan2(L[1,0], L[0,0])
center_shift = L @ center + t - center   # current capture px
```

- `center`는 미니맵 원 중심(ROI 중심)이다.
- `center_shift`는 R 좌표의 중심점이 C에서 어디로 이동했는지를 나타내는
  **current capture px** 벡터다.
- `z`는 R→C 지형 확대율이다. `z > 1`이면 미니맵이 확대된 것이다.

채택 조건:

| 항목 | 기준 |
|---|---|
| inliers | ≥ 30 (200×200), ≥ 40 (360×360) |
| rotation | ≤ 2° |
| reprojection error | ≤ 1.5px |
| z 범위 | 0.25 ~ 4.0 |
| scale event | `|z-1| ≥ 0.03` |
| position-only | `|center_shift × s_new| ≥ 2 capture px` |

#### ORB 1×/2×/3× fallback

SIFT가 실패하거나 `z`가 2×/3× 레벨 근처인데 신뢰도가 낮으면 후보 검색을 한다.

- 후보 `cand ∈ {1, 2, 3}` (필요 시 `0.5, 1/3`도 추가).
- `C_c = C`를 중심 기준 `1/cand`로 축소해 R과 같은 스케일로 만든다.
- `M_c = estimateAffinePartial2D(src=R, dst=C_c)`.
- 최종 `M = S_cand ∘ M_c` (S_cand는 중심 기준 cand배 확대).
- 최종 `z = cand × scale(M_c)`, `center_shift = M(center) - center`.

후보 선택:

- `|scale(M_c) - 1| ≤ 0.05`
- `|rotation| ≤ 3°`
- inliers ≥ 25 (200×200), ≥ 40 (360×360)
- best inliers ≥ 1.5 × runner-up (또는 차이 ≥ 10)
- 3×는 통과 후 같은 배율로 리사이즈한 프레임끼리 SIFT로 위치를 한 번 더
  정밀 보정한다(선택 사항, ~5ms 추가).

후보가 애매하면 보정하지 않는다. 3× 순간 변경은 1차에서 배율만 적용하고,
다음 1~2초 체크에서 위치를 정밀 보정해 수렴시키는 것을 허용한다.

#### 보정 payload

```json
{
  "id": 17,
  "method": "sift",
  "scale_factor": 2.001,
  "center_shift": [12.4, -3.1],
  "reference_track": { "dx": -21.0, "dy": 8.0 },
  "reference_session": 53,
  "map_id": 2,
  "floor_id": null,
  "inliers": 126,
  "rotation": -0.01,
  "score": 0.91,
  "captured_at": 1760000000000
}
```

- `reference_track`는 R을 만들 때 엔진의 누적 dx/dy다.
- `scale_factor`는 R→C 지형 확대율 z다.
- `center_shift`는 current capture px다.
- `id`는 미니맵 세션 내 단조 증가. 앱은 같은 id를 두 번 적용하지 않는다.
- 엔진은 보정 payload를 만든 직후 자신의 dx/dy를 0으로 리셋하고, LK 기준
  프레임을 현재 프레임으로 교체한다. R도 현재 프레임으로 갱신한다.

### 5.3 상태와 게이팅

| 상태 | fast guard | 주기 체크 | 보정 적용 |
|---|---|---|---|
| 큰 지도 열림 | ✕ | ✕ | ✕ |
| 지도 닫힘 hold / resume grace | ✕ | ✕ | ✕ |
| 미니맵 warmup | ✕ | ✕ | ✕ |
| lost | ✕ | ✕ | ✕ |
| 캡처 일시정지 / 복귀 애니메이션 | ✕ | ✕ | ✕ |
| `minimap_calibrator.has_reference` | ✕ | ✕ | ✕ |
| 미니맵 안정 표시 | ○ (flag) | 1.5초 또는 trigger | 고신뢰만 |

추가 규칙:

- 체크는 `_map_close_hold_until`, `_minimap_resume_at`,
  `gameWindowSuspended`, `restoreGeometryPending`, `mapOpen`을 모두 확인한다.
- 큰 지도 자동 보정이 성공하면 checker reference를 폐기하고, grace가 끝난 뒤
  새 R을 만든다.
- `lost`, `resume`, `reset`, 캡처 래스터 변경, map/floor 변경 시 R을 폐기한다.
- 실패 시 backoff: 1s → 2s → 4s (최대 5s). fast guard trigger는 backoff를 무시하고
  즉시 1회 시도한다.

### 5.4 로그

엔진 로그 예:

```text
minimap scale check ok=1 method=sift z=2.001 shift=12.4,-3.1
  inliers=126 rot=-0.01 trigger=periodic latency_ms=5.2
minimap scale check failed reason=low_inliers inliers=7 trigger=fast_guard
minimap scale correction id=17 old_scale=0.833 new_scale=0.416
  anchor_delta=-3.2,1.8 ref_track=-21.0,8.0
```

`trigger`는 `periodic | fast_guard | map_close | manual` 중 하나로 남긴다.

---

## 6. 앱(Electron) 설계

### 6.1 보정 적용 함수

`app/electron/minimap.ts`에 순수 함수를 추가한다.

```ts
export function minimapCorrectionPose(
  anchor: MinimapAnchor,
  referenceTrack: MinimapTrack,
  scale: number,
  correction: { scaleFactor: number; centerShift: [number, number] },
): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null
```

계산:

```text
s_ref = scale
p_ref = anchor - referenceTrack × s_ref
s_new = s_ref / scaleFactor
p_new = p_ref - s_new × centerShift
return { anchor: { mapId, floor, x: p_new.x, y: p_new.y },
         track: { dx: 0, dy: 0 }, scale: s_new }
```

검증:

- `scaleFactor` 유한, 0.25~4.0
- `s_new` 0.1~8.0
- `centerShift` 유한, |centerShift| ≤ 미니맵 지름 × 2
- map/floor가 앵커와 일치
- `reference_session`이 현재 세션과 일치
- `id`가 마지막 적용 id보다 큼

### 6.2 `handleMinimap` 적용 순서

```text
1. restoreGeometryPending이면 무시
2. visible/lost/circle 갱신
3. lost 처리 (앵커/트랙 초기화)
4. session 변경 처리 (기존 rebase)
5. correction이 있으면:
   - id 중복/세션/맵/층/스케일 범위 검증
   - minimapCorrectionPose()로 새 anchor/track/scale 계산
   - anchor/track/scale 원자적 교체
   - scaleByMap에 새 배율 저장(정규화)
   - candidateCache/markerStateCache/roster 무효화
   - correction id 기록
   - 로그
6. correction이 없으면 기존처럼 track = msg.dx/dy
7. calibration이 있으면 보정 적용 (큰 지도 우선)
8. broadcast/pushMarkers
```

중요:

- `correction`과 `session` 변경이 같은 패킷에 오면 **correction 경로만** 탄다.
  generic session rebase와 보정이 동시에 앵커를 바꾸면 이중 보정이 된다.
- `correction`이 있으면 `msg.dx/dy`는 0(또는 보정 후 잔여값)이어야 한다.
  엔진이 보정 직후 track을 0으로 리셋하기 때문이다.
- `msg.calibration`과 `correction`이 동시에 오면 calibration을 우선하고
  correction은 버린다. 엔진 게이팅상 정상적으로는 동시에 오지 않아야 한다.

### 6.3 배율 저장과 레벨 스냅

- `s_new`를 `minimapScaleToReference(s_new, captureWidth)`로 1920 기준 정규화해
  `scaleByMap[minimapScaleKey(mapId, floor)]`에 저장한다.
- 저장은 보정 1회당 1번만 한다. 매 프레임 저장하지 않는다.
- 관측 레벨 스냅(권장):
  - 기준 배율 `S0`는 해당 map/floor에서 관측된 가장 큰 값(예: 0.833).
  - 허용 레벨은 `S0/n` (n=1,2,3).
  - `s_new`가 허용 레벨의 ±3% 안이면 그 레벨로 스냅한다.
  - 그 밖이면 고신뢰 연속값을 그대로 사용한다.
- 후속 단계에서 `scaleLevelsByMap`에 관측 레벨 목록을 저장할 수 있다.
  1차 구현은 단일 값 + 스냅으로 충분하다.

### 6.4 auto/수동/앵커 출처

- `minimap.auto === false`이면 자동 보정하지 않는다.
- `minimapAnchorSource === 'manual'`이면:
  - 위치 보정은 건너뛴다.
  - 배율만 갱신하거나, 사용자가 수동 배율을 선택한 직후에는 로그만 남긴다.
- `minimapAnchorSource === 'player'`이면 기존 `applyMinimapCalibration`과 동일하게
  현재 플레이어 위치를 보존하고 배율만 갱신하는 것을 기본으로 한다.
- `auto`/`center` 소스는 위치+배율을 함께 보정한다.
- 새 설정 `minimap.dynamicScale`(기본 true)을 두어 문제 시 끌 수 있게 한다.
  초기에는 JSON/숨김 설정으로 두고, 안정화 후 UI에 노출한다.

### 6.5 캐시/로스터

- 배율이 바뀌면 `minimapRosterMatches`가 scale 차이로 실패하므로 로스터가
  재생성된다. 그래도 명시적으로:
  - `clearMinimapRoster()`
  - `candidateCache.clear()`
  - `markerStateCache = null`
  - `rosterSignature = ''`
  - `pushMarkers(false)`
- 위치만 바뀌는 작은 보정은 기존 `markers:shift` fast path가 처리한다.
  `MINIMAP_ROSTER_RECENTER_DIP`(48 DIP)를 넘으면 재생성한다.
- 보정 직후 `minimapMarkerCount`와 visible marker 목록을 다시 계산한다.

---

## 7. 기존 로직과의 충돌 방지 체크리스트

| # | 위험 | 규칙 |
|---|---|---|
| 1 | 이동량 이중 반영 | 보정은 현재 프레임 dx/dy와 같은 패킷에서 원자 적용, 직후 track=0 |
| 2 | 큰 지도 보정과 경쟁 | mapOpen/close hold/calibrator reference 동안 체크 비활성 |
| 3 | 세션 재기준화와 이중 적용 | correction과 session 변경이 같이 오면 correction 경로만 사용 |
| 4 | 배율 점프 후 LK 오인 | 보정 후 prev_gray/points를 현재 프레임으로 리셋, warmup 1프레임 |
| 5 | 로스터/캐시 stale | scale 변경 시 로스터/캐시 명시적 무효화 |
| 6 | 복귀/해상도 변경 | resume/raster/lost/map·floor 변경 시 reference 폐기 |
| 7 | 수동 모드 덮어쓰기 | auto/manual/anchorSource 규칙 준수 |
| 8 | 텔레포트/컷신 | centerShift/scale 상한, rotation gate, 실패 시 기존 lost 경로 |
| 9 | 저텍스처 지형 | inliers 부족 시 보정하지 않고 backoff, 기존 추적 유지 |
| 10 | CPU/프레임 드랍 | 1.5초 기본, 캐시 descriptor, ROI만, 필요 시 워커 스레드 |

특히 3번은 현재 `handleMinimap`의 session rebase와 직접 충돌할 수 있으므로
테스트에서 반드시 "session 변경 + correction 동시" 케이스를 다룬다.

---

## 8. CPU 예산

### 8.1 권장 조합

- 매 프레임: LK similarity fit 추가 → **0.03~0.04ms/frame**.
- 1.5초마다: SIFT 1장 + 캐시 매칭 → **5.1ms**.
- 배율 변화 의심 시: ORB 1×/2×/3× 후보 검색 → **9.3ms** (이벤트 시에만).
- 3× 확정 시: 같은 배율 SIFT 정밀 위치 보정 → **~5ms** (이벤트 시에만).

평균 추가 CPU(1920 캡처, 1코어 기준):

```text
fast guard: 0.04ms × 20fps ≈ 0.8ms/s ≈ 0.08%
SIFT 1.5s:  5.1ms / 1.5s   ≈ 3.4ms/s ≈ 0.34%
ORB 이벤트: 9.3ms × 0.1~0.2회/s ≈ 0.1~0.2%
합계: 약 0.3~0.6% (평균), 이벤트 시 순간 +0.5%p
```

- 1초 고정 + ORB fallback: 약 **1~1.5%**.
- 3456 캡처(360×360 ROI): SIFT 비용이 약 2배 → 1초 주기에서도 약 2%.
- 현재 미니맵 LK 자체가 1.08ms × 20fps ≈ 2.16%이므로, 추가 부담은 그 15~30% 수준이다.
- 별도 캡처 스트림은 만들지 않는다. 기존 프레임 crop은 0.03ms다.

### 8.2 성능 가드

- `periodic_check` median: 200×200에서 ≤10ms, 360×360에서 ≤25ms.
- 20fps 루프에서 체크가 한 프레임을 10ms 이상 지연시키지 않도록, 필요하면
  checker를 별도 워커 스레드로 분리한다(1차는 동기 호출 허용).
- 체크 실패가 반복되면 backoff로 CPU를 회수한다.

---

## 9. 테스트 계획

### 9.1 Python 엔진

- `test_minimap_scale_guard`
  - 정지/1× 프레임에서 `scale_suspect=False`
  - 2×/3× 합성 프레임에서 suspect=True
  - 부드러운 1×→2× 시퀀스에서 per-frame z가 기대값과 일치
- `test_minimap_scale_checker`
  - 실제 fixture 1초/2초 pair: z≈1, 보정 없음
  - 2× 합성: z≈2, center_shift 검증
  - 3× 합성: ORB 후보 검색으로 z≈3
  - 저텍스처/무매칭: 보정 없음, 예외 없음
  - reference age 초과 시 교체
- `test_minimap_correction_math`
  - reference_track + center_shift + scale_factor → 기대 player
  - `z=1`이면 순수 위치 보정
  - 순수 줌(중심 이동 0)이면 플레이어 위치 불변
- `test_minimap_reference_lifecycle`
  - reset/resume/lost/map_open/raster 변경에서 reference 폐기
  - calibrator reference가 있으면 체크 비활성
- `test_engine` / `test_idle_gate`
  - map close hold, resume grace, suspended 상태에서 correction 미발행
  - correction 발행 시 `dx/dy=0`, session 유지

### 9.2 Electron/TypeScript

- `app/tests/minimap.test.ts`
  - `minimapCorrectionPose()` 순수 함수 케이스
  - scale 정규화/레벨 스냅
  - 잘못된 scaleFactor/centerShift 거부
- `app/tests/engine-integration.test.ts`
  - fixture 엔진에서 correction 메시지 스키마 검증(가능하면)
- `app/tests/game-window-resume.test.ts`
  - 복귀 중 correction 무시
- `handleMinimap` 통합 테스트(가능하면)
  - correction + session 변경 동시 → 이중 rebase 없음
  - correction id 중복 → 1회만 적용
  - manual/auto off → 무시

### 9.3 성능/회귀

- `research/benchmarks/overlay-performance.py`에 `minimap_scale_check` 측정 추가
  (200/360, SIFT/ORB, median/p95).
- `npm test`, `npm run test:engine`, `npm run typecheck` 전체 통과.
- 기존 미니맵 추적 오차(p95 ≤ 4.7 capture px)가 악화되지 않을 것.
- 지도 열림/닫힘, 최소화 복귀, 캡처 래스터 변경 테스트 통과.

### 9.4 사용자 라이브 검증 (게임 직접 조작은 사용자)

1. 미니맵 마커 표시 상태에서 배율이 바뀌는 상황을 재현한다.
2. 마커가 사라지지 않고 1~2초 안에 올바른 반경/위치로 수렴하는지 확인한다.
3. 캐릭터를 이동해 위치가 정확한지 확인한다.
4. 최소화 → 복귀 후에도 마커가 유지되는지 확인한다.
5. 문제 시각과 `app_log`의 `minimap scale check`, `미니맵 보정 적용` 로그를 전달한다.

---

## 10. 구현 단계

### Phase 0 — 프로토콜/순수 함수 (0.5일)

- `MinimapCorrectionMessage` 타입 추가 (`app/electron/protocol.ts`)
- `minimapCorrectionPose()`/`snapMinimapScaleLevel()` 추가
  (`app/electron/minimap.ts`)
- 단위 테스트 추가
- 동작 변화 없음

### Phase 1 — 엔진 fast guard + SIFT checker (1일)

- `MinimapTracker`에 similarity fit, suspect flag, reference lifecycle 추가
- `MinimapScaleChecker` (SIFT primary) 추가
- `engine_main.py`에서 1.5초/trigger 체크, `correction` payload 생성
- **로그만** 남기고 앱은 아직 적용하지 않음
- fixture 테스트 + CPU 측정

### Phase 2 — 앱 보정 적용 (1일)

- `handleMinimap`에 correction 경로 추가
- anchor/track/scale 원자 교체, scale 저장, 캐시/로스터 무효화
- `minimap.dynamicScale` 플래그(기본 true) 추가
- session rebase/calibration과의 우선순위 테스트
- 최소화 복귀/래스터 변경 회귀 테스트

### Phase 3 — ORB fallback/3× (1일)

- ORB 1×/2×/3× 후보 검색
- 3× 확정 시 SIFT 정밀 위치 보정
- 애매한 후보 거부/backoff
- 3× fixture 테스트

### Phase 4 — 선택: atlas 절대 재앵커

- 1× 상태에서만 10~30초 간격으로 atlas local match
- 117 inliers/0.1px 수준의 절대 anchor 보정
- 2×/3×에서는 사용하지 않음
- 실패 시 기존 상대 보정만 사용

### Phase 5 — 검증/문서

- 전체 테스트, 성능 측정, 라이브 검증
- `research/OVERLAY_PERFORMANCE_2026-12-08.md`에 결과 추가
- 필요 시 README/설정 UI에 `동적 배율 보정` 노출

---

## 11. 수용 기준

### 기능

- 2×/3× 배율 변경 후 첫 보정에서 배율이 실제 레벨의 ±1% 이내.
- 보정 후 플레이어 위치가 truth 대비 2×는 5 capture px, 3×는 10 capture px 이내.
- 보정 중 마커가 사라지거나 깜빡이지 않는다.
- 1× 정상 주행에서 기존 추적 오차(p95 4.7 capture px)가 악화되지 않는다.

### 안정성

- 동일 correction id는 1회만 적용된다.
- session 변경 + correction 동시 발생 시 이중 rebase가 없다.
- map open/close hold/resume/raster 변경에서 correction이 발행되지 않는다.
- 저텍스처/무매칭에서 예외 없이 기존 추적을 유지한다.
- 보정 빈도는 최소 750ms 간격을 지킨다.

### 성능

- `periodic_check` median ≤10ms (200×200), ≤25ms (360×360).
- 평균 추가 CPU ≤1.5% of one core (1.5초 주기, 1920 캡처).
- 20fps 루프에서 프레임 드랍/캡처 지연이 관측되지 않는다.

### 회귀

- `npm test`, `npm run test:engine`, `npm run typecheck` 통과.
- 기존 지도 열림/닫힘, 큰 지도 마커, 최소화 복귀 테스트 통과.
- HoYoLAB 좌표/표시 affine에 변화 없음.

---

## 12. 파일 목록

| 파일 | 변경 |
|---|---|
| `app/engine/minimap_tracker.py` | fast guard, reference lifecycle, checker, correction payload |
| `app/engine/engine_main.py` | 체크 스케줄링/게이팅, correction broadcast, 로그 |
| `app/engine/tests/test_minimap.py` | checker/수식/lifecycle 테스트 |
| `app/engine/tests/test_engine.py` | 엔진 패킷/gating 테스트 |
| `app/engine/tests/test_idle_gate.py` | close hold/resume 시 correction 미발행 |
| `app/electron/protocol.ts` | `MinimapCorrectionMessage` 타입 |
| `app/electron/minimap.ts` | `minimapCorrectionPose`, scale snap 순수 함수 |
| `app/electron/main.ts` | `handleMinimap` correction 경로, scale 저장, 캐시/로스터 |
| `app/tests/minimap.test.ts` | 수식/스냅/거부 케이스 |
| `app/tests/engine-integration.test.ts` | correction 메시지 스키마 |
| `app/tests/game-window-resume.test.ts` | 복귀 중 correction 무시 |
| `app/src/control/ControlApp.tsx` | (선택) 동적 배율 상태/플래그 표시 |
| `research/benchmarks/overlay-performance.py` | checker 비용 측정 추가 |
| `research/OVERLAY_PERFORMANCE_2026-12-08.md` | 구현 후 결과 기록 |

---

## 13. 결정 기록

- **2026-12-08**: 주력은 미니맵 프레임 간 similarity 매칭. atlas 직접 매칭은 1×의
  선택적 절대 재앵커로만 사용한다. 2×/3× 확대에서는 atlas 크롭의 정보량이
  부족해 신뢰도가 낮기 때문이다.
- **2026-12-08**: fast guard는 트리거만 담당하고, 실제 보정은 주기 체커가 단일
  권한으로 적용한다. 이중 적용을 막기 위해서다.
- **2026-12-08**: correction payload는 `reference_track`, `scale_factor`,
  `center_shift`를 보낸다. 엔진이 절대 배율을 몰라도 앱이 현재 scale로 위치를
  계산할 수 있게 하기 위해서다.
- **2026-12-08**: 큰 지도 자동 보정이 주기 보정보다 우선한다. 지도 열림/닫힘/
  calibrator reference 동안 주기 체커를 비활성화한다.
- **2026-12-08**: 기본 주기는 1.5초, fast guard trigger 시 즉시. 3× 순간 변경은
  배율을 먼저 적용하고 다음 체크에서 위치를 정밀 보정한다.
- **2026-12-08**: HoYoLAB 저장 좌표와 표시 시점 affine 보정은 변경하지 않는다.

---

## 14. 오픈 질문

1. 게임에서 1×/2×/3× 배율이 **수동 조작인지, 지역/층 전환에 따른 자동 변경인지**
   확인 필요. 자동 변경이라면 진입 시점 트리거 로그를 추가로 남긴다.
2. 3× 순간 변경에서 첫 보정의 위치를 보수적으로 적용할지, 두 번째 체크까지
   기다릴지. 기본은 배율 즉시 + 위치 보수 적용 후 다음 체크 정밀화.
3. `scaleByMap`에 레벨 목록을 저장할지. 1차는 단일 값 + 스냅, 후속에서 목록 저장.
4. `minimap.dynamicScale` 플래그를 설정 UI에 언제 노출할지.
5. atlas 절대 재앵커(Phase 4)가 실제로 필요한지. 상대 보정만으로 충분할 수 있다.

---

## 15. 이번 단계

- Phase 0~3을 구현했다. Phase 4(atlas 절대 재앵커)는 선택 사항이라 보류했다.
- 구현 결과와 실측치는 아래 16절에 정리한다.
- 커밋/브랜치/푸시는 사용자가 명시적으로 요청할 때만 한다.

---

## 16. 구현 결과 (2026-12-08)

### 16.1 구현된 동작

- **매 프레임 fast guard**: 기존 LK 전후방 대응점에 `estimateAffinePartial2D`를
  추가해 프레임 간 배율을 추정한다. 배율 변화가 의심되거나 LK가 phase 보조
  경로로 떨어지면 `scale_suspect`를 세운다. 이 값은 트리거로만 쓰고 앱 상태를
  직접 바꾸지 않는다.
- **1.5초 주기 SIFT 체커**: 참조 프레임의 SIFT descriptor를 캐시하고 현재
  프레임과 매칭해 `z`(배율)와 `center_shift`(위치)를 함께 계산한다.
  - inliers: 200×200에서 30, 360×360에서 40 이상
  - rotation ≤ 2°, reprojection median ≤ 1.5px, z 0.25~4.0
  - `|z-1| ≥ 0.03`이면 배율+위치, 아니면 중심 이동 2px 이상일 때 위치 보정
- **ORB 1×/2×/3× fallback**: SIFT가 실패하면 후보 배율로 참조를 확대해 ORB로
  맞추고, 2×/3× 후보는 같은 배율의 SIFT로 위치를 한 번 더 정밀 보정한다.
  후보가 애매하면(1.5배 미만 우위) 보정하지 않는다.
- **원자적 적용**: 보정 패킷은 `reference_track`, `scale_factor`,
  `center_shift`를 싣고, 앱이 현재 앵커·배율로
  `s_new = s_ref / z`, `p_new = p_ref - s_new·center_shift`를 계산해
  `anchor`/`track=0`/`scale`을 한 번에 교체한다.
- **거부 시 위치 보존**: 앱이 보정을 거부해도(자동 보정 꺼짐·검증 실패)
  엔진이 dx/dy를 0으로 리셋하므로, 기존 누적 이동량으로 앵커를 재기준화해
  마커가 튀지 않게 했다.
- **캐시/로스터**: 배율이 바뀐 경우에만 `candidateCache`, `markerStateCache`,
  미니맵 로스터를 무효화한다. 위치만 바뀐 보정은 `markers:shift` fast path를
  그대로 쓴다.
- **게이팅**: map open/close hold/resume, `restoreGeometryPending`,
  `minimap_calibrator.has_reference`, lost, warmup, map/floor 변경 시 체커
  참조를 폐기한다. 큰 지도 자동 보정이 항상 우선한다.
- **설정**: `minimap.dynamicScale`(기본 true)을 추가했다. 현재는 설정 UI에
  노출하지 않고 JSON 설정으로 끌 수 있다.

### 16.2 계획과 달라진 점

1. **배율 레벨 스냅**: 관측된 1× 기준값 `S0`를 별도로 저장하는 대신, 체커가
   측정한 배율 변화율 `z`를 1, 2, 3, 1/2, 1/3 레벨에 ±3%로 스냅하고
   `s_new = s_ref / z_snapped`로 계산한다. `s_ref`가 이미 관측 레벨이면
   결과도 같은 사다리의 레벨이 되어, 별도 기준값 저장 없이 동일한 효과를 낸다.
2. **payload의 map/floor**: 엔진이 모르는 경우 `null`을 보낼 수 있게 했다.
   앱은 값이 있을 때만 앵커와 일치하는지 검증한다.
3. **체크 로그**: 매 프레임 같은 결과를 반복 로그하지 않도록
   `last_result_at`이 바뀐 경우에만 남긴다.

### 16.3 오프라인 측정 (3456 캡처, 360×360 ROI)

`research/benchmarks/overlay-performance.py --mode minimap`의
`minimap.scale_check` 결과:

| 작업 | median | p95 |
|---|---:|---:|
| ROI 크롭 + grayscale | 0.02ms | 0.03ms |
| LK similarity guard (200점 RANSAC) | 0.02ms | 0.02ms |
| SIFT 주기 체크 (참조 descriptor 캐시) | 11.30ms | 12.46ms |
| SIFT 첫 체크 (양쪽 descriptor) | 22.24ms | 22.56ms |
| ORB 3× fallback + SIFT 정밀 보정 | 29.57ms | 90.65ms |

- 20fps fast guard + 1.5초 SIFT 체크의 예상 CPU는 **1코어의 약 0.79%**.
  (LK guard 0.04% + SIFT 0.75%)
- ORB fallback은 이벤트 시에만 발생하며, 3× 순간 변경에서 약 30ms다.
- 정확도:
  - 실제 1초 프레임: z=0.99985, inliers 248, 회전 0.05°
  - 합성 2×: z=1.99848, inliers 52
  - 합성 3×: z=2.99066, inliers 32 (ORB 후보 + SIFT 정밀 보정)

### 16.4 실제 시퀀스 재생

실제 20fps 미니맵 시퀀스 4.2초(84프레임)에 엔진 추적·체커·앱 보정 수식을
함께 적용해 truth 대비 atlas 위치 오차를 비교했다.

| 구성 | p50 | p95 | max |
|---|---:|---:|---:|
| 보정 없음 | 1.57px | 2.17px | 2.30px |
| 동적 보정 | 1.54px | 2.10px | 2.13px |

- 보정 1회(1.5초 시점)로 누적 오차가 줄었고, 마커가 튀는 현상은 없었다.
- 이 시퀀스는 배율 변화가 없어 위치 보정 경로만 검증했다. 2×/3× 배율
  경로는 합성 프레임과 단위 테스트로 검증했다.
- 구현 후 실행 중인 앱 로그(15:29~15:30)에서도 1× 상태의 주기 체크가
  `z≈1.000`, inliers 116~186으로 1.5초 간격 보정을 적용했고, 거부/오류 로그는
  없었다. 이는 배율 변화가 없을 때 위치 drift만 조용히 재기준화하는 경로다.

### 16.5 테스트 결과

| 명령 | 결과 |
|---|---|
| `npm test` | 41 files / 322 tests 통과 |
| `npm run test:engine` | 156 passed, 2 skipped |
| `npm run typecheck` | 통과 (main/renderer/extension) |

추가된 테스트:

- `app/tests/minimap.test.ts`: 보정 수식, 배율 스냅, 보정 id 중복, 거부 케이스
- `app/engine/tests/test_minimap.py`: fast guard, SIFT/ORB 체커, 실제 fixture
  1초/3×, reference 수명, backoff
- `app/engine/tests/test_idle_gate.py`: map close hold/resume에서 미발행,
  큰 지도 보정 우선, fast guard 트리거, 보정 패킷의 dx/dy=0

### 16.6 남은 작업

- Phase 4(atlas 절대 재앵커)는 필요성이 확인되면 1× 상태에서만 추가한다.
- 사용자 라이브 검증: 미니맵 배율 1×/2×/3× 변경, 이동, 최소화 복귀 후 마커
  위치를 확인한다. 문제 시 `minimap scale check`, `minimap scale correction`,
  `동적 보정 적용` 로그를 전달한다.
- `minimap.dynamicScale`을 설정 UI에 노출할지는 라이브 안정화 후 결정한다.


---

## 17. 위치 drift 누적 보정 (2026-12-08 후속)

### 17.1 관찰

배율이 1×로 고정된 상태에서도 미니맵 마커가 조금씩 밀린다는 피드백이 있었다.
기존 체커는 1.5초마다 SIFT로 위치를 확인했지만, 보정할 것이 없다고 판단하면
참조 프레임을 현재로 옮겼다. 그래서 **구간당 2px 미만의 느린 drift**는 매번
임계값 아래로 숨고, 그 오차가 계속 누적됐다.

또한 `minimapAnchorSource === 'player'`(큰 지도 플레이어 기준)에서는 배율만
갱신하고 위치 보정을 무시했다. 큰 지도 자동 보정이 실패한 세션은 source가
player로 남으므로, 이후 체커가 위치를 계산해도 앱이 적용하지 않았다. 큰 지도
자동 보정이 재시도되는 동안에는 체커 기준 자체를 매 프레임 폐기해서, 보정
실패 후 새 기준을 잡을 때 이미 쌓인 drift를 측정할 수 없었다.

### 17.2 변경

- 체커의 위치 판정을 `center_shift` 크기가 아니라
  `center_shift - (dx - reference_dx)`(SIFT 이동량과 LK 누적 이동량의 차이)로
  바꿨다. 순수 이동은 두 값이 같으므로 보정하지 않는다.
- 이 차이를 `_drift`에 누적한다. 참조를 현재로 옮겨도 누적값은 유지하고,
  `|drift| ≥ 1.25px`이면 지금까지의 누적 오차를 `center_shift`에 더해 보낸다.
  따라서 1.5초당 0.5px씩 쌓이는 drift도 몇 구간 안에 보정된다.
- `z`도 `_pending_scale`에 누적한다. 참조를 옮겨도 누적해 3%에 닿으면
  완만한 줌 변경도 한 번에 보정한다.
- 큰 지도 자동 보정이 재시도 중이면 체커를 `defer` 모드로 호출한다.
  기준/누적만 갱신하고 payload는 보내지 않으며, dx/dy를 리셋하지 않는다.
  자동 보정이 성공하면 체커를 새로 시작하고, 실패하면 다음 체크에서 그동안
  쌓인 위치/배율 오차를 한 번에 적용한다.
- 앱 적용 정책을 분리했다(`minimapCorrectionMode`).
  - `player` + 배율 변화 없음: 위치 보정 적용(걷는 동안 쌓인 LK drift 교정)
  - `player` + 배율 변화만 있음: 기존처럼 현재 플레이어를 보존하고 배율만 변경
  - `player` + 배율 변화 + 위치 drift: 패킷의 `position_correction` 플래그를
    보고 위치도 함께 보정한다. defer 중 쌓인 drift가 배율 보정과 같이 와도
    위치를 잃지 않는다.
  - `manual`: 위치 보정 없음, 배율 변화만 적용
  - `auto`/`center`/미확인: 위치+배율 함께 적용
- 보정 패킷에 `position_correction`(선택 bool)을 추가했다.

### 17.3 검증

| 명령 | 결과 |
|---|---|
| `npm test` | 41 files / 323 tests 통과 |
| `npm run test:engine` | 163 passed, 2 skipped |
| `npm run typecheck` | 통과(main/renderer/extension) |

추가 테스트:

- `app/engine/tests/test_minimap.py`: 정상 이동에는 보정하지 않음, 느린 위치
  drift 누적, 느린 배율 drift 누적, defer 후 누적 보정, 외부 기준 재설정 시
  누적 초기화
- `app/engine/tests/test_idle_gate.py`: 큰 지도 보정 중 defer 호출, defer
  payload 무시(dx/dy 리셋 방지), 보정 기준이 비워진 뒤 정상 적용
- `app/tests/minimap.test.ts`: 앵커 출처/위치 보정 플래그별 적용 모드
- `app/tests/protocol.test.ts`: `position_correction` 선택 필드 검증

합성 검증(LK가 실제 이동의 80%만 누적하는 상황, 2초 간격 12회):

| 구성 | 결과 |
|---|---|
| 누적 보정 | 최대 위치 오차 1.0px, 2구간마다 보정 |
| 5구간 defer 후 적용 | defer 중 최대 5px, 첫 정상 체크에서 0px로 수렴 |

체커의 주기 SIFT 비용은 그대로다. 큰 지도 자동 보정 재시도 중에만 1.5초마다
SIFT가 한 번 더 돌며, 360×360 ROI 기준 약 11ms(1코어의 0.75%)다. 재시도는
최대 8회·0.8초 간격이므로 길어도 약 6초 동안이다.

### 17.4 남은 확인

- 라이브에서 1× 상태로 오래 걸어 다닌 뒤 마커가 warp point/일곱신상과
  계속 맞는지 확인한다.
- 큰 지도 자동 보정이 실패하는 위치에서 지도를 닫고 걸은 뒤 마커가
  유지되는지 확인한다.
- 문제 시 `minimap scale check ... drift=...`, `minimap scale correction ... defer=...`,
  `동적 보정 적용 ... mode=...` 로그를 전달한다.

---

## 18. atlas 절대 앵커 부트스트랩·재앵커 + drift 재사용 (2026-12-08 후속)

### 18.1 배경

17절의 상대 보정은 앵커가 이미 있어야 동작한다. 처음 실행했거나 앱을
재시작해 큰 지도를 아직 열지 않은 경우, 미니맵에 지형이 보여도 앵커가 없어
마커가 표시되지 않았다. 또한 상대 LK 누적만으로는 텔레포트/지도·층 변경처럼
누적 이동량으로 설명할 수 없는 점프를 복구할 수 없다.

요청에 따라 다음 두 경로를 추가했다.

1. 앵커가 없을 때 atlas 직접 매칭으로 부트스트랩
2. 표시 중 10초 간격 절대 재앵커
3. **배율 변화 없는 위치 보정도 상대 SIFT 결과와 atlas 절대 앵커를 교차
   검증해 절대 앵커로 교체** (요청 사항)

### 18.2 설계

`app/engine/minimap_anchor.py`의 `MinimapAnchorFinder`가 미니맵 크롭을 기존
`AtlasMatcher` 인덱스에 직접 SIFT 매칭한다.

- HUD·플레이어 화살표는 `tracking_mask`로 제거하고, atlas 매처의 로컬
  인덱스/flow/epoch 상태는 매칭 전후로 저장·복원해 큰 지도 인식에 영향을
  주지 않는다.
- 1× 판정: 관측 배율(`1/zoom`)이 `0.833 × 1920 / 캡처폭`의 0.72~1.3배일
  때만 채택한다. 2×는 0.5배, 3×는 0.333배라 걸러진다.
- 품질: inliers ≥32, score ≥0.55, 회전 ≤2°.
- 부트스트랩/재앵커는 첫 후보를 바로 적용하지 않고 0.6초 뒤 한 번 더
  일치(map/floor 동일, 중심 8 atlas px, 배율 2%)해야 `stable=true`로 보낸다.
- 간격: 앵커 없음 3초(연속 실패 시 3→6→12→20초 backoff, 2×/3×는 8초),
  앵커 있음 10초.
- LK 추적이 `lost`가 되어도 미니맵 지형이 보이면 같은 atlas 스캔으로
  복구한다. 두 번 연속 일치하면 엔진이 `lost=false`, dx/dy=0으로 새 기준을
  세우고 앱이 절대 앵커를 적용한다.
- 앱은 `app.minimap_anchor`로 `anchored`/`enabled`를 알려 엔진이 불필요한
  스캔을 하지 않게 한다(`enabled && auto && dynamicScale`일 때만 enabled).

배율 변화 없는 위치 drift(`position_correction=true`, `scale_factor=1`)에서는
체커가 상대 보정 패킷을 만들 때 엔진이 atlas 단발 후보(`kind=drift`)를 함께
보낸다. 앱은:

- 상대 SIFT가 계산한 현재 위치와 atlas 후보가 **8 atlas px 이내**로 일치하고
- 배율 차이 3% 이내, map/floor 동일, inliers/score/회전 기준을 통과할 때만
  atlas 앵커를 채택한다.
- 불일치하거나 2×/3×라 절대 후보가 없으면 기존 상대 보정을 그대로 적용한다.
- 수동(`manual`) 기준은 같은 지도/층의 drift/재앵커로 건드리지 않는다.
  지도가 바뀐 경우에만 새 위치로 옮긴다.
- 같은 지도 안의 지상/지하(층) 전환은 atlas 미니맵만으로 확정하지 않는다.
  잘못된 층 마커를 표시하지 않도록 큰 지도 보정에 맡긴다.

새 프로토콜:

- `engine.minimap.absolute`: `method`, `kind`(`drift|bootstrap|reanchor`),
  `map_id`, `floor_id`, `x`, `y`, `scale`, `inliers`, `score`, `rotation`,
  `stable`.
- `app.minimap_anchor`: `anchored: boolean`, `enabled?: boolean`,
  `map_id?: number | null`, `floor_id?: number | null`. 엔진 체커의 보정 scope를
  앱 앵커와 동기화한다. 앱이 절대 후보를 거부해도 엔진 scope는 앱 앵커를 따른다.

### 18.3 실픽스처 검증

`research/fixtures/live-2026-12-08`의 실제 녹화 미니맵(3456 캡처, 1×)을
사용했다. 라이브 게임은 건드리지 않았다.

| 항목 | 결과 |
|---|---|
| 1× 시퀀스 21프레임(4프레임 간격) | 21/21 성공, inliers 43~65 |
| 기존 큰 지도 보정 앵커와 차이 | 0.1~0.2 atlas px |
| 매칭 비용(360×360, floor resolver 포함) | median 35ms, max 45ms |
| 2× (중앙 크롭 확대 재현) | 12 inliers, 최소 기준 턱걸이 → 불안정 |
| 3× (중앙 크롭 확대 재현) | 매칭 실패 |

2×/3×는 미니맵이 좁은 지형만 담아 atlas 특징점이 부족하다. 이때는 기존
상대 보정이 계속 담당하고, 큰 지도를 한 번 열면 정확한 앵커가 잡힌다.
지하/층 판별이 애매한 위치도 부트스트랩을 보수적으로 적용하고, 층 전환은
큰 지도 보정을 사용한다.

### 18.4 테스트

| 명령 | 결과 |
|---|---|
| `npm test` | 41 files / 326 tests 통과 |
| `npm run test:engine` | 179 passed, 2 skipped |
| `npm run typecheck` | 통과(main/renderer/extension) |

추가 테스트:

- `app/engine/tests/test_minimap_anchor.py`: 1× 채택, 2×/3× 거부, 2회 연속
  일치, 불일치 거부, inliers/회전/지도 검증, 매처 상태 복원, 비활성화,
  drift 단발 후보가 스케줄을 바꾸지 않음.
- `app/engine/tests/test_idle_gate.py`: 위치 전용 보정에 absolute drift 후보
  첨부, 배율 변경 보정에는 첨부하지 않음, stable 앵커의 dx/dy 리셋·체커
  재시작, LK lost 복구, `app.minimap_anchor` 명령.
- `app/tests/minimap.test.ts`: 상대/절대 8px 일치, 배율·map/floor·품질 거부.
- `app/tests/protocol.test.ts`: `engine.minimap.absolute` 검증.

### 18.5 CPU

| 상황 | 추가 비용(1코어 대비) |
|---|---|
| 앵커 없음, 1× (3초 간격) | 약 1.2% (35ms/3s) |
| 앵커 없음, 연속 실패 backoff(20초) | 약 0.2% |
| 앵커 없음, 2×/3× (8초 간격) | 약 0.4% |
| 앵커 있음, 10초 재앵커 | 약 0.35% |
| 위치 drift 보정 시 절대 후보 | 보정 1회당 +35ms (기존 1.5초 체커 비용에 준함) |

기존 1.5초 상대 체커(360×360 약 11ms, 0.7%)는 그대로다. 절대 앵커 스캔은
앵커가 없을 때 3초(실패 시 backoff), 있을 때 10초 간격이다.

### 18.6 남은 확인

- 라이브에서 큰 지도를 한 번도 열지 않고 1×로 마커가 자동 표시되는지 확인.
- LK 추적이 끊긴 뒤 미니맵 지형이 보이는 상태에서 절대 앵커로 복구되는지 확인.
- 1×에서 걸어 다니며 위치 drift가 절대 앵커로 교체될 때 마커가 튀지 않는지 확인.
- 2×/3×에서는 절대 후보 없이 기존 상대 보정이 유지되는지 확인.
- 텔레포트/다른 지도 이동 후 10초 안에 재앵커되는지 확인. 같은 지도
  지상/지하 전환은 큰 지도 보정으로 확인.
- 문제 시 `minimap absolute anchor ...`, `minimap absolute drift ...`,
  `절대 앵커 적용 ...`, `절대 위치 drift 보정 ...` 로그를 전달한다.
