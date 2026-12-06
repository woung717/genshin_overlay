# HoYoLAB 지도 연동 조사 — 2026-11-06

후속 실측 결과: [실제 Pin/Unpin·조회·게임 지도 매핑](LIVE_PIN_AND_MAPPING.md).
아래 내용은 첫 읽기 전용 조사 기록이다. 후속 조사에서 단일 마커의 추가·해제와 원상 복구,
페이지 fetch 조회, 4개 지도 3,845개 대응 마커의 좌표 변환까지 검증했다.

## 조사 범위

사용자가 열어 둔 Chrome의 HoYoLAB 지도 탭을 접근성 텍스트로 읽고,
동일 사이트가 공개 배포하는 HTML·JavaScript와 비로그인 공개 마커 상세 API를 분석했다.
스크린샷 촬영, 로그인 쿠키·토큰 추출, 계정의 핀·수집 기록 변경은 하지 않았다.

## 가장 중요한 결과: Pin은 별도 즐겨찾기가 아니다

공식 마커 상세 코드의 `individualMark`는 `marked` 상태에 따라 추가·해제를 요청한다.
그 동작의 분석 이벤트명이 Pin/UnPin이다. 동일한 `markPointList`가 카테고리 진행 수와
완료 지점 투명도·숨김에 쓰인다. 앱의 수집 완료 기록과 이 상태를 연결해야 한다.

사용자 지정 핀과 핀 유형·컬렉션은 `spot` / `spot_kind`라는 별도 기능이다.
게임 내 핀 동기화도 별도 메뉴와 요청 경로를 사용한다.
독립 즐겨찾기 기능을 추가하더라도 공식 마커 Pin/UnPin과 다른 상태로 취급한다.

## 확인된 데이터 구조

- 프런트엔드: Vue 2.7.14, Vuex, Leaflet 관련 지도 코드.
- 공식 마커: `id`, `map_id`, `label_id`, `area_id`, `x_pos`, `y_pos`.
- 수집 상태 목록: `point_id`(공식 마커 ID), `label_id`, `id`(표시 기록 ID)를 사용한다.
- `shown_types`는 URL의 종류 표시 필터이며 수집 상태 목록이 아니다.
- 로그인 후 지도 ID별로 상태 목록을 요청하고 `list`를 Vuex에 반영하는 코드가 있다.
- 일괄 변경은 `map_id`와 `list: [{point_id, is_delete}]`로 구성된다.

## 확인된 요청 경로

기본 호스트: `https://sg-public-api.hoyolab.com/common/map_user/ys_obc`

| 역할 | 메서드 | 경로 | 검증 수준 |
|---|---|---|---|
| 상태 목록 | GET | `/v1/map/point/mark_map_point_list` | 배포 코드 확인; 계정 API 미호출 |
| 개별 표시 | POST | `/v1/map/point/add_mark_map_point` | 배포 코드 확인; 미호출 |
| 개별 해제 | POST | `/v1/map/point/new_del_mark_map_point` | 배포 코드 확인; 미호출 |
| 일괄 변경 | POST | `/v1/map/point/batch_mark_map_point` | 배포 코드 확인; 미호출 |
| 사용자 핀 표시 | POST | `/v1/map/spot/edit_map_spot_mark` | 배포 코드 확인; 미호출 |
| 사용자 핀 유형 목록 | GET | `/v1/map/spot_kind/get_spot_kinds` | 배포 코드 확인; 미호출 |
| 사용자 핀 목록 | GET | `/v1/map/spot/get_map_spots_by_kinds` | 배포 코드 확인; 미호출 |
| 게임 핀 동기화 | POST | `/v1/map/spot_kind/sync_game_spot` | 배포 코드 확인; 미호출 |

표시는 단순 toggle API로 취급하지 않고 desired-state와 원격 재조회로 관리해야 한다.
현재 코드의 실제 요청·응답이 확인되기 전에는 중복 요청의 멱등성을 가정하지 않는다.
쿠키 인증은 브라우저 안에 유지하고 페이지 컨텍스트에서 정상 로그인 경로를 활용하는 어댑터를 설계한다.
이 경로들은 문서화된 공개 개발자 API로 확인된 것이 아니며, 사이트 변경에 맞춘 어댑터 유지가 필요하다.

## 기존 데이터와 ID·좌표 대응 검증

비로그인 공개 상세 API `/v1/map/point/info`를 이용해 ID 12, 13, 19, 25, 33을 조회했다.
5개 모두 기존 `genshin_resources.json`의 ID·종류·지역과 일치했다.
다섯 표본에서 아래 좌표 변환이 소수점 반올림 오차 범위(약 0.05px)로 일치한다.

```text
local_map_x ≈ remote_x_pos × 0.5 + 12103.5
local_map_y ≈ remote_y_pos × 0.5 + 8205.5
```

표본은 map_id=2의 일곱신상이다. 다른 지도·지하·상자·신규 데이터까지 일반화한 결과가 아니다.
좌표 값보다 공식 마커 ID를 상태 연결의 우선 기준으로 삼는다.
수치 표본은 `hoyolab-coordinate-samples.json`에 저장했다. 개인 계정 기록은 포함하지 않는다.

공개 `/v1/map/point/list` 및 `/v3/map/point/list`에 단순 `label_ids=2`를 주면
retcode=0이지만 빈 목록이 반환됐다. 정확한 필터·상위 종류 ID·캐시 분할 방식을 추가로 확인해야 한다.
이 결과를 전체 마커가 없다는 뜻이나 전체 조회 성공으로 취급하지 않는다.

## 다음 구현에 필요한 검증

1. 브라우저 확장을 통해 현재 지도에서 읽기 전용 상태 스냅샷을 가져온다.
2. 지도별 전체 상태 범위와 계정 식별, 페이지네이션·필터를 확인한다.
3. 상자·아이템·지하·다른 지도에서 공식 마커 ID 대응을 추가 검증한다.
4. 원하는 상태를 설정한 뒤 재조회하는 왕복 저장 테스트로 추가·해제와 중복 처리를 확인한다.
5. 새로고침·확장 재연결·계정 변경 시 복구와 격리를 확인한다.

## 조사 근거

- 사용자 Chrome의 지도 페이지: https://act.hoyolab.com/ys/app/interactive-map/
- 배포 진입 코드: https://act.hoyolab.com/ys/app/interactive-map/bundle_cecaae550a4003092d80.js
- 상태·마커 동작 코드: https://act.hoyolab.com/ys/app/interactive-map/1_6be3a4156dff00602a2f.js
- 공개 상세 표본: https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc/v1/map/point/info?app_sn=ys_obc&lang=ko-kr&point_id=12

공개 배포 파일 사본은 이 폴더에 보관했다. 실행하거나 수정해 사이트에 업로드하지 않았다.
