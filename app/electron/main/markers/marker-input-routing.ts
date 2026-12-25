// 렌더러 마커 클릭/우클릭 라우팅과 DOM 직접 수용 경로.
import { isMinimapInputMode } from '../minimap/minimap-runtime-state';
import { applyMarkerToggle, findDisplayedMarker, markerHitRegistered } from './marker-hit-registration';
import { consumeDirectPress, isFreshModifierHeartbeat, isOverlaySender, parsePressInput, pushInputRouteLog, type PressRef } from '../input/input-route-common';
import { PENDING_WINDOW_MS } from '../../input/gesture';
import { S } from '../../main-state';

interface MarkerInputRequest {
  kind: 'click' | 'contextmenu';
  map_id: number;
  point_id: number;
  press?: unknown;
}

interface MarkerInputResult {
  ok: boolean;
  mutated?: 'collected' | 'favorite';
  reason?: string;
}

/** pending 해석/폐기까지 짧게 기다리는 응답 상한(sweep 주기 여유 포함). */
const PENDING_RESPONSE_TIMEOUT_MS = PENDING_WINDOW_MS + 200;

function markerKeyOf(q: unknown): string {
  const query = q as { map_id?: unknown; point_id?: unknown };
  return `${query?.map_id}:${query?.point_id}`;
}

function rejectMarkerInput(p: unknown, reason: string, kind: string | null): { ok: false; reason: string } {
  pushInputRouteLog({
    ok: false,
    gestureId: null,
    kind: null,
    reason,
    at: Date.now(),
    markerKey: markerKeyOf(p),
    domEvent: kind ?? String((p as { kind?: string } | null)?.kind ?? '?'),
  });
  return { ok: false, reason };
}

function parseMarkerRequest(p: unknown): { ok: true; req: MarkerInputRequest; markerKey: string; domEvent: string; press: PressRef | null } | { ok: false; reason: string; kind: string | null } {
  // 1) payload 형식
  if (!p || typeof p !== 'object') return { ok: false, reason: 'payload 형식 오류(객체 아님)', kind: null };
  const q = p as { kind?: unknown; map_id?: unknown; point_id?: unknown; press?: unknown };
  const kind = q.kind === 'click' || q.kind === 'contextmenu' ? q.kind : null;
  if (!kind || typeof q.map_id !== 'number' || !Number.isFinite(q.map_id) || typeof q.point_id !== 'number' || !Number.isFinite(q.point_id)) {
    return { ok: false, reason: `payload 형식 오류(kind=${String(q.kind)})`, kind: null };
  }
  const mapId = q.map_id;
  const pointId = q.point_id;
  // 게임 아이콘에서 만든 synthetic 구조물 마커(point_id < 0)는 수집/즐겨찾기 대상이 아니다.
  if (pointId < 0) return { ok: false, reason: 'synthetic marker · 수집 불가', kind };
  const press = parsePressInput(q.press);
  if (!press.ok) return { ok: false, reason: press.reason, kind };
  return {
    ok: true,
    req: { kind, map_id: mapId, point_id: pointId, press: q.press },
    markerKey: markerKeyOf(p),
    domEvent: kind,
    press: press.press,
  };
}

function awaitPendingMarkerDecision(pressId: number): Promise<MarkerInputResult> {
  return S.gestureTracker.waitForDecision(pressId, PENDING_RESPONSE_TIMEOUT_MS).then((decision) => {
    if (decision.ok) return { ok: true, mutated: decision.kind ?? undefined };
    return { ok: false, reason: decision.reason };
  });
}

function submitMarkerClaim(markerKey: string, domEvent: string, press: PressRef | null): MarkerInputResult | Promise<MarkerInputResult> {
  // 6b) gesture 트래커: press 상관·시작 소유권·claim 시점 chord·무효화·claim-once.
  //    mutation 적용과 ok 기록은 resolver(applyResolvedClaim) 단일 경로에서:
  //    direct 결합/pending 해석 모두 이 재검증을 거친다(이중 적용 방지).
  const decision = S.gestureTracker.claimRequest({
    at: Date.now(),
    domEvent: domEvent as 'click' | 'contextmenu',
    state: S.modifierState,
    markerKey,
    healthy: isFreshModifierHeartbeat(),
    press,
  });
  if (!decision.ok) {
    pushInputRouteLog({ ...decision, at: Date.now(), markerKey, domEvent });
    // DOM-first(macOS 우클릭 contextmenu 등)로 접수된 pending은 최종 결정까지 기다려
    // "물리 down sample 대기 접수" 같은 중간 상태를 오류로 표시하지 않는다.
    if (decision.pending && press) return awaitPendingMarkerDecision(press.id);
    return { ok: false, reason: decision.reason };
  }
  return { ok: true, mutated: decision.kind ?? undefined };
}

/**
 * 렌더러 DOM 이벤트(click/contextmenu) → 물리 제스처 라우팅.
 * - 분류는 native 물리 비트 기반(gesture.ts): mac ctrl+좌클릭 contextmenu도 좌클릭으로 처리한다.
 * - [검증 순서] (1) payload 형식 (2) IPC sender (3) overlay/map 표시·도우미 심박 (4) 표시 마커 정체
 *   (5) 현재 등록된 히트타깃(클리핑 통과분) (6) press 상관 + 시작 소유권 + chord(제스처 트래커).
 *     표시 배열에 남은 마커만 확인해서는 안 된다: 숨김·helper 만료·unmount 후 지연 이벤트를 거부한다.
 * - 한 press 한 mutation; 서로 다른 빠른 클릭은 각각 처리. chord가 아니면 게임으로 통과(변형 없음).
 */
export function routeMarkerInput(
  p: unknown,
  sender: Electron.WebContents | null,
): MarkerInputResult | Promise<MarkerInputResult> {
  const parsed = parseMarkerRequest(p);
  if (!parsed.ok) return rejectMarkerInput(p, parsed.reason, parsed.kind);
  const { req, markerKey, domEvent, press } = parsed;
  // 2) sender: 오버레이 창의 IPC만 수용(control/기타 창 거부)
  if (!isOverlaySender(sender)) return rejectMarkerInput(p, 'IPC sender가 overlay 아님', domEvent);
  // 3) 표시/심박: 숨김·지도 종료·helper 만료 후 지연 이벤트 거부
  //    클릭 모드에서는 수식 키 모니터가 필요 없다(아래 직접 수용 경로 참조).
  if (!S.overlayVisible) return rejectMarkerInput(p, '오버레이 비표시 중 이벤트', domEvent);
  const monitorFresh = isFreshModifierHeartbeat();
  if (!S.clickMode && !monitorFresh) return rejectMarkerInput(p, 'helper 만료(heartbeat stale)', domEvent);
  if (!S.mapOpen && !isMinimapInputMode()) return rejectMarkerInput(p, '지도/미니맵 미표시 이벤트', domEvent);
  // 4) 표시 마커 정체(현재 map 표시 배열에 존재 + 지도 일치)
  const marker = findDisplayedMarker(req.map_id, req.point_id);
  if (!marker) return rejectMarkerInput(p, `표시 중 마커 없음(${markerKey})`, domEvent);
  // 5) 현재 등록된 히트타깃(화면밖· 패널 가림·스크롤 절단·unmount 요소 제외)
  //    미니맵은 로스터+shift로 클릭 시점의 표시 여부를 직접 재검증한다.
  if (!markerHitRegistered(markerKey)) return rejectMarkerInput(p, '히트타깃 등록 없음(가림/스크롤/화면밖/언마운트)', domEvent);
  // 6a) 클릭 모드 + 수식 키 모니터 부재: OS가 이 클릭을 오버레이 창에 전달했으므로
  //     Chromium DOM 이벤트를 그대로 수용한다. press 식별자로 중복 적용을 막는다.
  //     (원신 관리자 권한 포커스 중 GetAsyncKeyState가 0을 반환하는 환경의 폴백)
  if (S.clickMode && !monitorFresh) return applyDirectMarkerClaim(markerKey, domEvent as 'click' | 'contextmenu', press, domEvent);
  return submitMarkerClaim(markerKey, domEvent, press);
}

function failDirectMarkerClaim(markerKey: string, domEventLabel: string, reason: string): { ok: false; reason: string } {
  pushInputRouteLog({ ok: false, gestureId: 'DOM', kind: null, reason, at: Date.now(), markerKey, domEvent: domEventLabel });
  return { ok: false, reason };
}

/**
 * 클릭 모드에서 수식 키 모니터가 없을 때의 DOM 직접 수용 경로.
 * - OS 히트테스트가 이 클릭을 오버레이에 전달했으므로 DOM 이벤트를 신뢰한다.
 * - press.id로 한 press 한 mutation만 적용한다(트래커와 동일한 claim-once 규칙).
 * - 좌클릭=수집, contextmenu=즐겨찾기(Windows 우클릭과 동일한 분류).
 */
export function applyDirectMarkerClaim(
  markerKey: string,
  domEvent: 'click' | 'contextmenu',
  press: PressRef | null,
  domEventLabel: string,
): { ok: boolean; mutated?: 'collected' | 'favorite'; reason?: string } {
  if (press === null) return failDirectMarkerClaim(markerKey, domEventLabel, 'press 연결 없음(DOM straight IPC)');
  if (S.directPressConsumed.has(press.id)) return failDirectMarkerClaim(markerKey, domEventLabel, '같은 press 중복(이미 처리됨)');
  if (press.downAt <= S.profileSwitchedAt) return failDirectMarkerClaim(markerKey, domEventLabel, '이전 프로필의 press');
  const [mapIdRaw, pointIdRaw] = markerKey.split(':');
  const mapId = Number(mapIdRaw), pointId = Number(pointIdRaw);
  if (!Number.isFinite(pointId) || pointId < 0) return failDirectMarkerClaim(markerKey, domEventLabel, 'synthetic marker · 수집 불가');
  const marker = findDisplayedMarker(mapId, pointId);
  if (!marker) return failDirectMarkerClaim(markerKey, domEventLabel, `표시 중 마커 없음(${markerKey})`);
  if (!markerHitRegistered(markerKey)) return failDirectMarkerClaim(markerKey, domEventLabel, '히트타깃 등록 없음(가림/스크롤/화면밖/언마운트)');
  consumeDirectPress(press.id);
  const kind: 'collected' | 'favorite' = domEvent === 'contextmenu' ? 'favorite' : 'collected';
  applyMarkerToggle(mapId, pointId, marker, kind);
  pushInputRouteLog({ ok: true, gestureId: 'DOM', kind, reason: `클릭 모드 DOM 직접 수용 (${domEvent})`, at: Date.now(), markerKey, domEvent: domEventLabel });
  return { ok: true, mutated: kind };
}
