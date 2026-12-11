# HoYoLAB 인터랙티브 지도 연결 확장

Chrome/Edge MV3 확장이다. HoYoLAB 지도 페이지의 로그인 세션을 그대로 사용해
표시(marked) 상태를 읽고, 앱의 Pin/Unpin 요청을 페이지 컨텍스트에서 실행한 뒤
서버 목록을 다시 읽어 검증한다. 쿠키·비밀번호·토큰은 기본적으로 확장의 Service Worker나
데스크톱 앱으로 전달하지 않는다. 예외적으로 앱의 **HoYoLAB 지도 창**이 같은 계정으로
로그인할 수 있도록, 앱이 명시적으로 요청할 때만 HoYoLAB 인증 쿠키 이름/값을 로컬
Native Messaging으로 전달한다(로그/DB에는 남기지 않음).

## 구성

```text
HoYoLAB 지도 탭
  └─ MAIN world page_adapter.js (페이지 로그인 fetch)
       ↕ window.postMessage + bridge token
     content_bridge.js (ISOLATED world)
       ↕ chrome.runtime
     background.js (MV3 Service Worker, Native Messaging)
       ↕ app.genshinoverlay.overlay
     Native Host (host.mjs)
       ↕ 인증된 127.0.0.1 WebSocket
     Genshin Overlay
```

- `page_adapter.js`: HoYoLAB 지도 페이지 컨텍스트에서만 동작한다.
  - `/v1/map/label/tree`와 `/v3/map/point/list`로 공개 좌표를 읽고 메모리 캐시한다.
  - `/v1/map/point/mark_map_point_list`로 현재 계정의 marked 상태를 읽는다.
  - `hoyolab.detail` 요청은 사이트 마커 말풍선과 같은 공개 상세
    `/v1/map/point/info`를 페이지 세션으로 읽어 `content`(설명)와 `img`(팝업
    이미지 URL)를 돌려준다. 오버레이는 이 값으로 마커 호버 말풍선을 표시하며,
    상세 응답은 5분 동안 페이지 메모리에 캐시한다.
  - 계정은 `communityInit.getUserInfo`, `/v1/user/info`, Vuex 순서로 확인한다.
    확인하지 못하면 원격 쓰기를 거부한다.
  - 쓰기는 `add_mark_map_point` / `new_del_mark_map_point` 후 marked 목록을 다시 읽어
    요청한 상태와 일치할 때만 `verified: true`를 반환한다.
  - 같은 포인트의 mark/unmark가 한 요청에 섞여 있어도 마지막 의도 하나만 전송한다.
    서버 반영이 늦으면 짧게 재조회하고, 응답에는 포인트별 검증 결과(`results`)와
    페이지 아이콘 갱신 결과(`page_synced`, `page_sync_reason`)를 함께 담는다.
  - 검증이 끝나면 현재 지도 탭의 Vuex `markPointList`와 Leaflet 마커 불투명도를
    함께 갱신한다. 사이트를 새로고침하지 않아도 Pin/Unpin 아이콘이 즉시 바뀐다.
    사이트가 뒤늦게 서버 목록을 다시 읽어 덮어쓰는 경우에는 잠시 뒤 한 번 더 맞춘다.
    다른 지도를 보고 있는 탭이면 아이콘 상태는 건드리지 않는다.
- 마커 표시 선택 변경 훅: 필터 패널의 토글 메서드
  (`toggleLayer`/`toggleLayerById`/`toggleLayerWithoutChangingQuery`)를
  감싸고, 변경이 있을 때만 `hoyolab.labels_changed` 이벤트를 보낸다.
  `$watch` deep은 leaf 노드의 `group2`(Leaflet 마커 배열)까지 traverse해
  Vue 스케줄러를 멈추고 사이트 팝업 렌더링을 끊으므로 쓰지 않는다.
  훅 설치 직후에는 베이스라인 스냅샷(`baseline: true`)을 한 번 보낸다.
  앱은 이 이벤트를 받아 앱 지도 창의 같은 패널에 전달한다.
- `content_bridge.js`: origin·발신 window·bridge token·메시지 스키마를 검증한다.
  어댑터가 준비되기 전 요청은 잠시 보관한다.
- `background.js`: 서비스 워커 시작 시 Native Host에 연결한다. 지도 탭을 찾아
  요청을 전달하고, `query_id`/`request_id`별 응답을 한 번만 앱에 돌려준다.
  연결이 끊기면 지수 백오프와 1분 alarm으로 재연결한다. 지도 탭이 열리면
  앱에 `tab_ready`를 알려 현재 게임 위치를 한 번 반영할 수 있게 한다.
  표시 선택 변경 이벤트는 요청 상관이 없으므로 검증 후 그대로 앱에 전달한다.
- 연결 감시: 앱은 연결 직후부터 5초마다 `bridge.ping`을 보내고 확장은 즉시
  `bridge.pong`으로 답한다. 15초 넘게 핑이 없으면 Service Worker가 Native Host
  포트를 스스로 끊고 재연결한다. 앱 재시작·절전 복귀 후 지도 탭을 새로고침하지
  않아도 다시 연결된다.
- `hoyolab.focus`: 게임에서 인식한 지도 중심을 현재 HoYoLAB Leaflet 지도에
  `setView`로 이동한다. 지도 컴포넌트가 아직 준비되지 않았으면 잠시 기다리고,
  다른 지도 탭이면 Vue Router의 `#/map/<id>?...center=<y>,<x>` 경로로 전환한다.

## 설치

```sh
cd app
npm run ext:install   # Native Messaging Host 등록
npm run ext:pack      # dist-extension 생성
```

1. Chrome/Edge에서 `chrome://extensions` 또는 `edge://extensions`를 연다.
2. 개발자 모드를 켠다.
3. **압축해제된 확장 프로그램을 로드**에서 `app/dist-extension`을 선택한다.
4. `https://act.hoyolab.com/ys/app/interactive-map/`를 연다.
5. HoYoLAB에 로그인하고 페이지를 새로고침한다.
6. Genshin Overlay 앱을 실행하고 설정 창에서 **HoYoLAB 계정 연결**을 누른다.

`npm start`의 준비 단계에서는 확장 폴더만 패키징한다. Native Host 등록은 설정 창의
**브라우저 확장 (Chrome / Edge) — 선택 설치** 또는 트레이 메뉴의 **브라우저 확장 설치…**를
선택할 때만 실행된다. 개발 중 수동 등록은 `npm run ext:install`을 사용한다.

## Windows 포터블 (Chrome / Edge)

`npm run dist:win:zip`으로 만든 zip에는 `extension/` 폴더가 함께 들어간다. 앱은 Native Host를 자동 등록하지 않으며, 설정 창의 **브라우저 확장 (Chrome / Edge) — 선택 설치** 또는 트레이 메뉴의 **브라우저 확장 설치…**를 눌렀을 때만 `HKCU`에 Chrome·Edge·Chromium·Brave용으로 등록하고 확장 폴더를 연다.

1. zip 압축을 풀고 `Genshin Overlay.exe`를 실행한다.
2. 설정 창 또는 트레이 메뉴에서 **브라우저 확장 설치…**를 선택한다.
3. Chrome은 `chrome://extensions`, Edge는 `edge://extensions`를 연다.
4. 개발자 모드를 켜고 **압축해제된 확장 프로그램을 로드**에서 열린 `extension/` 폴더를 선택한다.
5. HoYoLAB 지도 페이지를 열고 새로고침한 뒤 앱의 **HoYoLAB 계정 연결**을 누른다.

Edge도 같은 MV3 확장과 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts` 경로를 사용한다. 브라우저를 완전히 종료했다가 다시 열어야 등록이 반영된다. 포터블 폴더를 옮긴 뒤에는 앱을 다시 실행하면 레지스트리 경로가 새 위치로 갱신된다.

## 고정 확장 ID

`manifest.json`의 `key`에서 계산되는 ID는
`fdgcidppnbibgobbkichjfhljilnpkpa`이다. Native Host allowlist와 앱 설정이 이 ID를
사용한다. `key`를 바꾸면 ID가 바뀌므로 `npm run ext:install`을 다시 실행해야 한다.

`GENSHIN_OVERLAY_EXT_IDS` 환경 변수로 다른 ID를 추가할 수 있다(쉼표 구분).

## 문제 확인

- **앱에 "브라우저 확장 응답이 없습니다"**: 앱을 먼저 실행한 뒤 지도 탭을 새로고침한다.
  `~/.genshin-overlay/native-host-config.json`과 `~/.genshin-overlay/nmh/app.genshinoverlay.overlay.json`이 있는지 확인한다.
- **`connectNative` 실패**: `npm run ext:install`(개발) 또는 앱 재실행(Windows 포터블)으로 다시 등록하고,
  브라우저를 완전히 종료했다가 다시 연다. macOS는 Chrome/Edge/Chromium/Brave의 `NativeMessagingHosts`에,
  Windows는 같은 브라우저들의 `HKCU\Software\...\NativeMessagingHosts`에 등록된다.
- **마커 말풍선이 "HoYoLAB 지도 응답 시간 초과"로 끝남**: 이 상세 조회를 지원하는
  확장으로 새로고침했는지 확인하고 HoYoLAB 지도 탭을 열어 둔다.
- **앱 재시작 후 자동 재연결이 안 됨**: unpacked 확장은 자동 업데이트되지 않는다. `chrome://extensions`
  또는 `edge://extensions`에서 확장 카드의 새로고침(↻)을 눌러 0.2.4 이상으로 올린다. 0.2.3부터는
  앱이 5초마다 보내는 `bridge.ping`을 감시해, 15초 넘게 오지 않으면 Native Host를 스스로 재연결한다.
- **지도 창이 확장 계정으로 로그인되지 않음**: 확장 0.2.4의 `cookies` 권한을 승인했는지 확인한다.
  HoYoLAB 지도 탭에 로그인한 상태에서 설정 창의 **확장 계정으로 지금 로그인**을 누른다.
  그래도 안 되면 지도 탭을 새로고침해 쿠키를 갱신한 뒤 다시 시도한다.
- **"계정을 확인하지 못했습니다"**: 지도 페이지에서 HoYoLAB 로그인 상태를 확인한다.
  게스트 상태에서는 공개 좌표 읽기만 되고 쓰기는 차단된다.
- **읽기만 되고 앱→HoYoLAB이 안 됨**: 설정 창에서 현재 프로필이 계정에 연결됐는지 확인한다.
- **앱에서 토글했는데 지도 아이콘이 안 바뀜**: 앱 로그에서
  `원격 쓰기 완료 ... page_synced=false reason=...`를 확인한다. `reason`이 다른 지도라면
  해당 지도를 연 탭에서 확인해야 한다. 같은 마커를 빠르게 여러 번 토글한 경우 앱이
  마지막 의도만 보내고, 3회 이상 실패한 항목은 설정의 **지금 동기화**로 다시 시도한다.
- **쓰기 후 검증 실패**: 사이트 API 응답이 바뀌었을 수 있다. 서버 목록을 다시 읽어
  요청 상태와 일치할 때만 성공으로 처리하므로 로컬 기록은 보존된다.

실제 HoYoLAB 계정으로의 쓰기·재조회는 자동 테스트에서 실행하지 않는다. 계정 상태를
바꾸는 검증은 사용자가 별도로 수행해야 한다.
