// 입력 셀프테스트 오버레이 숨김/등록 불변식/sender 검증 시나리오 (N~R).
import { hideOverlay, showOverlay } from '../overlay/overlay-visibility';
import { invokeMarkersIpc, invokeMarkersIpcFromControl, pressClick } from './input-selftest-dom';
import { onNativeNative } from '../input/input-native-state';
import { lastRouteOk, lastRouteReason } from '../hoyolab/window/hoyolab-map-flags';
import { pushInputCheck } from './input-selftest-support';
import { readProbe, sleep } from '../overlay/probe';
import { S } from '../../main-state';
import type { Probe } from '../../main-types';

async function runHiddenOverlayScenario(): Promise<void> {
  // N: 오버레이 숨김 후 지연 이벤트 거부 + 다시 표시 후 회복(review 2).
  hideOverlay();
  await sleep(120);
  await onNativeNative(3); await sleep(60); // chord arm 시도(비표시 — 실제 수신은 false)
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 1 });
  await sleep(150);
  const hiddenRejected = !lastRouteOk() && (lastRouteReason()?.includes('오버레이 비표시') ?? false);
  showOverlay();
  await sleep(200);
  await onNativeNative(3); await sleep(80); // 다시 표시: chord만으로 수신 재성립
  await onNativeNative(19); await sleep(30); // 새 물리 press → 정상 claim
  await pressClick('contextmenu', { ctrlKey: true, shiftKey: true, altKey: false, button: 2, buttons: 1 });
  await sleep(150);
  const recoveredFavorite = (await readProbe())?.markerAtFirstDom?.favorite === true;
  const nOk = hiddenRejected && Boolean(lastRouteOk()) && recoveredFavorite;
  pushInputCheck('overlayHiddenDelayEventRejected', nOk, `숨김 중 거부=${hiddenRejected} 재표시 후 정상=${Boolean(lastRouteOk())} favorite=${recoveredFavorite}`);
  await onNativeNative(0); await sleep(80);
}

interface MarkerIdentity { map_id: number; point_id: number }

async function rejectUnregisteredMarker(marker: MarkerIdentity): Promise<void> {
  const response = await invokeMarkersIpc({ kind: 'click', map_id: marker.map_id, point_id: marker.point_id });
  const rejected = response?.ok === false && (response?.reason?.includes('히트타깃 등록 없음') ?? false);
  pushInputCheck('unregisteredMarkerRouteRejected', rejected, `대상=${marker.map_id}:${marker.point_id}(store에 있으나 publish 미등록) → ${response?.reason}`);
}

async function rejectMissingMarker(): Promise<void> {
  // fixture bbox에는 화면밖/가림 마커가 없는 순간일 수 있으므로, 현재 표시에 없는 지도 정체로 검증한다.
  const marker = S.currentMarkers.some((m) => m.map_id === 999 && m.point_id === 0)
    ? { map_id: 999, point_id: 999999 }
    : { map_id: 999, point_id: 0 };
  const response = await invokeMarkersIpc({ kind: 'click', map_id: marker.map_id, point_id: marker.point_id });
  const rejected = response?.ok === false && (response?.reason?.includes('표시 중 마커 없음') ?? false);
  pushInputCheck('unregisteredMarkerRouteRejected', rejected, `대상=${marker.map_id}:${marker.point_id}(현재 표시 외 정체) → ${response?.reason}`);
}

async function verifyUnregisteredMarkerRoute(): Promise<void> {
  // O/P: 지도 모드 등록 검증은 현재 표시 목록(S.currentMarkers)과 공용 기하로 재검증한다.
  //    비정상 좌표로 기하 검증을 거부하는 마커가 있으면 '히트타깃 등록 없음' 경로를,
  //    정상 상태에서는 현재 표시 외 지도 정체로 미표시 거부 경로를 검증한다.
  const invalidGeometry = S.currentMarkers.find((m) => !Number.isFinite(m.x) || !Number.isFinite(m.y));
  if (invalidGeometry) {
    await rejectUnregisteredMarker(invalidGeometry);
    return;
  }
  await rejectMissingMarker();
}

async function verifyDirectIpcWithoutPress(): Promise<void> {
  const regKey = [...S.registeredMarkerKeys][0];
  const response = regKey
    ? await invokeMarkersIpc({ kind: 'click', map_id: Number(regKey.split(':')[0]), point_id: Number(regKey.split(':')[1]) })
    : null;
  const pRejected = regKey ? !response?.ok : false;
  pushInputCheck('directIpcWithoutPressRejected', pRejected, regKey ? `대상=${regKey}(등록됨) — press 없는 직접 IPC → 진짜 DOM 경로 아님 거부` : '등록 target 없음 — 건너뜀');
}

function publishedAgreementOk(p: Probe | null): boolean {
  const st = p?.publishedStats ?? null;
  if (st === null || st.markerKeys !== S.registeredMarkerKeys.size || st.ok !== true) return false;
  if (S.registeredMarkerKeys.size <= 0) return false;
  return [...S.registeredMarkerKeys].every((k) => S.currentMarkers.some((m) => `${m.map_id}:${m.point_id}` === k));
}

function publishedAgreementDetail(p: Probe | null): string {
  const st = p?.publishedStats;
  return `publish rect=${st?.rects} markerKeys=${st?.markerKeys} occluded=${st?.occludedMarkers} offscreen=${st?.offscreenMarkers} scrollClipped=${st?.scrollClippedTargets} main등록=${S.registeredMarkerKeys.size} invariants=${st?.ok}`;
}

async function verifyPublishAgreement(): Promise<void> {
  // Q: publish 클리핑 불변식 + renderer↔main 등록 일치(review 4).
  let qOk = false;
  let qDetail = '';
  for (let i = 0; i < 30; i++) {
    const p = await readProbe();
    if (publishedAgreementOk(p)) {
      qOk = true;
      qDetail = publishedAgreementDetail(p);
      break;
    }
    await sleep(250);
  }
  pushInputCheck('publishClipInvariantsAndAgreement', qOk, qDetail || '협상 실패(renderer publish ↔ main 등록 집합 불일치)');
}

async function verifyIpcSender(): Promise<void> {
  // R: IPC sender 검증(review 2): control 창(같은 preload)에서 같은 채널 호출 → overlay 외 sender 거부.
  const controlRejected = (await invokeMarkersIpcFromControl({ kind: 'click', map_id: 2, point_id: 0 }))?.ok === false;
  const hasControl = Boolean(S.mainWin && !S.mainWin.isDestroyed());
  pushInputCheck('ipcSenderMustBeOverlay', !hasControl || controlRejected, hasControl ? `control 창 sender 거부=${controlRejected}` : 'control 창 미생성 — 스킵');
}

export async function runOverlayTargetScenarios(): Promise<void> {
  await runHiddenOverlayScenario();
  await verifyUnregisteredMarkerRoute();
  await verifyDirectIpcWithoutPress();
  await verifyPublishAgreement();
  await verifyIpcSender();
}
