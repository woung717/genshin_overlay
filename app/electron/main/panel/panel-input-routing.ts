// 패널 press 라우팅과 pending 해석.
import { isRecord } from '../../data/number-guards';
import { sanitizePanelActionPayload } from '../../support/panel-schema';
import { PENDING_WINDOW_MS, type ResolvedClaim } from '../../input/gesture';
import { isOverlayWindowAlive } from '../overlay/overlay-input';
import { isMinimapInputMode } from '../minimap/minimap-runtime-state';
import { applyMarkerToggle, findDisplayedMarker, markerHitRegistered } from '../markers/marker-hit-registration';
import { consumeDirectPress, isFreshModifierHeartbeat, isOverlaySender, parsePressInput, pushInputRouteLog, type PressRef } from '../input/input-route-common';
import { S } from '../../main-state';

interface PanelInputRequest {
  action: string;
  domEvent: 'click' | 'contextmenu';
  press?: unknown;
  payload?: unknown;
}

interface PanelInputResult {
  ok: boolean;
  reason?: string;
  executed?: string;
}

/** pending 해석/폐기까지 짧게 기다리는 응답 상한(sweep 주기 여유 포함). */
const PENDING_RESPONSE_TIMEOUT_MS = PENDING_WINDOW_MS + 200;

function isPanelDomEvent(value: unknown): value is 'click' | 'contextmenu' {
  return value === 'click' || value === 'contextmenu';
}

function rejectPanelInput(p: { action?: unknown; domEvent?: unknown } | null, reason: string): { ok: false; reason: string } {
  pushInputRouteLog({
    ok: false,
    gestureId: null,
    kind: null,
    reason,
    at: Date.now(),
    markerKey: `panel:${String(p?.action ?? '?')}`,
    domEvent: String(p?.domEvent ?? '?'),
  });
  return { ok: false, reason };
}

function validatePanelRequest(p: PanelInputRequest): { payload: Record<string, unknown> } | { reason: string } {
  if (!S.panelActionMap[p.action]) return { reason: `알 수 없는 패널 액션(${p.action})` };
  // payload를 claim 이전에 검증해 잘못된 요청이 press를 소비하지 않게 한다.
  const sanitized = sanitizePanelActionPayload(p.action, p.payload ?? null);
  if (!sanitized.ok) return { reason: sanitized.reason };
  return { payload: sanitized.value };
}

function runDirectPanelClick(p: PanelInputRequest, press: PressRef | null, payload: Record<string, unknown>): { ok: boolean; reason?: string; executed?: string } {
  if (p.domEvent !== 'click') return rejectPanelInput(p, '물리 우 press — 패널 액션 없음');
  if (press === null) return rejectPanelInput(p, 'press 연결 없음(DOM straight IPC)');
  if (!consumeDirectPress(press.id)) return rejectPanelInput(p, '같은 press 중복(이미 처리됨)');
  const action = S.panelActionMap[p.action];
  if (!action) return rejectPanelInput(p, `알 수 없는 패널 액션(${p.action})`);
  action(payload);
  pushInputRouteLog({ ok: true, gestureId: 'DOM', kind: null, reason: `panel ${p.action} — 클릭 모드 DOM 직접 수용`, at: Date.now(), markerKey: `panel:${p.action}`, domEvent: p.domEvent });
  return { ok: true, executed: p.action };
}

function awaitPendingPanelDecision(pressId: number, action: string): Promise<PanelInputResult> {
  return S.gestureTracker.waitForDecision(pressId, PENDING_RESPONSE_TIMEOUT_MS).then((decision) => {
    if (decision.ok) return { ok: true, executed: action };
    return { ok: false, reason: decision.reason };
  });
}

function submitPanelGesture(p: PanelInputRequest, payload: Record<string, unknown>, press: PressRef | null): PanelInputResult | Promise<PanelInputResult> {
  const decision = S.gestureTracker.claimRequest({
    at: Date.now(),
    domEvent: p.domEvent,
    state: S.modifierState,
    markerKey: `panel:${p.action}`,
    healthy: isFreshModifierHeartbeat(),
    press,
    target: 'panel',
    action: p.action,
    payload,
  });
  if (!decision.ok) {
    pushInputRouteLog({ ...decision, at: Date.now(), markerKey: `panel:${p.action}`, domEvent: p.domEvent });
    // DOM-first pending은 최종 결정까지 기다려 중간 "대기 접수" 상태를 오류로 표시하지 않는다.
    if (decision.pending && press) return awaitPendingPanelDecision(press.id, p.action);
    return { ok: false, reason: decision.reason };
  }
  // resolver는 claim 시점에 실행되어 물리 좌(favorite이 아니라 collected 분류)일 때 액션을 적용하고
  // 실패하면 press를 차단한다. 여기서는 결정만 회신한다.
  return { ok: true, executed: p.action };
}

export function routePanelInput(
  body: unknown,
  sender: Electron.WebContents | null,
): PanelInputResult | Promise<PanelInputResult> {
  if (!isRecord(body)) return rejectPanelInput(null, 'panel payload 형식 오류');
  const action = body.action;
  const domEvent = body.domEvent;
  if (typeof action !== 'string' || !isPanelDomEvent(domEvent)) {
    return rejectPanelInput(body, 'panel payload 형식 오류');
  }
  const p: PanelInputRequest = { action, domEvent, press: body.press, payload: body.payload };
  const validation = validatePanelRequest(p);
  if ('reason' in validation) return rejectPanelInput(p, validation.reason);
  if (!isOverlaySender(sender)) return rejectPanelInput(p, 'IPC sender가 overlay 아님');
  if (!S.overlayVisible) return rejectPanelInput(p, '오버레이 비표시 중 이벤트');
  const monitorFresh = isFreshModifierHeartbeat();
  if (!S.clickMode && !monitorFresh) return rejectPanelInput(p, 'helper 만료(heartbeat stale)');
  const parsedPress = parsePressInput(p.press);
  if (!parsedPress.ok) return rejectPanelInput(p, parsedPress.reason);
  if (S.clickMode && !monitorFresh) return runDirectPanelClick(p, parsedPress.press, validation.payload);
  return submitPanelGesture(p, validation.payload, parsedPress.press);
}

function failResolvedClaim(rc: ResolvedClaim, reason: string): false {
  pushInputRouteLog({ ok: false, gestureId: rc.gestureId, kind: null, reason, at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
  return false;
}

function resolvePanelClaim(rc: ResolvedClaim): boolean {
  const action = rc.action ?? '';
  const actionFn = S.panelActionMap[action];
  if (!actionFn) return failResolvedClaim(rc, `알 수 없는 패널 액션(${action})`);
  if (rc.kind !== 'collected') {
    pushInputRouteLog({ ok: false, gestureId: rc.gestureId, kind: null, reason: '물리 우 press — 패널 액션 없음', at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
    return false;
  }
  actionFn(rc.payload ?? {});
  const reason = rc.origin === 'pending' ? `panel ${action} 실행 — pending 해석(물리 sample 도착)` : `panel ${action} 실행 (${rc.domEvent})`;
  pushInputRouteLog({ ok: true, gestureId: rc.gestureId, kind: null, reason, at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
  return true;
}

/**
 * pending 해석 resolver: 제스처 트래커가 후행 native sample로 press를 해석하면,
 * 해석 시점의 route 정책을 재검증한 뒤 mutation/액션을 적용한다(DOM-first 순서 역전 처리).
 * 실패 시 false → 트래커가 fail closed로 press를 차단한다(비슷한 mutation 재시도 없음).
 */
export function applyResolvedClaim(rc: ResolvedClaim): boolean {
  if (!isOverlayWindowAlive()) return failResolvedClaim(rc, '해석 시점 overlay 소실');
  if (!S.overlayVisible) return failResolvedClaim(rc, '해석 시점 오버레이 비표시');
  if (Date.now() - S.lastModifierAt >= 350) return failResolvedClaim(rc, '해석 시점 helper 심박 만료');
  // — 패널 target: 마커 route 재검증 대신 액션을 실행한다(지도 개방을 강제하지 않는다; 패널은 표시 중일 때만 들어온다).
  if (rc.target === 'panel') return resolvePanelClaim(rc);
  if (S.mapOpen !== true && !isMinimapInputMode()) return failResolvedClaim(rc, '해석 시점 지도/미니맵 유효하지 않음');
  const [mapIdRaw, pointIdRaw] = rc.markerKey.split(':');
  const mapId = Number(mapIdRaw), pointId = Number(pointIdRaw);
  if (!Number.isFinite(pointId) || pointId < 0) return failResolvedClaim(rc, 'synthetic marker · 수집 불가');
  const marker = findDisplayedMarker(mapId, pointId);
  if (!marker) return failResolvedClaim(rc, `해석 시점 표시 마커 없음(${rc.markerKey})`);
  if (!markerHitRegistered(rc.markerKey)) return failResolvedClaim(rc, '해석 시점 히트타깃 등록 없음(가림/스크롤/화면밖/언마운트)');
  applyMarkerToggle(mapId, pointId, marker, rc.kind === 'collected' ? 'collected' : 'favorite');
  const reason = rc.origin === 'pending' ? `${rc.reason} — pending 해석(물리 sample 도착)` : rc.reason;
  pushInputRouteLog({ ok: true, gestureId: rc.gestureId, kind: rc.kind, reason, at: Date.now(), markerKey: rc.markerKey, domEvent: rc.domEvent });
  return true;
}
