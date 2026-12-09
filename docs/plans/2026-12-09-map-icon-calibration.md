# 지도 아이콘 캘리브레이션 구현 계획 — 2026-12-09

> 상태: **구현 완료 (2026-12-09)**. Phase 1–5 적용, Phase 6 기본값/문서 정리 진행.
> 기준 버전: `v0.1.23`.
> 구현 결과/편차: §17 참고.
> 선행 작업: 디버그 캡처 토글(`debug.captureOverlay`)과 2026-12-09 실측 완료.
> 관련 문서:
> - `docs/plans/2026-12-08-minimap-place-cache.md`
> - `docs/plans/2026-12-08-minimap-dynamic-scale-correction.md`
> - `research/fixtures/live-2026-12-08/evidence/map2-marker-regression.md`
>
> 목표: 게임 지도 위 오버레이 마커를 **게임 자체의 워프/신상/도메인 아이콘**에
> 맞추고, 그 앵커에서 얻은 국소 오프셋으로 **수집품 마커까지** 보정한다.
>
> 원칙:
> - 전역 x/y 보정은 넣지 않는다. 정확한 지역(오아시스·도시 중앙)을 건드리면 안 된다.
> - 검증되지 않은 앵커/보정은 표시하지 않는다.
> - 구조물은 **포인트별 스냅**, 수집품은 **국소 보정 필드**로 분리한다.
> - 보정 데이터는 SQLite에 저장하고, 설정에서 초기화할 수 있어야 한다.

---

## 0. 요약

- 2026-12-09 실측 결과, 앱의 pose(SIFT 정합)와 `remote×0.5+offset` 변환은 정상이다.
  문제는 두 가지다.
  1. **핀형 마커 앵커**: 앱은 배지 중심을 좌표에 그리고, 게임/HoYoLAB 핀은
     핀 끝이 좌표다. 그래서 신상·워프 배지가 게임 핀보다 약 18 DIP 아래로 보인다.
  2. **지역별 HoYoLAB 데이터 오차/누락**: 스네즈나야성 동쪽 날개의 워프는
     게임 아이콘보다 약 4.5 atlas px 오른쪽에 있고, 중앙 신상은 HoYoLAB
     데이터에 아예 없다. 오아시스와 도시 중앙은 0~0.7 atlas px로 정확하다.
- 해결을 3단계로 나눈다.
  - **A. 렌더 앵커**: 신상(2)·워프(3) 배지를 지도 모드에서 위로 반지름만큼
    올려 배지 아래 끝이 좌표에 오게 한다. 클릭 히트박스도 같이 이동한다.
  - **B. 구조물 스냅**: 엔진이 게임 캡처에서 워프/신상/도메인 아이콘을 검출하고,
    앱이 같은 종류의 HoYoLAB 점과 1:1 페어링해 **그 점만** 게임 아이콘 앵커로
    스냅한다. HoYoLAB에 없는 게임 아이콘(중앙 신상)은 구조물 마커로 추가한다.
  - **C. 수집품 국소 보정 필드**: B에서 저장한 페어의 오프셋을 atlas 공간에서
    국소 아핀(불안정하면 IDW)으로 보정해 수집품에 적용한다. 최소 3개 비공선
    페어 + 커버리지 안에서만 적용하고, 부족하면 원래 HoYoLAB 좌표를 유지한다.
- 저장: `~/.genshin-overlay/genshin-overlay.sqlite3`의
  `map_calibration`(페어 원본) + `map_calibration_meta`(스탬프). 스키마 v3.
- 검증: 도시 동쪽 날개만 보정되고 도시 중앙/오아시스는 1 px 이내로 유지,
  중앙 신상 마커가 추가되고, 구조물 스냅 잔차가 1.5 atlas px 이내.

---

## 1. 배경

### 1.1 2026-12-09 실측

사용자가 디버그 캡처 토글을 켠 뒤 촬영한 두 장면을 atlas에 SIFT 정합했다.

| 화면 | 정합 | 주요 결과 |
|---|---|---|
| 스네즈나야성 | 130 inliers, 중앙값 오차 0.09 px | 동쪽 워프 2개 +4.5 px, 중앙 신상 누락 |
| 테플로 오아시스 | 117 inliers, 중앙값 오차 0.18 px | 신상·워프 0~0.7 px, 거점 ~4 px |

상세:

- **도시 중앙·서쪽·북쪽**
  - `100672`(좌하단), `100673`(중앙 좌), `100676`(북쪽) 워프는 게임 핀 끝과 일치.
  - `100644`(아래쪽 신상)은 게임 신상 받침과 약 1.7 px 이내.
- **도시 동쪽 날개**
  - `100674`, `100675` 워프가 게임 핀보다 **+4.5 atlas px(≈20 DIP) 오른쪽**.
  - 궁전/거점 계열(`105949`, `106222`)은 대략 4~10 px 오프셋.
- **도시 중앙 신상**
  - 게임에는 파란 오브 신상이 도시 중앙(≈ `8366,4542`)에 있지만,
    HoYoLAB 데이터에는 해당 점이 없다. 가장 가까운 점이 30 px 이상 떨어져 있다.
- **오아시스**
  - 신상 `106181`, 워프 `106193`/`106194`는 게임과 일치.
  - 거점 `106222`는 게임 도메인 아이콘과 약 4 px 차이.
- **앵커**
  - 앱은 배지 중심을 좌표에 그린다.
  - 게임/HoYoLAB 핀은 핀 끝이 좌표다.
  - 그래서 신상·워프 배지 몸통이 게임 핀보다 약 18 DIP 아래로 보인다.
- **층 필터**
  - 앱은 `floor_id`가 있는 점을 숨긴다.
  - 게임은 지표에 동굴 배지로 일부 지하 마커를 표시한다. 별도 개선 과제다.

### 1.2 호요랩 지도는 왜 맞아 보이는가

호요랩 인터랙티브 맵은 마커와 지도 이미지가 **같은 좌표계**다. 마커를 자기 지도
이미지 위에 그리므로, 지도 이미지가 어떤 로컬 변환을 쓰든 마커와 지형이 항상
같이 움직인다. 또한 호요랩 지도에는 게임의 네이티브 워프/신상 아이콘이 별도로
그려지지 않는다. 사용자는 호요랩 마커를 **지형**과 비교하므로 맞아 보인다.

앱은 호요랩 좌표를 **게임 atlas** 위로 크로스 투영하고, 그 위에 게임 아이콘이
있다. 그래서 호요랩 지도에서는 안 보이던 국소 차이가 앱에서 드러난다.

### 1.3 왜 전역 보정이 아닌가

실측 오프셋은 하나의 이동/회전/배율로 설명되지 않는다.

- 오아시스: 0~0.7 px
- 도시 중앙: 0 px
- 도시 동쪽: +4.5 px
- 궁전/거점: 4~10 px

전역 아핀을 넣으면 정확한 지역이 오히려 틀어진다. 화면마다 아핀을 다시 피팅하면
패닝할 때 마커가 흔들린다. 그래서 **구조물은 포인트별 스냅**, 수집품은
**atlas 공간에 저장되는 국소 필드**로 처리한다.

---

## 2. 목표와 비목표

### 2.1 목표

1. 신상·워프 배지가 게임/HoYoLAB 핀과 같은 앵커(핀 끝)로 보인다.
2. 게임 지도에 보이는 워프/신상/도메인 아이콘에 해당 HoYoLAB 마커를 맞춘다.
3. HoYoLAB에 없는 게임 아이콘(중앙 신상)을 구조물 마커로 표시한다.
4. 게임 아이콘 앵커에서 얻은 오프셋으로 주변 수집품을 국소 보정한다.
5. 보정 데이터를 영속화하고, 설정에서 상태 확인/초기화할 수 있다.
6. 정확한 지역(오아시스·도시 중앙)은 보정 전과 1 px 이내로 유지한다.

### 2.2 비목표

- 전역 x/y/배율 보정을 새로 넣지 않는다.
- HoYoLAB에 없는 수집품을 새로 만들지 않는다.
- 지하 마커를 지표에 동굴 배지로 표시하는 층 필터 개선은 별도 과제로 둔다.
- 미니맵 마커에 보정 필드를 적용하는 것은 1차 범위에서 제외한다.
- 게임 지도 자체를 재정합(SIFT 재실행)하지 않는다. pose는 이미 정확하다.
- 호요랩 페이지의 내부 변환을 역공학하지 않는다. 게임 아이콘을 ground truth로 쓴다.

---

## 3. 설계 개요

### 3.1 3개 레이어

```text
[게임 캡처] ── SIFT pose ──> atlas 좌표
     │
     ├─ (A) 렌더 앵커: labels 2/3 배지를 y - radius
     │
     ├─ (B) 게임 아이콘 검출 → HoYoLAB 점과 1:1 페어링
     │       ├─ 구조물 마커: 게임 아이콘 앵커로 스냅
     │       └─ 매칭 없는 게임 아이콘: synthetic 구조물 마커 추가
     │
     └─ (C) 페어 오프셋을 atlas 공간에 보간
             └─ 수집품 마커에만 적용 (coverage/min anchors gate)
```

### 3.2 데이터 흐름

```text
engine (Python)                         app (Electron)                     renderer
────────────────                       ──────────────                     ────────
capture frame
  ├─ SIFT pose (기존)
  └─ map icon detection (신규)
        │
        └─ engine.location { affine, icons: [...] }
                                   │
                                   ├─ capture px → atlas 변환
                                   ├─ HoYoLAB 점과 1:1 페어링
                                   ├─ map_calibration upsert
                                   ├─ 구조물 스냅 목록 구성
                                   ├─ 보정 필드 rebuild
                                   └─ markers:set (snapped/corrected atlas)
                                                                    │
                                                                    └─ Pixi/DOM 마커 표시
```

### 3.3 좌표/앵커 규약

- **atlas 좌표**: `map_regions.json` 기준 25344×16384 좌표계.
- **HoYoLAB 점**: `x_pos*0.5 + offset`로 변환한 atlas 좌표. DB `marker_cache.x/y`.
- **게임 아이콘 앵커**:
  - 워프: 흰 핀의 **아래 끝(핀 끝)**.
  - 신상: 파란 오브의 **받침(아래 중앙)**.
  - 도메인/거점/궁전/감실: 각 아이콘의 **아래 끝** 또는 중심. 종류별로
    기준 캡처에서 오프셋을 한 번 측정해 `map_icons.json`에 고정한다.
- **렌더 앵커**:
  - 수집품 배지: 중심 = 좌표 (기존 유지).
  - 신상/워프 배지: 배지 아래 끝 = 좌표 (A에서 수정).
- **보정 필드**: atlas 좌표의 함수 `d(p) = (dx, dy)`. 화면 좌표가 아니라 atlas
  공간에 저장하므로 패닝/줌해도 일관된다.

---

## 4. 데이터 모델

### 4.1 용어

- **pair**: `(HoYoLAB 점 h, 게임 아이콘 앵커 g)`.
- **offset**: `d = g - h` (atlas px).
- **structure snap**: pair가 있는 구조물 마커를 `g`로 표시하는 것.
- **synthetic marker**: pair가 없는 게임 구조물 아이콘을 새 마커로 추가하는 것.
- **field**: pair들의 `d`를 atlas 공간에 보간한 함수.

### 4.2 `map_calibration` 테이블

```sql
CREATE TABLE IF NOT EXISTS map_calibration (
  map_id INTEGER NOT NULL,
  floor_key INTEGER NOT NULL,          -- floor_id ?? -1 (SQLite NULL PK 회피)
  point_id INTEGER NOT NULL,           -- HoYoLAB point id
  area_id INTEGER,
  kind TEXT NOT NULL,                  -- 'statue' | 'waypoint' | 'domain' | ...
  hoyolab_x REAL NOT NULL,             -- HoYoLAB 점의 atlas 좌표
  hoyolab_y REAL NOT NULL,
  game_x REAL NOT NULL,                -- 게임 아이콘 앵커의 atlas 좌표
  game_y REAL NOT NULL,
  confidence REAL NOT NULL,            -- 0..1, 검출/페어링 신뢰도
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (map_id, floor_key, point_id)
);
CREATE INDEX IF NOT EXISTS idx_map_calibration_cell
  ON map_calibration (map_id, floor_key, hoyolab_x, hoyolab_y);
```

- `point_id`는 HoYoLAB 점의 안정적인 ID다. 같은 점을 여러 화면에서 봐도 upsert된다.
- `floor_key`는 `floor_id ?? -1`로 저장한다. `NULL` PK 중복 문제를 피한다.
- `game_x/game_y`는 최신 검출 앵커다. 여러 번 검출되면 이동평균/최고 신뢰도를 쓴다.
- `hoyolab_x/y`는 페어링 시점의 점 좌표다. 데이터가 바뀌면 무효화 판단에 쓴다.

### 4.3 `map_calibration_meta` 테이블

```sql
CREATE TABLE IF NOT EXISTS map_calibration_meta (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

저장 키:

| 키 | 의미 |
|---|---|
| `atlas_stamp` | `map_regions.json`의 `surface_index_stamp` |
| `points_stamp` | 번들 `points_mapN.json` 해시/버전 |
| `calibration_version` | 보정 알고리즘 버전 (초기 `1`) |
| `updated_at` | 마지막 페어 갱신 시각 |

### 4.4 스키마 마이그레이션 v3

현재 `app/electron/db.ts`의 `migrate()`는 `schema_version=2`에서 종료한다.
v3를 추가한다.

```ts
// app/electron/db.ts
const version = ...; // 0,1,2,3
if (version === 3) return;
if (version === 2) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS map_calibration (...);
      CREATE INDEX IF NOT EXISTS idx_map_calibration_cell ...;
      CREATE TABLE IF NOT EXISTS map_calibration_meta (...);
      UPDATE schema_meta SET value='3' WHERE name='schema_version';
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return;
}
```

- `migrate()`의 버전 상한 검사(`version > 2`)를 `version > 3`으로 바꾼다.
  v0/1 → v2 마이그레이션 후 v3 블록이 이어서 실행되도록 순서를 정리한다.
- `openDb()`의 기존 pre-v2 백업 로직에 `version === '2'`일 때
  `VACUUM INTO file + '.pre-v3-' + Date.now() + '.sqlite3'`를 추가하는 것을 권장한다.
- 마이그레이션은 `CREATE TABLE IF NOT EXISTS`라 재실행에 안전하다.

### 4.5 전역 vs 프로필

- **전역 저장**을 권장한다. 지도 정합은 계정/프로필이 아니라 맵 데이터의 속성이다.
- `marker_cache`도 전역이다. 보정 페어의 출처인 워프/신상은 공식 데이터다.
- `profile_id`를 추가하지 않는다. 필요하면 `map_calibration`에 컬럼을 추가하고
  `(profile_id, map_id, floor_key, point_id)`로 키를 바꾸는 별도 마이그레이션을 한다.
- `settings`/`profile_settings`의 JSON에 넣지 않는다. 페어 수가 늘고 upsert가
  잦으므로 테이블이 적합하다.

### 4.6 무효화

다음 중 하나면 해당 맵의 페어/필드를 무효화한다.

- `atlas_stamp` 변경 (게임 atlas/인덱스 갱신)
- `points_stamp` 변경 (번들 HoYoLAB 데이터 갱신)
- `calibration_version` 변경 (알고리즘 변경)
- 개별 페어의 HoYoLAB 좌표가 저장값과 2 px 이상 달라짐 (데이터 갱신)
- 사용자가 설정에서 “지도 보정 초기화”를 누름

무효화는 `DELETE FROM map_calibration WHERE map_id=?` 후 meta를 갱신한다.
필드는 메모리에서 재구축한다.

---

## 5. 엔진: 게임 아이콘 검출

### 5.1 대상 아이콘과 HoYoLAB 라벨 매핑

초기 범위는 **워프/신상**을 우선하고, 도메인 계열은 템플릿 신뢰도가 확인되면
추가한다.

| 게임 아이콘 kind | HoYoLAB label | 설명 |
|---|---|---|
| `waypoint` | 3 | 워프 포인트(파란 다이아몬드 핀) |
| `statue` | 2 | 일곱신상(파란 오브) |
| `domain` | 154 | 비경(어두운 다이아몬드/별) |
| `stronghold` | 518 | 스네즈나야 거점(8각 별) |
| `palace` | 830 | 얼음 궁전 |
| `seal` | 835 | 지령 감실(열쇠) |

```ts
// app/electron/map-calibration.ts
export const KIND_LABELS: Record<MapIconKind, number[]> = {
  waypoint: [3],
  statue: [2],
  domain: [154],
  stronghold: [518],
  palace: [830],
  seal: [835],
};
```

- 게임 아이콘과 HoYoLAB 점의 종류가 다르면 페어링하지 않는다.
- 도시 궁전의 게임 도메인 아이콘은 HoYoLAB label 154 점이 없을 수 있다.
  이 경우 synthetic `domain` 마커로 추가한다(6.4).

### 5.2 템플릿

- 위치: `app/game-data/templates/map_icons/`
  - `waypoint.png`
  - `statue.png`
  - `domain.png` (선택)
  - `stronghold.png` (선택)
  - `palace.png` (선택)
  - `seal.png` (선택)
- 기준 해상도: 엔진 캡처의 **1920×1241** (로그의 `captureW=1920`).
- 템플릿은 오버레이가 없는 **깨끗한 게임 캡처**에서 잘라 만든다. 디버그
  스크린샷은 오버레이 배지가 포함되어 있으므로 템플릿 원본으로 쓰지 않는다.
- 각 템플릿의 앵커 오프셋을 `map_icons.json`에 고정한다.

```json
{
  "reference_width": 1920,
  "icons": {
    "waypoint": {
      "file": "waypoint.png",
      "anchor": [18, 40],
      "threshold": 0.86,
      "mask": "auto"
    },
    "statue": {
      "file": "statue.png",
      "anchor": [24, 48],
      "threshold": 0.84,
      "mask": "auto"
    }
  }
}
```

- `anchor`: 템플릿 좌상단 → 게임 아이콘 앵커(핀 끝/신상 받침)까지의 캡처 px.
- `mask: auto`: 템플릿의 알파/채도/색상으로 마스크를 자동 생성한다.
  배경(지도 지형)을 매칭에서 제외해 오탐을 줄인다.
- 캡처 폭이 1920과 다르면 `scale = capture_width / reference_width`로 템플릿과
  앵커를 스케일한다. 게임 아이콘은 DIP 고정 크기라 캡처 배율에 비례한다.
- 아이콘 변형(활성/비활성 워프)은 템플릿을 추가하거나 마스크를 완화한다.
  초기에는 가장 흔한 변형 1개로 시작하고, 검출 로그로 누락을 확인한다.

### 5.3 검출 파이프라인

```python
# app/engine/map_icons.py
@dataclass
class MapIcon:
    kind: str          # 'waypoint' | 'statue' | 'domain' | ...
    x: float           # capture px 앵커
    y: float
    confidence: float  # 0..1

class MapIconDetector:
    def __init__(self, template_dir: str, config_path: str, reference_width: int = 1920):
        ...
    def detect(self, frame_bgr, *, capture_width: int, mask_rects=()) -> list[MapIcon]:
        ...
```

- 입력: 엔진 워커 스레드의 최신 `frame_bgr` (1920×1241).
- 전처리: 회색조 + 마스크(아이콘 픽셀만). 지도 UI/패널 영역은 제외한다.
- 각 kind에 대해:
  1. 템플릿/마스크/앵커를 `scale`로 스케일.
  2. `cv2.matchTemplate(roi, tpl, cv2.TM_CCORR_NORMED, mask=mask)`.
  3. `response >= threshold`인 피크를 찾는다.
  4. NMS(비최대 억제): 피크 간 거리 `< 24 px`면 높은 점수만 남긴다.
  5. `confidence = min(1, (score - threshold) / (1 - threshold) + base)` 형태로
     정규화하거나, score를 그대로 0..1로 쓴다. 앱은 `confidence >= 0.8`만
     페어링/필드에 사용한다.
  6. 앵커 = 피크 좌표 + 스케일된 `anchor`.
- 반환: kind별 `MapIcon` 목록. 같은 kind의 여러 아이콘을 허용한다.
- 검출 비용 목표: 1920×1241, 템플릿 3~4개 기준 **10ms 이하**.
- 오버레이 배지는 엔진 캡처에 없다(content protection). 그래서 게임 아이콘과
  오버레이 아이콘을 혼동하지 않는다. 디버그 캡처 토글을 켠 상태에서도 엔진은
  `setContentProtection`과 무관하게 게임 창만 캡처하므로 오버레이는 빠진다.

### 5.4 앵커 보정

게임 아이콘의 시각적 중심은 좌표가 아니다. 종류별로 기준 캡처에서 앵커를
측정해 `map_icons.json`에 고정한다.

- 워프: 흰 핀의 아래 끝. 템플릿의 파란 다이아몬드 중심에서 아래로 약 2/3 핀 높이.
- 신상: 파란 오브의 받침. 오브 중심에서 아래로 약 1/2 오브 높이.
- 도메인/거점/궁전/감실: 아이콘 아래 끝 또는 중심. 기준 캡처에서 측정.
- 앵커는 **캡처 px**로 저장하고, 앱에서 atlas로 변환한다. atlas px로 저장하면
  줌/해상도가 바뀔 때 재측정이 필요하다.

### 5.5 실행 조건/주기

검출은 다음 조건에서만 실행한다.

- `map_open == true`
- pose 유효: `inliers >= 12`, `score >= 0.45`, `layer_known != false`
- 지도가 안정 상태: `engine.location`의 `mode`가 `sift`/`flow`이고, 직전 프레임과
  중심이 크게 변하지 않음(예: 8 atlas px 이내)
- 0.5초 스로틀 또는 pose 중심이 8 atlas px 이상 이동했을 때
- 지도 패널/상세 UI가 마커를 가리는 영역은 `mask_rects`로 제외

검출 결과는 마지막 결과를 캐시하고, pose가 그대로면 재사용한다.

### 5.6 프로토콜: `engine.location.icons`

`LocationMessage`에 optional 필드를 추가한다.

```ts
// app/electron/protocol.ts
export type MapIconKind =
  | 'waypoint' | 'statue' | 'domain' | 'stronghold' | 'palace' | 'seal';

export interface MapIcon {
  kind: MapIconKind;
  /** 캡처 px 기준 앵커(핀 끝/신상 받침) */
  x: number;
  y: number;
  /** 0..1 */
  confidence: number;
}

export interface LocationMessage {
  ...
  /** 게임 지도에서 검출한 네이티브 아이콘. 없으면 생략. */
  icons?: MapIcon[];
}
```

- `icons`는 optional이므로 구버전 앱/엔진과 호환된다.
- 앱의 `protocol.ts` 검증에 다음을 추가한다.
  - `Array.isArray(icons)`
  - `kind`가 허용 enum
  - `x/y`가 유한수이고 캡처 크기 범위 안
  - `confidence`가 0..1
- `icons`는 `engine.location`과 같은 `captured_at`/pose를 쓴다. 별도 메시지를
  만들지 않아 pose와 아이콘의 시점이 어긋나지 않는다.

### 5.7 실패/오탐 처리

- 검출 실패/누락은 정상이다. 앱은 마지막 스냅을 grace period 동안 유지한다.
- confidence가 낮은 아이콘은 앱에 보내지 않거나, 보내되 페어링/필드에서 제외한다.
- 같은 kind의 아이콘이 너무 많이 검출되면(예: 20개 초과) 해당 프레임은 버린다.
- 아이콘 검출이 3프레임 연속 0개면 앱의 스냅 캐시를 유지하되 필드 갱신은 멈춘다.
- 검출 로그: `map icons detect count=... kinds=... ms=...`를 1초에 한 번.

---

## 6. 앱: 페어링과 구조물 스냅

### 6.1 입력

- `msg.icons`: 엔진 검출 결과 (캡처 px).
- `msg.affine`: 캡처 px → atlas.
- `currentMapId`, `lastFloor` (앱의 현재 pose).
- `persist.marker_cache`: HoYoLAB 점.

### 6.2 페어링 알고리즘

```ts
// app/electron/map-calibration.ts
export interface AtlasPoint { x: number; y: number }

export interface MarkerPoint {
  point_id: number;
  label_id: number;
  x: number;
  y: number;
  floor_id: number | null;
}

export interface IconPair {
  pointId: number;
  kind: MapIconKind;
  hoyolab: AtlasPoint;
  game: AtlasPoint;
  confidence: number;
  distance: number;
}

export function pairIcons(
  icons: MapIcon[],
  affine: Affine6,
  mapId: number,
  floorId: number | null,
  candidates: MarkerPoint[],
): IconPair[];
```

단계:

1. 각 아이콘의 capture px를 `capturePointAtlas(affine, x, y)`로 atlas로 변환한다.
2. 같은 `map/floor`의 HoYoLAB 점 후보를 `KIND_LABELS[kind]`로 필터링한다.
3. 거리 계산: `dist = hypot(iconAtlas - pointAtlas)`.
4. 후보가 `MAX_PAIR_DISTANCE_ATLAS = 12 px` 밖이면 매칭하지 않는다.
5. 1:1 할당:
   - 모든 (icon, point) 쌍을 `dist - confidence * 2`로 정렬한다.
   - 이미 사용된 icon/point는 건너뛴다.
   - 같은 point에 두 icon이 경합하면 가까운 쪽/높은 confidence를 쓴다.
6. 모호성 거부:
   - 가장 가까운 후보와 두 번째 후보의 거리 차가 `2 px` 미만이고,
     두 후보의 label이 같으면 매칭을 보류한다.
7. 결과: `IconPair[]`. `confidence = min(icon.confidence, 1 - dist / MAX)`.

상수:

| 상수 | 값 | 이유 |
|---|---|---|
| `MAX_PAIR_DISTANCE_ATLAS` | 12 px | 실측 오차 4~10 px를 포함, 오매칭 방지 |
| `MIN_PAIR_CONFIDENCE` | 0.8 | 저신뢰 검출 제외 |
| `AMBIGUITY_MARGIN` | 2 px | 근접 중복 점 회피 |
| `ICON_MAX_PER_FRAME` | 20 | 오탐 폭주 방지 |

### 6.3 구조물 스냅

- 페어가 있으면 해당 HoYoLAB 점의 마커를 **게임 아이콘 atlas 앵커**로 표시한다.
- `pushMarkers()`의 후보 루프에서:

```ts
const snap = snapByPointId.get(m.point_id); // current frame
const atlas = snap ?? { x: m.x, y: m.y };
const p = projectMarkerDip(atlas, pose.affine, gameScale);
```

- `MarkerRow`에는 표시용 `atlas_x/atlas_y`(스냅/보정 후)와 원본 `point_id`를 넣는다.
- 클릭/수집은 기존처럼 `point_id`로 동작한다. 스냅은 표시 좌표만 바꾼다.
- 스냅은 **현재 프레임의 검출 결과**로 매번 갱신한다. 아이콘이 화면 밖으로
  나가면 검출되지 않으므로, 마지막 스냅을 `SNAP_GRACE_MS = 1500` 동안 유지한다.
- 맵/층 변경, 캡처 재시작, 큰 지도 닫힘 시 스냅 캐시를 비운다.

### 6.4 Synthetic 구조물 마커

페어가 없는 게임 아이콘(예: 중앙 신상)은 구조물 마커로 추가한다.

- label: `KIND_LABELS[kind]`의 첫 번째 label (예: 신상 → 2).
- `point_id`: 음수 synthetic ID. 예:
  `-((kindIndex + 1) * 1_000_000 + stableHash(round(atlas.x), round(atlas.y)) % 1_000_000)`.
  같은 위치에서 프레임마다 같은 ID가 나오게 한다.
- `x/y`: 게임 아이콘 atlas 앵커.
- `collected=false`, `favorite=false`, `source='game-icon'`.
- `MarkerRow`에 `synthetic: true`를 추가한다.
- 클릭/수집:
  - `markers:input`에서 `point_id < 0`이면 수집 토글을 하지 않는다.
  - 필요하면 로그만 남기거나, 향후 “게임 아이콘 정보” 표시로 확장한다.
- 표시는 현재 프레임 + grace period. 맵/층 변경 시 제거한다.
- label filter가 꺼져 있으면 추가하지 않는다.

### 6.5 마커 목록 통합

`pushMarkers()`의 순서:

1. 후보 조회(`markersInBBox`) — 기존.
2. 페어/스냅/synthetic 맵 구성 — 신규.
3. 후보 루프:
   - floor/filter/collected/HUD 필터 — 기존.
   - atlas 좌표 결정:
     - synthetic이면 synthetic atlas.
     - structure snap이 있으면 snap atlas.
     - 수집품이면 `field.apply(atlas)` (7장).
     - 그 외 raw.
   - `projectMarkerDip` → 화면 좌표.
   - `markerVisible`/clipping — 기존.
   - `MarkerRow` push.
4. synthetic 마커를 같은 루프 뒤에 추가한다. HUD/필터/클리핑을 동일하게 적용한다.
5. `markers:set` broadcast. 시그니처에 스냅/보정된 atlas 좌표를 포함한다.

`currentMarkers`의 `atlas_x/atlas_y`는 **표시에 사용한 좌표**로 한다. DB의
`marker_cache.x/y`는 건드리지 않는다.

### 6.6 스냅 캐시/플리커 방지

- `snapByPointId`: `Map<number, { atlas, at, confidence }>`.
- 매 프레임 페어 결과로 갱신한다.
- 프레임에 없으면 `now - at <= 1500ms`인 항목만 유지한다.
- 좌표가 갑자기 크게 바뀌면(> 8 px) 새 검출을 신뢰하되, 이전 값과 이동평균
  (`0.7*old + 0.3*new`)을 써서 떨림을 줄인다.
- 맵/층 변경, 캡처 재시작, `clearLocation` 시 캐시를 비운다.

### 6.7 안전 게이트

- `msg.icons`가 없거나 비어 있으면 스냅/필드 갱신을 하지 않는다. 기존 마커 유지.
- `inliers < 12` 또는 `score < 0.45`인 pose의 아이콘은 사용하지 않는다.
- `map/floor`가 바뀌면 이전 스냅/필드를 적용하지 않는다.
- synthetic 마커는 `currentMarkers`에만 존재하고 DB에 저장하지 않는다.
- 페어 저장은 `confidence >= 0.8`, `dist <= 12 px`만 한다.
- 같은 point에 대해 마지막 검출과 8 px 이상 차이나면 저장을 보류하고 로그를 남긴다.

---

## 7. 앱: 수집품 국소 보정 필드

### 7.1 원리

페어의 오프셋 `d_i = g_i - h_i`를 atlas 공간에 보간해, 수집품 위치 `p`에서
`d(p)`를 추정한다.

```text
p' = p + d(p)
```

- 구조물 마커는 6장에서 직접 스냅하므로 필드를 적용하지 않는다.
- 수집품(보물상자, 신의 눈동자, 특산물, 광물 등)에만 적용한다.
- 미니맵 모드에는 1차에서 적용하지 않는다.

### 7.2 1차 알고리즘: 국소 아핀 (IDW fallback)

가장 가까운 k개 페어로 오프셋 필드 `d(h)`를 **국소 아핀**으로 피팅한다.
이것이 사용자가 말한 “각 방향 스트레치”에 해당한다.

```ts
// app/electron/map-calibration.ts
export interface CalibrationOffset { dx: number; dy: number }

export interface CalibrationField {
  /** null이면 보정하지 않는다. */
  offsetAt(x: number, y: number): CalibrationOffset | null;
  /** 디버그/통계 */
  stats(): { pairs: number; mode: 'affine' | 'idw' | null; coverage: number };
}

export function buildField(pairs: IconPair[]): CalibrationField;
```

- `R = 384 px`, `K_MAX = 6`, 최소 `K_MIN = 3`.
- 조회점 `p`에 대해:
  1. `confidence >= 0.8`이고 `dist(p, h_i) <= R`인 페어를 거리순으로 고른다.
  2. 최대 `K_MAX`개. `3개 미만`이면 `null`.
  3. **비공선 검사**: 가장 가까운 3개 페어의 삼각형 면적
     `>= MIN_TRIANGLE_AREA = 64 atlas px²`. 실패하면 IDW fallback.
  4. **커버리지**: `p`가 선택된 페어들의 볼록 껍질 안에 있거나,
     최근접 페어 거리 `< 128 px`이면 허용. 밖이면 `null` (외삽 금지).
  5. **가중 최소자승**:
     ```text
     M_i = [hx_i, hy_i, 1]
     w_i = confidence_i / (dist(p, h_i)^2 + 16)
     d_i = [dx_i, dy_i]

     (Mᵀ W M) c = Mᵀ W d
     d(p) = [c0x·hx + c1x·hy + c2x,
             c0y·hx + c1y·hy + c2y]
     ```
  6. **안정성 gate**: `cond(Mᵀ W M) > 1e6`이거나 피팅 잔차 중앙값이
     `> 2 atlas px`이면 IDW fallback.
  7. `|d(p)| > MAX_OFFSET = 12 px`이면 12 px로 clamp하고 로그를 남긴다.
- **IDW fallback**:
  ```text
  w_i = confidence_i / (dist(p, h_i)^2 + 16)
  d(p) = Σ w_i d_i / Σ w_i
  ```
  같은 clamp/coverage 규칙을 적용한다.
- 페어가 수십 개 수준이라 조회 시 계산이 충분히 빠르다. 셀 인덱스는 두지
  않아도 되지만, 페어가 100개를 넘으면 3×3 그리드 버킷을 추가한다.

> 왜 아핀인가: 도시 동쪽처럼 “한 방향으로 밀린” 오차는 이동만으로는 안 되고,
> x/y 독립 스케일·전단이 필요하다. 3개 비공선 페어가면 아핀이 유일하게
> 결정된다. 3개가 일직선이면 아핀이 불안정하므로 IDW로 폴백한다.

### 7.3 최소 앵커와 커버리지

- **3개 이상 비공선 페어**가 조회점 주변에 있어야 한다.
- 1~2개만 있으면:
  - 기본은 보정 없음(raw).
  - 사용자가 “대략 보정”을 켠 경우에만 이동(1개) 또는 이동+회전+균일 배율(2개)을
    적용할 수 있다. 1차에서는 기본 off.
- 페어가 3개여도 거의 일직선이면(삼각형 면적 미달) 보정하지 않는다.
- 조회점이 커버리지 밖이면 보정하지 않는다. 외삽 금지.
- central statue처럼 HoYoLAB 점이 없는 게임 아이콘은 페어가 아니므로
  필드 앵커로 쓰지 않는다. 구조물 마커로만 추가한다.

### 7.4 필드 빌드/갱신

- `MapCalibration`이 `(map_id, floor_key)`별로 페어를 로드한다.
- 앱 시작 시, 페어 upsert 시(1초 스로틀), 맵/층 변경 시 필드를 재빌드한다.
- 필드는 메모리 캐시. 페어가 0개면 `offsetAt`은 항상 null.
- 로그: `calibration field map=2 floor=- pairs=5 mode=affine coverage=0.62`.
- 필드가 바뀌면 `pushMarkers(true)`로 마커를 다시 방송한다.

### 7.5 수집품에 적용

`pushMarkers()`의 atlas 결정:

```ts
let atlas = { x: m.x, y: m.y };
if (snap) atlas = snap;
else if (!minimap && isCollectibleLabel(m.label_id)) {
  const d = field?.offsetAt(m.x, m.y);
  if (d) atlas = { x: m.x + d.dx, y: m.y + d.dy };
}
```

- `isCollectibleLabel`: 구조물 라벨(2, 3, 154, 518, 830, 835)이 아닌 모든 라벨.
  또는 `KIND_LABELS`에 없는 라벨. 구조물은 스냅이 우선이므로 필드에서 제외한다.
- `m.x/m.y`는 DB 원본. `atlas`는 표시용.
- `MarkerRow.atlas_x/atlas_y`에 `atlas`를 넣는다.
- `markers:set` 시그니처에 `atlas`를 포함해 필드 변경 시 재방송되게 한다.
- `markerVisible`/히트박스는 기존처럼 `p`(투영 결과)를 쓴다.

### 7.6 map/floor/area 분리

- 필드는 `(map_id, floor_key)`별로 분리한다.
- 같은 map이라도 지표(floor=-1)와 지하(floor=334 등)를 섞지 않는다.
- `area_id`는 저장/디버그용. 필드 키에는 넣지 않는다(atlas 좌표가 공간을 구분).
- 층 필터 개선(지하 마커 표시)을 나중에 하면, 그 층의 페어/필드도 별도로 쌓는다.

### 7.7 대안/고도화: 그리드 IDW·TPS

- **1차**: 국소 아핀(7.2). 방향별 스트레치를 직접 표현한다.
- **폴백**: IDW(7.2). 아핀이 불안정하거나 페어가 거의 일직선일 때.
- **대안**: 그리드 IDW(128~256 px 셀). 페어가 많고 지역이 넓을 때 안정적이다.
- **고도화**: 정규화 TPS. 페어를 부드럽게 통과하는 2D 워프. `λ`로 스무딩.
- 어떤 방법이든 `MAX_OFFSET=12 px` clamp와 coverage gate를 유지한다.
- 1차 구현은 국소 아핀 + IDW 폴백으로 시작하고, 실측 잔차/사용자 피드백을
  보고 그리드/TPS를 추가한다.

---

## 8. 렌더 앵커 수정 (labels 2/3)

### 8.1 현재 동작

- `MarkerCanvas.drawMarkers()`:
  ```ts
  item.holder.position.set(m.x, m.y);
  item.icon.anchor.set(.5);
  ```
- `makeMarkerFrame`은 배지를 `(0,0)` 중심으로 그린다.
- DOM 히트박스는 `left: m.x - hitHalf, top: m.y - hitHalf`.
- 따라서 신상/워프 배지 중심이 좌표에 오고, 게임 핀 끝은 좌표다.
  배지 몸통이 게임 핀보다 약 18 DIP 아래로 보인다.

### 8.2 순수 헬퍼

```ts
// app/electron/marker-anchor.ts (신규) 또는 marker-sizing.ts
export function markerAnchorDy(labelId: number, minimap: boolean, radiusDip: number): number {
  if (minimap) return 0;
  return labelId === 2 || labelId === 3 ? -radiusDip : 0;
}
```

- 지도 모드에서만 적용한다. 미니맵은 기존 중심 앵커를 유지한다.
- 수집품은 중심 앵커를 유지한다.
- `radiusDip`는 `markerMetrics(panel.markerSize, zoomScale).radius`.

### 8.3 `MarkerCanvas` 변경

```ts
const radius = metrics.radius; // map mode
for (const m of markersRef.current) {
  const dy = markerAnchorDy(m.label_id, mini, radius);
  item.holder.position.set(m.x, m.y + dy);
  ...
}
```

DOM 히트박스:

```tsx
const dy = markerAnchorDy(m.label_id, minimap, markerMetrics(panel.markerSize, zoomScale).radius);
style={{ left: m.x - hitHalf, top: m.y + dy - hitHalf, ... }}
```

- `applyShift`는 컨테이너/히트 레이어 전체를 이동하므로 `dy`와 충돌하지 않는다.
- `updateMarkerVisibility`는 `m.x/m.y` 기준 원 판정을 쓰므로 미니맵에서만
  의미 있다. 지도 모드에서는 영향 없음.

### 8.4 테스트

- `markerAnchorDy(2, false, 18) === -18`
- `markerAnchorDy(3, false, 18) === -18`
- `markerAnchorDy(17, false, 18) === 0`
- `markerAnchorDy(2, true, 18) === 0`
- `markerMetrics` 경계(수동 크기/줌)에서도 `-radius`가 유지되는지.

---

## 9. 설정/진단/초기화

### 9.1 설정 UI

`app/src/control/ControlApp.tsx`에 “지도 보정” 섹션을 추가한다.

- 토글: `지도 아이콘 보정` (`map.calibration.enabled`)
  - 개발 빌드 기본 `true`, 패키지 빌드 기본 `false` (기존 `minimap.placeCache` 패턴).
- 상태:
  - 저장된 페어 수 (`map_calibration` rows)
  - 현재 맵/층의 페어 수, 필드 모드(affine/idw), coverage
  - 마지막 검출 아이콘 수/종류/시각
  - 마지막 페어링 거부 사유 (거리 초과/모호성/저신뢰)
- 버튼: `지도 보정 초기화`
  - 현재 맵 또는 전체 삭제 선택. 1차는 전체 삭제 + 확인.
- 안내 문구:
  - “게임 지도에 보이는 워프/신상 아이콘을 기준으로 마커를 맞춥니다.”
  - “보정 데이터는 로컬 DB에만 저장됩니다.”

### 9.2 `state:get`

```ts
calibration: {
  enabled: boolean;
  pairs: number;
  maps: Array<{ mapId: number; floorId: number | null; pairs: number; updatedAt: number }>;
  current: { mapId: number; floorId: number | null; pairs: number; mode: 'affine' | 'idw' | null; coverage: number } | null;
  lastIcons: { at: number; count: number; kinds: Record<string, number> } | null;
  lastReject: string | null;
}
```

### 9.3 IPC/preload

- `map_calibration:clear` — `{ mapId?: number }`; 없으면 전체.
- `preload.ts` allowlist에 추가.
- `main.ts`에서 `persist.clearCalibration`, 필드 재빌드, `pushMarkers(true)`, 로그.
- `state:get`은 `ipcHandlerMap`에서 반환.

### 9.4 로그

- `calibration detect map=2 floor=- icons=5 kinds=waypoint:5 ms=4.2`
- `calibration pair map=2 floor=- point=100675 kind=waypoint d=+4.5,+0.0 conf=0.92`
- `calibration snap map=2 floor=- points=5 synthetic=1`
- `calibration field map=2 floor=- pairs=5 mode=affine coverage=0.62`
- `calibration reject point=... reason=distance/ambiguous/low_confidence`
- `calibration reset map=...`
- `app_log`의 `detail`에 페어 요약(최대 4KB)을 남긴다.

### 9.5 초기화

- 설정 버튼 → IPC → `DELETE FROM map_calibration`/`map_calibration_meta` →
  필드 캐시 비우기 → `pushMarkers(true)` → 로그.
- 초기화 후 첫 지도 프레임에서 페어가 다시 쌓인다.
- 디버그 토글과 마찬가지로, 초기화는 사용자 확인을 받는다.

---

## 10. 성능

| 항목 | 목표/예상 |
|---|---|
| 엔진 아이콘 검출 | 1920×1241, 템플릿 3~4개, **10ms 이하** |
| 검출 주기 | 0.5초 또는 pose 8 atlas px 이동 시 |
| 앱 페어링 | 아이콘 20개 × 후보 10개, **1ms 이하** |
| 필드 조회 | 마커 100개 × 페어 20개, **1ms 이하** |
| DB upsert | 프레임당 0~5건, 1초 스로틀 |
| 마커 FPS | 기존 10fps 유지, 체감 저하 없음 |

- 아이콘 검출은 SIFT/flow와 같은 워커 스레드에서 실행한다. 10ms가 넘으면
  검출 주기를 1초로 늘리거나 템플릿 수를 줄인다.
- 필드 rebuild는 페어 upsert/맵 변경 시에만. 마커마다 페어를 다시 필터링하지
  않도록 셀 인덱스를 만든다.
- `markers:set`은 스냅/필드 결과가 바뀔 때만 방송한다(시그니처 비교).

---

## 11. 안전/리스크

| 리스크 | 영향 | 대응 |
|---|---|---|
| 게임 아이콘 오탐 | 잘못된 스냅/필드 | confidence threshold, kind/label 일치, 거리 12 px, 20개 제한 |
| 워프/신상 오매칭 | 마커가 다른 점으로 이동 | 1:1 할당, 모호성 margin, 2차 후보와 거리 차 확인 |
| 아이콘 변형/가림 | 검출 누락/깜빡임 | 1.5초 grace, 이동평균, 변형 템플릿 추가 |
| HoYoLAB 데이터 갱신 | 페어 좌표 불일치 | `points_stamp`/개별 좌표 차이 무효화 |
| atlas 갱신 | 전체 페어 무효 | `atlas_stamp` 무효화 |
| 층/맵 혼합 | 다른 층에 보정 적용 | `(map_id, floor_key)` 분리, map/floor 변경 시 캐시 clear |
| 필드 외삽/과적합 | 정확한 지역 왜곡 | 3개 비공선 + coverage gate + clamp 12 px |
| synthetic 마커 클릭 | 수집 토글 오동작 | `point_id < 0` 가드, 비수집 처리 |
| 성능 저하 | 마커 FPS 하락 | 검출 0.5초 스로틀, 셀 인덱스, 시그니처 방송 |
| 사용자 혼란 | “왜 어떤 마커만 보정?” | 설정/로그에 coverage/페어 수 표시, 초기화 버튼 |

추가 원칙:

- 보정은 **표시 레이어**만 바꾼다. `marker_cache`/`collected_states`/HoYoLAB
  동기화 데이터는 건드리지 않는다.
- 보정이 실패하면 **raw HoYoLAB 좌표로 폴백**한다. 마커를 숨기지 않는다.
- 보정 데이터는 로컬 전용이며 네트워크로 보내지 않는다.

---

## 12. 테스트 계획

### 12.1 엔진 단위 테스트

`app/engine/tests/test_map_icons.py` (신규):

1. 합성 프레임에 워프/신상 템플릿을 붙이고 검출 좌표/앵커가 정확한지.
2. 템플릿이 없거나 confidence가 낮으면 빈 결과.
3. 같은 아이콘이 여러 개일 때 NMS가 중복을 제거하는지.
4. 캡처 폭이 1920과 다를 때 템플릿/앵커 스케일이 맞는지.
5. UI 마스크 영역의 아이콘은 검출하지 않는지.
6. 검출 시간이 예산(10ms) 이내인지(느슨한 상한).

### 12.2 앱 단위 테스트

`app/tests/map-calibration.test.ts` (신규):

1. `pairIcons`:
   - 같은 kind/label의 가까운 점 1:1 매칭.
   - 12 px 밖은 거부.
   - 두 점이 2 px 이내로 경합하면 모호성 거부.
   - 서로 다른 kind는 매칭하지 않음.
2. `buildField`:
   - 페어 3개(비공선)로 국소 아핀이 정확히 복원되는지(합성 오프셋).
   - 페어가 일직선이면 IDW 폴백으로 전환되는지.
   - 페어 2개 이하면 null.
   - coverage 밖이면 null.
   - `MAX_OFFSET` clamp.
   - confidence 가중/조건수 gate.
3. `markerAnchorDy`:
   - label 2/3 map mode = `-radius`.
   - collectible/minimap = 0.
4. `syntheticPointId`:
   - 같은 atlas 좌표에서 안정적인 음수 ID.
   - kind별로 충돌하지 않음.

`app/tests/persistence.test.ts` 확장:

1. `map_calibration` upsert/조회/삭제.
2. `floor_key` null 처리.
3. `map_calibration_meta` 스탬프 저장/조회.
4. v2→v3 마이그레이션 후 기존 테이블 데이터 보존.

### 12.3 통합/픽스처

`research/fixtures/live-2026-12-09/`:

- `frames/city-map.png`, `frames/oasis-map.png`
  - 사용자가 제공한 3456×2234 스크린샷. 디버그 오버레이가 포함되어 있으므로
    앱 페어링/필드 테스트에는 사용할 수 있지만, 엔진 템플릿 원본으로는 쓰지 않는다.
- `frames/city-clean.png`, `frames/oasis-clean.png`
  - 디버그 토글을 끈 상태의 게임 창 캡처(엔진 검출 테스트용). 사용자가 촬영
    가능할 때 추가한다.
- `truth/map-icons.json`
  - 수동 측정한 게임 아이콘 atlas 앵커와 HoYoLAB 점.
  - 예:
    ```json
    {
      "map_id": 2,
      "city": {
        "affine": [0.11375, -0.000036, 8168.467, 0.000036, 0.11375, 4400.947],
        "icons": [
          { "point_id": 100673, "kind": "waypoint", "atlas": [8299.5, 4535.3] },
          { "point_id": 100674, "kind": "waypoint", "atlas": [8381.0, 4557.6] },
          { "point_id": 100675, "kind": "waypoint", "atlas": [8440.0, 4585.6] }
        ],
        "missing": [
          { "kind": "statue", "atlas": [8366.0, 4542.0] }
        ]
      }
    }
    ```
  - 실제 구현 시 정밀 측정값으로 채운다.

통합 테스트:

1. 도시 픽스처: 페어링 후 `100674`/`100675` 스냅이 게임 앵커와 1.5 px 이내.
2. 오아시스 픽스처: `106181`/`106193`/`106194` 스냅 이동량 < 1 px.
3. 중앙 신상 synthetic 마커가 추가되고 label 2로 표시.
4. 도시 동쪽 수집품 필드 적용 후 이동량 3~6 px, 중앙/오아시스 < 1 px.
5. 페어 2개 이하일 때 수집품 이동 0.
6. `map/floor` 변경 시 스냅/필드 캐시가 비워짐.

### 12.4 라이브 검증 체크리스트

1. 앱 재시작 → 설정에서 “지도 아이콘 보정” 켬.
2. 스네즈나야성 지도 열기 → 워프/신상 마커가 게임 아이콘과 일치하는지.
3. 중앙 신상 마커가 새로 표시되는지.
4. 동쪽 날개 수집품이 게임 지형에 맞게 이동했는지.
5. 테플로 오아시스 지도 열기 → 기존 정확한 마커가 그대로인지.
6. 설정에서 페어 수/coverage 확인, “지도 보정 초기화” 동작 확인.
7. 디버그 캡처 토글을 켜고 스크린샷으로 최종 확인 후 다시 끔.
8. 앱 로그에 오탐/거부 사유가 반복되지 않는지 확인.

### 12.5 수용 기준

- **구조물**: 도시/오아시스의 워프·신상·도메인 스냅 잔차 **1.5 atlas px 이내**.
- **중앙 신상**: synthetic 마커가 게임 아이콘 위치에 표시.
- **수집품**: 도시 동쪽 날개 3~6 px 이동, 도시 중앙/오아시스 **1 px 이내** 유지.
- **보정 상한**: 어떤 마커도 **12 atlas px 초과** 이동하지 않음.
- **앵커**: label 2/3 배지 아래 끝이 좌표에 오고, 히트박스가 일치.
- **성능**: 검출 10ms 이하, 마커 FPS 저하 없음.
- **테스트**: 엔진 pytest, 앱 vitest, `npm run typecheck` 통과.
- **안전**: 보정 실패 시 raw 폴백, DB 원본 불변.

---

## 13. 구현 단계

### Phase 0 — 실측/픽스처 (실측 완료, 픽스처 정리 대기)

- 2026-12-09 스크린샷 SIFT 정합, 오프셋 측정 완료.
- `research/fixtures/live-2026-12-09/`에 스크린샷/ground truth/clean 캡처를 정리한다.
- 이 문서 작성 완료.

### Phase 1 — 렌더 앵커 (독립, 저위험)

- `markerAnchorDy` 헬퍼 + 테스트.
- `MarkerCanvas` Pixi holder/DOM 히트박스에 적용.
- 미니맵/수집품 불변 확인.
- 출구: typecheck/tests, 라이브 육안 확인.

### Phase 2 — 엔진 아이콘 검출 (feature flag off)

- `map_icons.py`, 템플릿/`map_icons.json`, `engine_main.py` 연동.
- `LocationMessage.icons` 프로토콜/검증.
- 검출 로그만 켜고 앱 표시는 변경하지 않는다.
- 출구: 픽스처에서 검출 precision/recall 확인, 마커 영향 0.

### Phase 3 — 앱 페어링 + 구조물 스냅

- `map-calibration.ts`의 `pairIcons`, `KIND_LABELS`, `syntheticPointId`.
- `main.ts` `handleLocation`에서 페어링/스냅 캐시.
- `pushMarkers`에 스냅/synthetic 통합.
- 설정 토글 `map.calibration.enabled` (개발 on, 패키지 off).
- 출구: 도시/오아시스 픽스처, 중앙 신상, 플리커 없음.

### Phase 4 — 페어 영속화 + 수집품 필드

- `db.ts` v3, `persist.ts` calibration 메서드.
- `MapCalibration` 필드 build/조회/캐시.
- `pushMarkers` 수집품 적용.
- 페어 upsert 스로틀/무효화/스탬프.
- 출구: 도시 동쪽 3~6 px, 중앙/오아시스 1 px 이내, 페어 2개 이하 보정 0.

### Phase 5 — 설정/진단/초기화 + 라이브 검증

- `ControlApp.tsx` 지도 보정 섹션, `state:get`, IPC, preload.
- 로그/coverage/거부 사유.
- 라이브 체크리스트 수행.
- 출구: 사용자 확인, 디버그 토글 off.

### Phase 6 — 기본값/정리

- 패키지 빌드 기본값 결정(라이브 오탐 0건 후 on).
- README/문서 업데이트.
- 불필요한 로그/디버그 코드 정리.
- 출구: 릴리스 빌드에서 회귀 없음.

---

## 14. 파일별 변경 예상

| 파일 | 변경 |
|---|---|
| `app/engine/map_icons.py` | 신규. 템플릿 로드/검출/NMS/앵커. |
| `app/engine/engine_main.py` | 안정 프레임에서 검출 호출, `engine.location.icons` 추가. |
| `app/engine/tests/test_map_icons.py` | 신규. 검출/스케일/NMS/성능 테스트. |
| `app/game-data/templates/map_icons/*.png` | 신규. 깨끗한 캡처에서 추출한 템플릿. |
| `app/game-data/templates/map_icons/map_icons.json` | 신규. 앵커/임계값. |
| `app/electron/protocol.ts` | `MapIconKind`, `MapIcon`, `LocationMessage.icons?`, 검증. |
| `app/electron/map-calibration.ts` | 신규. 페어링/필드/ID/클램프 순수 함수. |
| `app/electron/db.ts` | 스키마 v3 마이그레이션. |
| `app/electron/persist.ts` | calibration upsert/조회/삭제/meta. |
| `app/electron/main.ts` | 아이콘 처리, 페어링, 스냅, 필드 적용, IPC, 로그. |
| `app/electron/marker-anchor.ts` | 신규(또는 `marker-sizing.ts`에 추가). 앵커 dy. |
| `app/electron/preload.ts` | `map_calibration:clear` allowlist. |
| `app/src/control/ControlApp.tsx` | 지도 보정 설정/상태/초기화 UI. |
| `app/src/overlay/MarkerCanvas.tsx` | label 2/3 앵커 dy, 히트박스. |
| `app/tests/map-calibration.test.ts` | 신규. 페어링/필드/ID. |
| `app/tests/marker-anchor.test.ts` | 신규. 앵커 dy. |
| `app/tests/persistence.test.ts` | v3/calibration CRUD/보존. |
| `app/README.md` | 기능/설정/초기화/한계 문서화. |
| `research/fixtures/live-2026-12-09/` | 스크린샷/clean 캡처/truth JSON. |
| `docs/plans/2026-12-09-map-icon-calibration.md` | 이 문서. |

---

## 15. 열린 결정

1. **초기 검출 범위**
   - 워프/신상만? 도메인/거점/궁전/감실까지?
   - 권장: Phase 2는 워프/신상만, Phase 3에서 도메인 계열 추가.
2. **템플릿 소스**
   - 깨끗한 게임 캡처를 사용자가 촬영해야 한다. 디버그 스크린샷은 오버레이
     배지가 포함되어 템플릿 원본으로 부적합.
   - 권장: 디버그 토글을 끈 상태에서 도시/오아시스 캡처 2장을 추가로 받는다.
3. **필드 알고리즘**
   - 국소 아핀 vs 그리드 IDW vs TPS.
   - 권장: 국소 아핀 + IDW 폴백으로 시작, 잔차를 보고 그리드/TPS 검토.
4. **미니맵 적용**
   - 1차는 지도 모드만. 미니맵은 기존 중심 앵커 유지.
   - 미니맵에도 4 px 오차가 보이면 Phase 6에서 atlas-space 필드를 적용.
5. **중앙 신상 synthetic 마커**
   - 클릭 시 아무 동작 없음? 정보 표시? 수집 불가.
   - 권장: 1차는 비수집/무동작, 로그만.
6. **층 필터**
   - 지하 마커를 지표에 동굴 배지로 표시하는 것은 별도 계획.
   - 이 계획에서는 `(map_id, floor_key)` 분리만 보장.
7. **패키지 기본값**
   - `map.calibration.enabled` 기본 off. 라이브 오탐 0건 후 on.
8. **DB 백업**
   - v3 마이그레이션 전 `VACUUM INTO` 백업을 넣을지.
   - 권장: 넣는다. 기존 v1→v2 백업과 같은 패턴.

---

## 16. 부록

### 16.1 2026-12-09 측정 요약

| 항목 | 값 |
|---|---|
| 도시 SIFT | 130 inliers, median error 0.09 px |
| 오아시스 SIFT | 117 inliers, median error 0.18 px |
| 도시 스케일 | 0.11375 atlas/screenshot px (engine zoom 4.88) |
| 오아시스 스케일 | 0.113776 atlas/screenshot px (engine zoom 4.88) |
| 도시 동쪽 워프 오프셋 | +4.5 atlas px (≈20 DIP) |
| 도시 중앙 신상 누락 | 최근접 HoYoLAB 점 30.8 px |
| 핀형 배지 앵커 차이 | 약 18 DIP |
| 오아시스 신상/워프 | 0~0.7 atlas px |

### 16.2 필드 수식

```text
pair i: h_i (HoYoLAB atlas), g_i (game atlas)
d_i = g_i - h_i

query p:
  N(p) = nearest K pairs | dist(p, h_i) <= R, confidence_i >= 0.8
  if |N(p)| < 3: return null
  if p outside coverage: return null

  # 1차: local affine d(h) = A h + b
  if nearest-3 non-collinear:
      M_i = [hx_i, hy_i, 1]
      w_i = confidence_i / (dist(p, h_i)^2 + 16)
      solve (MᵀWM)c = MᵀWd
      d(p) = A p + b
      if cond(MᵀWM) > 1e6 or residual > 2: fall back to IDW
  # 폴백: IDW
  else:
      w_i = confidence_i / (dist(p, h_i)^2 + 16)
      d(p) = Σ w_i d_i / Σ w_i

  if |d(p)| > 12: d(p) = 12 * d(p)/|d(p)|
  return d(p)
```

### 16.3 프로토콜 예시

```json
{
  "type": "engine.location",
  "affine": [0.11375, -0.000036, 8168.467, 0.000036, 0.11375, 4400.947],
  "zoom": 4.88,
  "inliers": 130,
  "score": 0.98,
  "floor_id": null,
  "map_id": 2,
  "icons": [
    { "kind": "waypoint", "x": 1098.2, "y": 925.4, "confidence": 0.93 },
    { "kind": "statue", "x": 1450.1, "y": 1120.7, "confidence": 0.91 }
  ]
}
```

### 16.4 참고 코드

- `app/engine/engine_main.py`
  - `handle_location`/`LocationMessage` 전송 블록
  - `self.detector` (기존 템플릿 매칭 패턴)
- `app/engine/detector.py`
  - `MapUiDetector`의 `cv2.matchTemplate`/스케일/NMS 패턴
- `app/electron/main.ts`
  - `handleLocation`, `pushMarkers`, `bboxForPose`, `markerVisible`
- `app/electron/projection.ts`
  - `projectMarkerDip`, `viewBBox`, `affineScale`
- `app/src/overlay/MarkerCanvas.tsx`
  - `drawMarkers`, Pixi holder, DOM 히트박스
- `app/electron/marker-sizing.ts`
  - `markerMetrics`, `MarkerZoomSizer`
- `app/electron/db.ts`, `app/electron/persist.ts`
  - 스키마/영속화 패턴

### 16.5 다음 단계

1. 이 문서 리뷰 후 Phase 1(렌더 앵커)을 먼저 적용한다.
2. Phase 2 템플릿용 깨끗한 게임 캡처(도시/오아시스)를 확보한다.
3. Phase 2 검출을 feature flag off로 구현하고 픽스처로 검증한다.
4. Phase 3 구조물 스냅을 켜고 라이브 확인한다.
5. Phase 4 수집품 필드를 켜고 도시 동쪽/중앙/오아시스를 비교한다.
6. 문제가 없으면 Phase 6에서 기본값을 켠다.

---

## 17. 구현 결과 (2026-12-09)

### 17.1 적용 범위

Phase 1–5를 적용했다.

- **Phase 1**: `markerAnchorDy` + `MarkerCanvas` Pixi/DOM 히트박스. label 2/3만 지도
  모드에서 배지 아래 끝이 좌표에 온다.
- **Phase 2**: `app/engine/map_icons.py`, `engine_main.py` 연동, `LocationMessage.icons`
  프로토콜/검증. 초기 템플릿은 **워프/신상/비경 3종**.
- **Phase 3**: `map-calibration.ts`의 페어링/synthetic/필드, `main.ts`의 스냅 캐시·
  synthetic 마커·입력 가드·설정 토글.
- **Phase 4**: DB v3(`map_calibration`, `map_calibration_meta`), persist CRUD/스탬프,
  수집품 국소 필드, 1초 upsert 스로틀, atlas/points/version 무효화.
- **Phase 5**: 설정 UI(상태/토글/전체·현재 지도 초기화), `state:get.calibration`,
  `map_calibration:settings|clear`, preload allowlist, 로그/진단. 토글은 앱 표시뿐
  아니라 `app.set_map_icons`로 엔진 검출까지 즉시 켜고 끈다.

### 17.2 템플릿/검출 실측

깨끗한 캡처 `research/fixtures/live-2026-12-08/frames/map_open.png`(3456×2234,
오버레이 없음)에서 템플릿을 추출했다. `live-2026-12-09` 실촬영본이 아직 없어
2026-12-08 clean 프레임을 사용했으며, `truth/map_warps.json`의 수동 측정 앵커와
교차 검증했다.

| kind | source rect | anchor(좌상단→px) | threshold |
|---|---|---|---|
| waypoint | 2347, 803, 52, 74 | 25, 70 (핀 끝) | 0.84 |
| statue | 1721, 1114, 76, 108 | 37, 102 (받침 끝) | 0.80 |
| domain | 2678, 2028, 84, 84 | 42, 42 (아이콘 중심) | 0.80 |

- 3456/1920 캡처 모두 **워프 9 + 신상 1 + 비경 1** 검출. 워프 핀에 일부 가려진
  두 번째 비경 아이콘은 오탐하지 않는다.
- 검출 앵커를 truth affine으로 atlas에 투영한 뒤 같은 종류 HoYoLAB 점과의 거리:
  **1.66–7.11 atlas px**(비경 2.86 px 포함). 모두 `MAX_PAIR_DISTANCE_ATLAS=12` 안이다.
- 비경은 게임 아이콘 중심을 앵커로 쓴다. 앱의 비경(154) 구조물 마커는 중심 앵커를
  유지하므로 별도 렌더 오프셋 없이 게임 아이콘과 일치한다.

### 17.3 계획 대비 편차

1. **검출 비용**: 1920×1241에서 3템플릿 기준 약 **90–120ms**(워커 스레드, 0.5초
   스로틀). 계획의 10ms 목표는 미달이지만 위치 추적 hot path가 아니며, 2Hz
   검출로 지도 열림 중 CPU 부담을 제한한다. 필요하면 검출 폭 축소/마스크 NCC
   최적화를 후속으로 한다.
2. **페어 confidence**: 계획 6.2의 `1 - dist/12`를 그대로 쓰면 실측 4.5px
   오프셋 페어가 0.8 gate를 통과하지 못한다. 구현은 `confidence`를 **검출
   품질**로 두고 `distance`를 별도 보관한다. 필드 가중치는 confidence를 쓴다.
3. **스냅 만료**: 엔진은 지도가 정지하면 `engine.location`을 다시 보내지 않는다.
   따라서 스냅/synthetic 만료는 벽시계 재페인트가 아니라 **아이콘이 실린
   location 프레임**에서만 진행한다. 정지 화면에서 1.5초 후 마커가 사라지던
   문제를 방지한다.
4. **개별 페어 좌표 drift 검사**: atlas/points/version 스탬프 무효화는 구현했지만,
   개별 HoYoLAB 좌표가 저장값과 2px 이상 달라지는 경우의 무효화는 후속이다.
5. **픽스처**: `research/`는 gitignore 대상이라 `live-2026-12-09` 추출 스크립트와
   실촬영 픽스처는 커밋되지 않는다. 템플릿 PNG/JSON은 `app/game-data`에 포함된다.

### 17.4 검증

- `app`: `npm run typecheck` 통과, `npx vitest run` **44 files / 376 tests** 통과
  (Python fixture 통합 + 실측 앵커 픽스처 포함).
- `app/engine`: `pytest app/engine/tests` **219 passed, 6 skipped**.
- `map_icons.py` synthetic tests 8개 통과(앵커/스케일/NMS/마스크/누락/설정 gate/성능 상한).
- 실제 클린 캡처 검출/페어링 교차 검증 완료(§17.2).
- 라이브 게임 창에서의 최종 육안 확인은 사용자 환경에서 남아 있다.
