# GenshinMapOverlay에서 참고할 구현 방향

조사 기준: FlavioForci/GenshinMapOverlay, commit `cb3de0e16f9e9b087a073a1e8707de016cdbc967` (2026-11-06 조회).
상세 소스 근거: `GENSHINMAPOVERLAY_REFERENCE.md`. 이 문서는 우리 프로젝트에 대한 설계 판단이며 아직 구현·성능 검증 결과가 아니다.

## 유지할 것

- 현재 Electron/TS + Python OpenCV 구조, atlas/SIFT 인덱스, HoYoLAB 공식 point_id와 map_id별 좌표 어댑터를 유지한다.
- 참고 저장소는 AppSample 데이터의 lng/lat를 z13 Web Mercator 지도 픽셀로 바꾼다. 우리 atlas 좌표 및 HoYoLAB ID와 직접 호환되지 않는다. 숫자 ID가 같다고 같은 지점으로 취급하지 말 것.
- 큰 지도 열림과 위치 인식을 별도 상태로 유지한다. 참고 저장소의 위치 lock만으로 패널을 여닫는 방식으로 교체하지 않는다.
- 사용자 입력 요구(일반/Alt 통과, CtrlShift 조작)는 우리가 정한 정책을 유지한다. 참고 저장소의 일반 클릭/Alt 사용 규칙을 가져오지 않는다.

## 나중 단계에서 우선 검토할 것

1. **지역 제한 재탐색 + coarse-to-fine**: 최초/복구 때 저해상도 전체 탐색, 이후 이전 affine의 가시 범위·확대 수준에 해당하는 특징점만 탐색. 현 SIFT npz로 먼저 구현/측정하고 ORB 교체는 별도 벤치마크가 이점을 보일 때만 결정. ORB binary descriptors와 SIFT float32 descriptors를 혼합하지 않는다.
2. **광학 흐름 추적**: 대지도 lock 후 LK optical flow, 순/역 추적 오차 필터, 공간적으로 분산된 점 선택, UI/패널/고정 아이콘 마스크. 프레임간 transform 누적만 하지 말고 anchor의 atlas 좌표와 대응을 유지해 drift를 줄인다. 주기적 SIFT 재검증을 별도 작업으로 실행하고, 결과 frame_id/generation 및 transform을 보관해 지연 결과를 현재 frame에 올바르게 합성. 지도·층·캡처 변경 시 이전 결과 폐기.
3. **분포 기반 품질 판정**: inlier 개수/비율뿐 아니라 화면 가로·세로 coverage, 재투영 오차, scale 범위와 점프 제한으로 품질 평가. 지도 코너의 미니맵만 매칭돼 큰 지도로 오인하는 경우를 fixture로 검증. 참고 저장소의 수치를 우리 해상도에 그대로 확정하지 않는다.
4. **마스크를 실제 알고리즘에 적용**: 게임 UI와 우리 opaque panel의 현재 rect를 capture px로 변환해 feature extraction과 flow에서 제외. 패널 접힘/스크롤/Retina/다중모니터를 반영. setContentProtection은 OS 캡처 경로별 제외 동작을 확인해야 하며 유일한 수단으로 간주하지 않는다.
5. **상태별 부하 제어**: 지도 닫힘은 느리게 탐색, lock 중 flow는 빠르게, 실패 시 즉시 stale marker 숨기고 제한된 재탐색. 색 히스토그램 scene cut은 빠른 무효화의 보조 신호로만 사용하고 단독 지도로 판정하지 않는다. 참고 구현의 몇 프레임 old pose 유지 정책은 우리 '실패시 이전 마커 제거' 요구와 구분한다.
6. **버전 있는 데이터 패키지**: atlas 버전·좌표계·변환표·feature descriptor 종류·전처리 설정·층 schema를 manifest와 hash로 묶어 불일치 cache를 거부. 전체 대형 atlas 로딩 대신 tile/region cache는 메모리 측정 후 도입. 참고 프로젝트의 데이터 서버에 의존하지 않는다.
7. **재현 가능한 오프라인 벤치마크**: atlas crop의 zoom/drag/색상/노이즈/UI occlusion/해상도를 조합한 seeded fixtures. center 오차·투영 픽셀 오차·false positive·재획득 시간·p50/p95 latency를 기록. 저장소의 source test 성공을 우리 앱 성능 증거로 주장하지 않는다.

## 그대로 채택하지 않을 것

- 참고 저장소는 `mid=2`만 선택하고 level을 렌더링 층 필터로 활용하지 않는다. 우리 다중 지도/지하층 문제의 해결책으로 취급하지 않는다.
- 미니맵 중앙 앵커는 사용자 지도 이동/teleport/자동 centering에 따라 틀릴 수 있다. 신뢰할 수 있는 플레이어 위치 앵커 확인·북쪽 고정 여부·별도 배율 보정 없이는 표시하지 않는다. 1080p 고정 좌표나 `[1.2,3.6]` 값을 그대로 쓰지 않는다.
- 우리 HoYoLAB 브라우저 상태 동기화는 이 저장소에 대응 구현이 없다. AppSample 로컬 found/profiles를 원격 계정 수집 상태와 혼동하지 않는다.
- 조사한 commit의 파일 트리/package.json에서 명시적인 LICENSE/license를 찾지 못했다. 코드·자산을 복사하지 않고 알고리즘 아이디어를 우리 코드로 구현한다. 제3자 마커/타일/사진의 재배포 조건은 별도로 확인하기 전 번들에 추가하지 않는다.

## 작업 순서

현재 **STEP02A 입력 구현은 계속 유지**한다. 위 내용 때문에 범위를 넓히거나 지금 엔진을 교체하지 않는다.
STEP02B 패널, STEP03 저장 이후 OS 캡처 단계에서 캡처 대안(Electron getDisplayMedia vs Python mss)을 비교한다.
인식/추적 단계에서는 먼저 품질 판정·실제 마스크·오프라인 벤치마크를 작은 단위로 구현/보고하고, 그다음 local search와 flow를 차례로 검토한다.
