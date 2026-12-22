// main → renderer 이벤트 구독을 zustand store로 연결하는 순수 배선 모듈.
// OverlayApp 등 렌더러 진입점에서 한 번만 호출한다(초기화 중복 금지).
// 경쟁 방지: 채널별 revision gate — 이벤트 수신이 snapshot 응답 도착보다 늦었으면
// snapshot이 최신 이벤트를 덮지 않는다. snapshot에 없는 필드는 기존 store를 지우지 않는다.
// 테스트: tests/renderer/overlay/store-sync.test.ts — snapshot/이벤트/해제 경쟁 + deferred 응답.
import { bridge } from '../bridge';
import { projectMarkerDip, type Affine6, type Scale } from '../../electron/map/projection';
import { useApp, type AppState, type MarkerItem } from '../store';
import type { GenshinOverlayBridge, InputApi } from '../../electron/preload';
import { parseEngineState } from '../control/model/controlSnapshot';
import { parseInputStatus } from '../control/model/shortcutsInputParsing';
import { responseEnvelopeFailure } from '../control/model/controlActions';
import { sanitizeMinimap } from './sync/minimapSanitizer';
import { sanitizeHoyolabMap } from './sync/hoyolabMapSanitizer';
import { isFiniteNumberValue, numberOrNull } from './sync/sanitizeShared';
import {
  isRecordLike, parseCaptureDiagnostics, parseCollapsed, parseCounts, parseFilters,
  parseGameWindows, parseLabels, parseMapViewState, parsePanelState,
} from './sync/stateSanitizers';
import {
  PROFILE_FIELD_SPECS, PROFILE_SYNC_KEYS, applyProfileStandardFields, buildProfilePatch,
  isMarkerList,
} from './sync/storeSyncProfile';

/** preload가 노출하는 실제 브리지 타입에서 파생한 배선용 계약. */
export type WirableBridge = Pick<GenshinOverlayBridge, 'invoke'> & { input: Partial<InputApi> };

interface MarkerPose { affine: Affine6; scale: Scale; map_id: number | null }

interface WireContext {
  offs: Array<() => void>;
  disposed: boolean;
  latestPose: MarkerPose | null;
  rev: number;
  fieldRev: Map<string, number>;
}

function applyState(patch: Partial<AppState>): void {
  useApp.setState(patch);
}

function bumpField(ctx: WireContext, field: string): void {
  ctx.rev += 1;
  ctx.fieldRev.set(field, ctx.rev);
}

function subscribe<T>(
  ctx: WireContext,
  field: string,
  register: (cb: (v: T) => void) => () => void,
  handler: (ctx: WireContext, value: T) => void,
): void {
  ctx.fieldRev.set(field, ++ctx.rev);
  ctx.offs.push(register(createFieldListener(ctx, field, handler)));
}

function subscribeIf<T>(
  ctx: WireContext,
  field: string,
  register: ((cb: (v: T) => void) => () => void) | undefined,
  handler: (ctx: WireContext, value: T) => void,
): void {
  if (register) subscribe(ctx, field, register, handler);
}

function createFieldListener<T>(ctx: WireContext, field: string, handler: (ctx: WireContext, value: T) => void): (v: T) => void {
  return function onFieldValue(v: T): void {
    if (ctx.disposed) return;
    ctx.fieldRev.set(field, ++ctx.rev);
    handler(ctx, v);
  };
}

function handleProfile(ctx: WireContext, v: unknown): void {
  if (!isRecordLike(v)) return;
  // One authority snapshot for the newly selected profile. Fence every older async snapshot.
  for (const key of PROFILE_SYNC_KEYS) bumpField(ctx, key);
  applyState(buildProfilePatch(v));
}

function handleGameWindows(_ctx: WireContext, v: unknown): void {
  const windows = parseGameWindows(v);
  if (windows) applyState({ gameWindows: windows });
}

function handleCapture(_ctx: WireContext, v: unknown): void {
  const diagnostics = parseCaptureDiagnostics(v);
  if (!diagnostics) return;
  if ((diagnostics.revision ?? 0) >= (useApp.getState().capture.revision ?? 0)) {
    applyState({ capture: diagnostics });
  }
}

function handleCounts(_ctx: WireContext, v: unknown): void {
  const counts = parseCounts(v);
  if (counts !== undefined) applyState({ counts });
}

function handleState(_ctx: WireContext, v: unknown): void {
  const input = parseInputStatus(v);
  if (!input || typeof input.armed !== 'boolean' || typeof input.receiving !== 'boolean') return;
  const patch: Partial<AppState> = { armed: input.armed, receiving: input.receiving };
  if (input.clickChord !== undefined) patch.clickChord = input.clickChord;
  if (input.clickChordMask !== undefined) patch.chordMask = input.clickChordMask;
  if (input.clickMode !== undefined) patch.clickMode = input.clickMode;
  if (input.state !== undefined) patch.inputState = input.state;
  applyState(patch);
}

function handleCollapsed(_ctx: WireContext, v: unknown): void {
  const collapsed = parseCollapsed(v);
  if (collapsed !== null) applyState({ collapsed });
}

function handlePanel(_ctx: WireContext, v: unknown): void {
  const panel = parsePanelState(v);
  if (panel) applyState({ panel });
}

function handleMarkers(_ctx: WireContext, v: unknown): void {
  applyState({ markers: isMarkerList(v) ? v : [] });
}

function handleFilters(_ctx: WireContext, v: unknown): void {
  // 필터는 main이 권위값(부모-자식 전파 포함)으로 유지한다 — press route로 변경되면 즉시 반영.
  const filters = parseFilters(v);
  if (filters) applyState({ filters });
}

function handlePanelTab(_ctx: WireContext, v: unknown): void {
  // 활성 탭도 press-route의 권위값이다(색상 하이라이트는 store 기준).
  if (v === 'markers' || v === 'settings') applyState({ panelTab: v });
}

function reprojectMarkers(markers: MarkerItem[], pose: MarkerPose, onlyPoseMap: boolean): MarkerItem[] {
  return markers.map((marker) => {
    if (onlyPoseMap && marker.map_id !== pose.map_id) return marker;
    if (marker.atlas_x === undefined || marker.atlas_y === undefined) return marker;
    const p = projectMarkerDip({ x: marker.atlas_x, y: marker.atlas_y }, pose.affine, pose.scale);
    return p ? { ...marker, x: p.x, y: p.y } : marker;
  });
}

interface LocationEvent {
  located?: boolean;
  zoom?: number | null;
  floor?: number | null;
  map_id?: number | null;
  affine?: Affine6;
  scale?: Scale;
  captured_at?: number;
  marker_zoom_scale?: number;
  provisional?: boolean;
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumberValue(value);
}

function isAffine6(value: unknown): value is Affine6 {
  return Array.isArray(value) && value.length === 6 && value.every(isFiniteNumberValue);
}

function isScale(value: unknown): value is Scale {
  return isRecordLike(value) && isFiniteNumberValue(value.x) && isFiniteNumberValue(value.y);
}

function isBooleanValue(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function readOptionalLocationField<T>(
  event: LocationEvent,
  key: keyof LocationEvent,
  value: unknown,
  guard: (value: unknown) => value is T,
): boolean {
  if (value === undefined) return true;
  if (!guard(value)) return false;
  (event as Record<string, unknown>)[key] = value;
  return true;
}

function parseLocationEvent(v: unknown): LocationEvent | null {
  if (!isRecordLike(v)) return null;
  const event: LocationEvent = {};
  if (!readOptionalLocationField(event, 'located', v.located, isBooleanValue)) return null;
  if (!readOptionalLocationField(event, 'zoom', v.zoom, isNullableFiniteNumber)) return null;
  if (!readOptionalLocationField(event, 'floor', v.floor, isNullableFiniteNumber)) return null;
  if (!readOptionalLocationField(event, 'map_id', v.map_id, isNullableFiniteNumber)) return null;
  if (!readOptionalLocationField(event, 'affine', v.affine, isAffine6)) return null;
  if (!readOptionalLocationField(event, 'scale', v.scale, isScale)) return null;
  if (!readOptionalLocationField(event, 'captured_at', v.captured_at, isFiniteNumberValue)) return null;
  if (!readOptionalLocationField(event, 'marker_zoom_scale', v.marker_zoom_scale, isFiniteNumberValue)) return null;
  if (!readOptionalLocationField(event, 'provisional', v.provisional, isBooleanValue)) return null;
  return event;
}

function poseFromLocation(m: LocationEvent): MarkerPose | null {
  if (!m.located || !m.affine || !m.scale) return null;
  return { affine: m.affine, scale: m.scale, map_id: numberOrNull(m.map_id) };
}

function mapZoomFor(located: boolean, eventZoom: number | null | undefined, currentZoom: number | null): number | null {
  if (!located) return null;
  return eventZoom ?? currentZoom;
}

function applyLocatedMapFields(nextMap: AppState['map'], m: LocationEvent): void {
  nextMap.marker_zoom_scale = m.marker_zoom_scale ?? 1;
  if (m.floor !== undefined) nextMap.floor = m.floor ?? null;
  nextMap.map_id = m.map_id ?? null;
}

function buildNextLocationMap(curMap: AppState['map'], m: LocationEvent): AppState['map'] {
  const located = Boolean(m.located);
  // provisional 무효화는 마커 페이드를 위한 신호다. 확대/층/캡처 시각은
  // 그대로 보존해 새 위치가 확정될 때까지 화면 상태가 튀지 않게 한다.
  const fading = !located && Boolean(m.provisional);
  const nextMap: AppState['map'] = {
    ...curMap,
    located,
    zoom: fading ? curMap.zoom : mapZoomFor(located, m.zoom, curMap.zoom),
  };
  if (located) applyLocatedMapFields(nextMap, m);
  if (!fading) nextMap.captured_at = m.captured_at;
  return nextMap;
}

function handleLocation(ctx: WireContext, v: unknown): void {
  // revision 키 정책: 'map' 필드 하나가 map.open(개폐)+located/zoom/floor/map_id(위치)를 함께 커버한다.
  // engine:map 과 engine:location 이벤트 둘 다 'map' rev를 올려 snapshot이 어떤 최신 상태도 덮지 않게 한다.
  const m = parseLocationEvent(v);
  if (!m) return;
  const cur = useApp.getState();
  const pose = poseFromLocation(m);
  ctx.latestPose = pose;
  const nextMap = buildNextLocationMap(cur.map, m);
  const markers = pose ? reprojectMarkers(cur.markers, pose, false) : cur.markers;
  if (markers.length > 0 && pose) bumpField(ctx, 'markers');
  applyState({ map: nextMap, markers });
}

function handleEngine(_ctx: WireContext, v: unknown): void {
  const engine = parseEngineState(v);
  if (engine) applyState({ engine });
}

function handleMinimap(_ctx: WireContext, v: unknown): void {
  applyState({ minimap: sanitizeMinimap(v) });
}

function handleHoyolabMap(_ctx: WireContext, v: unknown): void {
  applyState({ hoyolabMap: sanitizeHoyolabMap(v) });
}

function handleMapState(_ctx: WireContext, v: unknown): void {
  if (!isRecordLike(v) || typeof v.open !== 'boolean') return;
  applyState({ map: { ...useApp.getState().map, open: v.open } });
}

function isFieldCurrent(ctx: WireContext, snapRev: number, field: string): boolean {
  const cur = ctx.fieldRev.get(field) ?? 0;
  return cur <= snapRev; // snapshot 도착 전에 더 최신 이벤트가 이미 적용됨 → 폐기
}

function applySnapshotProfileFields(ctx: WireContext, snapRev: number, state: Record<string, unknown>): void {
  const parsed: Partial<AppState> = {};
  applyProfileStandardFields(state, parsed);
  const current: Partial<AppState> = {};
  for (const spec of PROFILE_FIELD_SPECS) {
    if (state[spec.key] === undefined || !isFieldCurrent(ctx, snapRev, spec.key)) continue;
    const value = parsed[spec.key];
    if (value === undefined) continue;
    Object.assign(current, { [spec.key]: value });
  }
  if (Object.keys(current).length > 0) applyState(current);
}

function applySnapshotInput(ctx: WireContext, snapRev: number, input: unknown): void {
  if (!isFieldCurrent(ctx, snapRev, 'input')) return;
  const parsed = parseInputStatus(input);
  if (!parsed) return;
  const patch: Partial<AppState> = {};
  if (parsed.armed !== undefined) patch.armed = parsed.armed;
  if (parsed.receiving !== undefined) patch.receiving = parsed.receiving;
  if (parsed.clickChord !== undefined) patch.clickChord = parsed.clickChord;
  if (parsed.clickChordMask !== undefined) patch.chordMask = parsed.clickChordMask;
  if (parsed.clickMode !== undefined) patch.clickMode = parsed.clickMode;
  if (parsed.state !== undefined) patch.inputState = parsed.state;
  if (Object.keys(patch).length > 0) applyState(patch);
}

function applySnapshotStateFields(ctx: WireContext, snapRev: number, state: Record<string, unknown>): void {
  applySnapshotProfileFields(ctx, snapRev, state);
  if (state.gameWindows !== undefined && isFieldCurrent(ctx, snapRev, 'gameWindows')) {
    handleGameWindows(ctx, state.gameWindows);
  }
  if (state.minimap !== undefined && isFieldCurrent(ctx, snapRev, 'minimap')) handleMinimap(ctx, state.minimap);
  if (state.hoyolabMap !== undefined && isFieldCurrent(ctx, snapRev, 'hoyolabMap')) {
    handleHoyolabMap(ctx, state.hoyolabMap);
  }
  if (state.capture !== undefined && isFieldCurrent(ctx, snapRev, 'capture')) handleCapture(ctx, state.capture);
  if (state.engine !== undefined && isFieldCurrent(ctx, snapRev, 'engine')) handleEngine(ctx, state.engine);
  if (state.map !== undefined && isFieldCurrent(ctx, snapRev, 'map')) {
    const map = parseMapViewState(state.map);
    if (map) applyState({ map });
  }
  applySnapshotInput(ctx, snapRev, state.input);
}

function applySnapshot(
  ctx: WireContext,
  snapRev: number,
  state: unknown,
  markers: unknown,
  labels: unknown,
  onSnapshotApplied?: () => void,
): void {
  if (ctx.disposed) return; // 구독 해제 후 도착한 snapshot은 폐기
  if (isRecordLike(state)) applySnapshotStateFields(ctx, snapRev, state);
  if (isMarkerList(markers) && isFieldCurrent(ctx, snapRev, 'markers')) {
    // A pose can arrive while the initial marker snapshot is still in flight.
    // Reproject that snapshot using the newest pose instead of restoring old positions.
    const pose = ctx.latestPose;
    const rows = pose ? reprojectMarkers(markers, pose, true) : markers;
    applyState({ markers: rows });
  }
  if (isFieldCurrent(ctx, snapRev, 'labels')) {
    const parsedLabels = parseLabels(labels);
    if (parsedLabels) applyState({ labels: parsedLabels });
  }
  onSnapshotApplied?.();
}

export interface SnapshotLoadFailure {
  channel: 'state:get' | 'markers:current' | 'labels:list';
  error: unknown;
}

export function snapshotFailureMessage(failures: SnapshotLoadFailure[]): string {
  let channels = '';
  for (const failure of failures) channels += (channels ? ', ' : '') + failure.channel;
  return `초기 상태를 불러오지 못했습니다: ${channels}`;
}

const INITIAL_SNAPSHOT_CHANNELS = ['state:get', 'markers:current', 'labels:list'] as const;

async function loadInitialSnapshot(
  ctx: WireContext,
  b: WirableBridge,
  snapRev: number,
  onSnapshotApplied?: () => void,
  onSnapshotError?: (failures: SnapshotLoadFailure[]) => void,
): Promise<void> {
  const results = await Promise.allSettled([
    b.invoke<unknown>(INITIAL_SNAPSHOT_CHANNELS[0]),
    b.invoke<unknown>(INITIAL_SNAPSHOT_CHANNELS[1]),
    b.invoke<unknown>(INITIAL_SNAPSHOT_CHANNELS[2]),
  ]);
  const values: unknown[] = [null, null, null];
  const failures: SnapshotLoadFailure[] = [];
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result.status === 'fulfilled') {
      const failure = responseEnvelopeFailure(result.value, '요청 실패');
      if (failure) failures.push({ channel: INITIAL_SNAPSHOT_CHANNELS[index], error: new Error(failure) });
      else values[index] = result.value;
    } else {
      failures.push({ channel: INITIAL_SNAPSHOT_CHANNELS[index], error: result.reason });
    }
  }
  if (failures.length > 0 && onSnapshotError) onSnapshotError(failures);
  applySnapshot(ctx, snapRev, values[0], values[1], values[2], onSnapshotApplied);
}

function disposeContext(ctx: WireContext): void {
  ctx.disposed = true;
  for (const off of ctx.offs) {
    try { off(); } catch { /* noop */ }
  }
  ctx.offs.length = 0;
}

/** store 셋터를 이벤트에 연결. 해제 함수를 반환한다(React cleanup용). */
export function wireStore(
  b: WirableBridge,
  onSnapshotApplied?: () => void,
  onSnapshotError?: (failures: SnapshotLoadFailure[]) => void,
): () => void {
  const ctx: WireContext = { offs: [], disposed: false, latestPose: null, rev: 0, fieldRev: new Map() };

  const input = b.input;
  subscribeIf(ctx, 'profile', input.onProfile, handleProfile);
  subscribeIf(ctx, 'gameWindows', input.onGameWindows, handleGameWindows);
  subscribeIf(ctx, 'capture', input.onCapture, handleCapture);
  subscribeIf(ctx, 'counts', input.onCounts, handleCounts);
  subscribeIf(ctx, 'input', input.onState, handleState);
  subscribeIf(ctx, 'collapsed', input.onCollapse, handleCollapsed);
  subscribeIf(ctx, 'panel', input.onSettings, handlePanel);
  subscribeIf(ctx, 'markers', input.onMarkers, handleMarkers);
  subscribeIf(ctx, 'filters', input.onFilters, handleFilters);
  subscribeIf(ctx, 'panelTab', input.onPanelTab, handlePanelTab);
  subscribeIf(ctx, 'map', input.onLocation, handleLocation);
  subscribeIf(ctx, 'engine', input.onEngineStatus, handleEngine);
  subscribeIf(ctx, 'minimap', input.onMinimap, handleMinimap);
  subscribeIf(ctx, 'hoyolabMap', input.onHoyolabMap, handleHoyolabMap);
  subscribeIf(ctx, 'map', input.onMapState, handleMapState);

  // 초기 snapshot: state:get(엔진/지도/패널/필터) + markers:current + labels:list.
  // 필드별로 snapshot이 "요청 이후 증가한 이벤트"를 덮는 것을 막기 위해 각 필드에 gate를 거친다.
  const snapRev = ctx.rev;
  void loadInitialSnapshot(ctx, b, snapRev, onSnapshotApplied, onSnapshotError);

  return () => disposeContext(ctx);
}

/** 실제 Electron bridge로 배선(오버레이·컨트롤 창 모두). */
export function wireStoreElectron(
  onSnapshotApplied?: () => void,
  onSnapshotError?: (failures: SnapshotLoadFailure[]) => void,
): () => void {
  return wireStore(bridge, onSnapshotApplied, onSnapshotError);
}
