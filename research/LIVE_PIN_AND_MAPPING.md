# HoYoLAB 실제 Pin/Unpin·조회·게임 지도 매핑 조사

조사일: 2026-11-06. 사용자가 허용한 Chrome 로그인 세션에서 상자 하나를 실제 표시·해제했다.
스크린샷은 촬영하지 않았고 쿠키·토큰 값을 추출하거나 파일에 저장하지 않았다.

## 1. 실제 저장 왕복 검증 결과

대상은 공식 상자 마커 `point_id=107135`, `map_id=2`, `label_id=46`, `area_id=16`이다.
지하 정보는 `point_group={group_id:248, floor_id:372}`다. 사용자 지정 핀은 아니다.

| 단계 | HTTP / retcode | 대상 상태 | 지도 전체 표시 목록 수 |
|---|---|---|---|
| 서버에서 원래 상태 조회 | 200 / 0 | 미표시 | 1,739 |
| 사이트의 개별 Pin 동작 실행 | 200 / 0 | 표시 요청 성공 | — |
| 서버 목록 재조회 | 200 / 0 | 대상 포함 | 1,740 |
| 같은 마커의 Unpin 동작 실행 | 200 / 0 | 해제 요청 성공 | — |
| 서버 목록 재조회 | 200 / 0 | 대상 제외 | 1,739 |

마지막 서버 목록의 모든 `point_id`를 정렬해 최초 서버 스냅샷과 비교했고 완전히 일치했다.
단순히 목록 개수만 비교한 것이 아니다. 대상은 원래의 미표시 상태로 돌아왔다.
조사용 XHR 관찰기를 제거하고 팝업과 지도 위치도 복구했다.

기록: [hoyolab-live-pin-evidence.json](hoyolab-live-pin-evidence.json).

## 2. 실제 요청 API

기본 URL:

```text
https://sg-public-api.hoyolab.com/common/map_user/ys_obc
```

| 역할 | 메서드 | 경로 |
|---|---|---|
| 지도별 표시 상태 읽기 | GET | `/v1/map/point/mark_map_point_list` |
| 공식 마커 Pin | POST | `/v1/map/point/add_mark_map_point` |
| 공식 마커 Unpin | POST | `/v1/map/point/new_del_mark_map_point` |

읽기 쿼리:

```text
?map_id=2&app_sn=ys_obc&lang=ko-kr
```

Pin과 Unpin은 같은 JSON 필드를 사용하지만 경로가 다르다. 실제 관찰한 본문:

```json
{
  "map_id": 2,
  "point_id": 107135,
  "app_sn": "ys_obc",
  "lang": "ko-kr"
}
```

Pin 응답은 `retcode=0`, `data.id=47110146`이었다. 이 ID는 표시 기록의 ID다.
공식 마커 ID `107135`와 다르며, 실제 Unpin 요청은 기록 ID가 아닌 `point_id=107135`를 사용했다.
Unpin도 HTTP 200, `retcode=0`을 확인했다. 쓰기는 사이트의 `individualMark`를 통해 실행했으며,
아래 읽기 예제와 달리 독립적인 raw fetch 쓰기를 추가로 실행한 것은 아니다.

`batch_mark_map_point` 경로와 payload는 배포 코드에서 확인했지만 이번에는 실행하지 않았다.
추가/해제의 중복 호출·서버 멱등성·호출 제한도 이번 검증 범위 밖이다.

## 3. 브라우저 확장에서 어떻게 읽는가

로그인된 지도 페이지의 MAIN world에서 다음과 같은 fetch로 실제 조회에 성공했다.

```js
const url = new URL(
  'https://sg-public-api.hoyolab.com/common/map_user/ys_obc/v1/map/point/mark_map_point_list'
);
url.search = new URLSearchParams({
  map_id: '2', app_sn: 'ys_obc', lang: 'ko-kr'
});
const response = await fetch(url, { credentials: 'include' });
if (!response.ok) throw new Error(`HTTP ${response.status}`);
const result = await response.json();
if (result.retcode !== 0) throw new Error(`HoYoLAB ${result.retcode}`);
const marked = new Set(result.data.list.map(record => record.point_id));
const collected = marked.has(107135);
```

실측 결과는 `retcode=0`, 목록 1,739개, 대상 미포함이었다. 반환된 기록 필드:

```text
point_id, map_id, id, fresh_end_time, label_id
```

`fresh_end_time`는 보존하되 재생성·알림 의미는 추가 검증해야 한다.
실제 게임의 상자 개봉 이력을 직접 읽는 API가 아니라 사용자가 호요랩에서 표시한 기록이다.

확장 프로그램 구성:

1. 호요랩 지도에 한정한 MAIN-world 어댑터가 페이지 컨텍스트로 조회·저장한다.
2. 필요한 ID·상태·좌표와 요청 결과만 Content Script에 전달한다.
3. Content Script → Service Worker → Native Messaging → 앱으로 정규화 데이터를 전달한다.
4. 앱에는 비밀번호·쿠키·토큰을 전달하지 않는다.
5. 앱 변경은 desired-state로 저장하고 원격 조회 → 필요한 경우에만 추가/해제 → 재조회로 확인한다.
6. 로그인 만료·계정 변경·브라우저 종료 시 대기 작업을 보존하고 다른 계정에 적용하지 않는다.

MAIN-world 코드는 페이지와 같은 신뢰 경계를 갖는다. 주고받을 메시지의 필드·출처·스키마를 제한하고
페이지에서 온 문자열을 앱 명령이나 임의 URL로 실행하는 브리지는 만들지 않는다.
브라우저의 인증 쿠키 전달·서드파티 쿠키 정책에 따라 환경별 재검증이 필요하다.
이번에 성공한 것은 현재 Chrome의 페이지 컨텍스트이며, 확장 isolated world나 Electron에서의 직접 호출 성공을 뜻하지 않는다.

### 목록 범위 주의

조사 시작 시 Vuex에 있던 목록은 227개였으나, `map_id=2`만 지정한 서버 조회는 1,739개였다.
사이트 코드에는 지역·기타 조건을 합쳐 조회하는 경로도 있다. 메모리에 있는 목록이 지도 전체라고 가정하면 안 된다.
정상 응답·필터·범위·지도 ID를 확인한 전체 스냅샷만 authoritative 상태로 사용한다.
다른 지도는 각 `map_id`로 별도 조회한다. 한 지도의 목록에 없다는 이유로 다른 지도 상태를 삭제하지 않는다.
응답에 페이지네이션 메타데이터가 추가되는지도 어댑터에서 점검해야 한다.

## 4. 공개 좌표 데이터 조회

좌표·종류 데이터는 로그인 상태 기록과 분리된 공개 경로에서 읽을 수 있다.

```text
https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc
GET /v3/map/point/list?map_id=2&label_ids=13&app_sn=ys_obc&lang=ko-kr
GET /v1/map/point/info?point_id=107135&app_sn=ys_obc&lang=ko-kr
```

이번 `label_ids=13`은 상자 상위 카테고리다. `label_ids=2`를 단순히 일곱신상 개별 종류 ID로 넣은
이전 요청은 빈 목록을 반환했지만, 상위 상자 카테고리 13으로는 3,600개가 반환됐다.
리프 종류 ID와 목록 API의 상위 카테고리 필터를 구분해야 한다.
전체 자원 확보에는 label tree와 point-group/층별 조회 경로까지 확인해야 한다.
이번 조회 결과가 지도 내 존재하는 모든 상자를 망라한다고 별도로 증명한 것은 아니다.

공개 목록의 주요 필드:

```text
id, label_id, area_id, x_pos, y_pos,
point_group: {group_id, floor_id}
```

## 5. HoYoLAB 좌표 → 기존 전체 지도 이미지 좌표

기존 `genshin_resources.json`의 `id`와 HoYoLAB의 `point.id`가 연결 키다.
진행 기록의 `point_id`를 여기에 조인한다. 이름이나 근접 좌표로 상태를 연결할 필요가 없다.

검증한 변환은 다음과 같다. 양쪽 모두 오른쪽이 +X, 아래쪽이 +Y다.

```text
atlas_x = hoyolab_x × 0.5 + offset_x[map_id]
atlas_y = hoyolab_y × 0.5 + offset_y[map_id]
```

| map_id | 지도 | offset_x | offset_y | 반환 표본 / 기존 ID 대응 |
|---|---|---:|---:|---:|
| 2 | 티바트 | 12103.5 | 8205.5 | 3600 / 3599 |
| 7 | 연하궁 | 19612.5 | 5241.5 | 108 / 108 |
| 9 | 층암거연 지하 | 22000 | 5330 | 90 / 90 |
| 34 | 지난날의 바다 | 24368 | 5422 | 48 / 48 |

총 3,846개 반환 표본 중 기존 데이터에 있는 3,845개의 종류·지역이 모두 일치했다.
3,845개 모두 변환 후 좌표 오차가 축별 최대 약 0.05픽셀 이내였다. 기존 좌표가 소수점 한 자리로 저장된 것과 일치한다.
기존 데이터에 없는 1개는 신규 또는 데이터 차이로 취급하고 원격 좌표로 추가해야 한다.
이 상수들은 현재 추출된 `teyvat_full_map.png` 합성 지도에 대한 값이다. 배경 지도 재생성 시 함께 버전 관리한다.

검증 수치: [hoyolab-atlas-mapping-validation.json](hoyolab-atlas-mapping-validation.json).

테스트 상자 예:

```text
HoYoLAB: (-3599.25, -7051.5), map_id=2
계산한 atlas: (10303.875, 4679.75)
기존 데이터: (10303.9, 4679.8), floor=372
```

## 6. 게임에서 인식한 지도 → 오버레이 화면 좌표

기존 Python 엔진의 바이트코드와 포함된 설명문에서 다음을 확인했다.

- `locate_screen_center`가 반환하는 `map_x`, `map_y`는 전체 지도 이미지의 픽셀 좌표다.
- `zoom`은 **게임 화면 물리 픽셀 / 전체 지도 이미지 픽셀**이다.
- `_match_index`는 SIFT/FLANN 대응점으로 `estimateAffinePartial2D`와 RANSAC을 사용한다.
- 화면 중심을 atlas로 변환하고 affine 배율의 역수를 이용해 zoom을 만든다.
- `genshin_location` 메시지는 `map_x`, `map_y`, `zoom`, `floor`, `game_left`, `game_top`, `game_w`, `game_h`를 포함한다.

북쪽이 위인 큰 지도에서는 화면 중심 `(cx,cy)`, 배율 `z`, 게임 캡처 크기 `(W,H)`에 대해:

```text
capture_x_px = W/2 + (marker_atlas_x - cx) × z
capture_y_px = H/2 + (marker_atlas_y - cy) × z
```

그다음 캡처 물리 픽셀을 Electron의 DIP 좌표로 바꾼다.
게임 콘텐츠 영역의 데스크톱 DIP 위치를 `(gx,gy)`, 캡처 픽셀/DIP 배율을 `(sx,sy)`,
오버레이 창의 데스크톱 DIP 위치를 `(ox,oy)`라고 하면:

```text
overlay_x_dip = gx + capture_x_px/sx - ox
overlay_y_dip = gy + capture_y_px/sy - oy
```

`sx = capture_pixel_width / game_content_dip_width`로 계산한다. Retina·Windows DPI에서 물리 픽셀과 DIP를 섞지 않는다.
게임 창 테두리·제목 표시줄은 콘텐츠 영역에서 제외하고, 매칭용 crop 좌표는 원래 캡처 좌표로 환산한다.
마커가 캡처 영역 밖이거나 층이 다르면 렌더링·클릭 대상에서 제외한다.

예를 들어 1920×1080 캡처, 2× Retina, 지도 중심=(10300,4680), zoom=2이면
테스트 상자의 캡처 위치는 약 (967.75,539.5) 물리 픽셀이다.
게임 내부 DIP 위치는 약 (483.875,269.75)이며, 이후 게임·오버레이 원점을 반영한다.
이는 수식 예제이며 실제 게임 캡처를 측정한 결과는 아니다.

더 일반적인 구현에서는 중심·zoom만 보내지 않고 매칭의 2×3 affine 행렬을 유지한다.
게임 캡처→atlas 변환을 `A`라고 할 때 마커는 `inverse(A)`로 캡처에 투영한다.
매칭 전에 query 이미지를 축소했다면 그 축소 배율을 A에 합성해 원본 캡처 기준으로 만든다.
미니맵처럼 회전하는 화면은 이 경로로 회전 성분까지 보존해야 한다.

## 7. 지하 층과 상태 조인

테스트 상자는 HoYoLAB `floor_id=372`와 기존 JSON `floor=372`가 일치한다.
`floor_id`가 같아야 같은 지도 평면에 표시한다. 번호상 가깝거나 같은 화면 좌표라는 이유로 다른 층을 합치지 않는다.
다른 지도도 포함해 `provider + map_id + point_id`, 층은 `point_group_id + floor_id`를 명시적으로 보존한다.
층 미인식 시 모든 지하 마커를 같은 평면에 표시하지 않고 수동 선택이나 층 구분 상태를 제공한다.

## 8. 제품 구현에 반영할 결론과 남은 검증

- 수집 상태는 좌표가 아닌 공식 `point_id`로 연동한다.
- 원격 좌표는 `map_id`별 변환으로 기존 atlas에 배치한다.
- 게임 인식 결과는 같은 atlas 좌표계이므로 화면 투영만 하면 된다.
- 로컬 JSON에 `map_id`가 없으므로 원격 메타데이터로 보충해야 한다. `area_id`와 `map_id`는 다른 개념이다.
- 새 마커는 원격 좌표·층 메타데이터를 추가하고 atlas 버전별 변환을 적용한다.
- 원격 저장은 검증된 단건 경로부터 연결한다. 일괄·중복·서버 실패·계정 전환·재생성 아이템 의미는 추가 검증한다.
- 실제 Wine 캡처→매칭→오버레이 정렬은 아직 측정하지 않았다. 사용자의 요청에 따라 이번 조사에서는 게임 화면을 캡처하지 않았다.

## 근거

- 로그인된 사용자 Chrome의 HoYoLAB 지도에서 단일 마커 왕복 변경 및 서버 재조회.
- 현재 사이트의 배포 코드: https://act.hoyolab.com/ys/app/interactive-map/1_6be3a4156dff00602a2f.js
- 지도 메타데이터 코드: https://act.hoyolab.com/ys/app/interactive-map/bundle_cecaae550a4003092d80.js
- 공개 상자 목록: https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc/v3/map/point/list?map_id=2&label_ids=13&app_sn=ys_obc&lang=ko-kr
- `genshin_resources.json`.
