// main → renderer 이벤트 구독을 zustand store로 연결하는 순수 배선 모듈.
// OverlayApp 등 렌더러 진입점에서 한 번만 호출한다(초기화 중복 금지).
// 경쟁 방지: 채널별 revision gate — 이벤트 수신이 snapshot 응답 도착보다 늦었으면
// snapshot이 최신 이벤트를 덮지 않는다. snapshot에 없는 필드는 기존 store를 지우지 않는다.
// 테스트: tests/renderer/overlay/store-sync.test.ts — snapshot/이벤트/해제 경쟁 + deferred 응답.
import { bridge } from '../bridge';
import { projectMarkerDip, type Affine6, type Scale } from '../../electron/map/projection';
import { useApp, type AppState, type MarkerItem } from '../store';
import type { GenshinOverlayBridge, InputApi } from '../../electron/preload';
import { parseEngineState, parseSyncState } from '../control/model/controlSnapshot';
import { sanitizeMinimap } from './sync/minimapSanitizer';
import { sanitizeHoyolabMap } from './sync/hoyolabMapSanitizer';
import { isFiniteNumberValue, numberOrNull } from './sync/sanitizeShared';
import {
  isRecordLike, parseCaptureDiagnostics, parseCollapsed, parseCounts, parseFilters,
  parseGameWindows, parseLabels, parseMapViewState, parsePanelState, parseProfileEpoch,
  parseProfileInfo, parseProfiles,
} from './sync/stateSanitizers';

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

function isOptionalFiniteNumber(v: unknown): boolean {
  return v === undefined || isFiniteNumberValue(v);
}

function isMarkerItem(v: unknown): v is MarkerItem {
  if (!isRecordLike(v)) return false;
  return (
    isFiniteNumberValue(v.map_id) &&
    isFiniteNumberValue(v.point_id) &&
    isFiniteNumberValue(v.label_id) &&
    isFiniteNumberValue(v.x) &&
    isFiniteNumberValue(v.y) &&
    typeof v.collected === 'boolean' &&
    typeof v.favorite === 'boolean' &&
    isOptionalFiniteNumber(v.atlas_x) &&
    isOptionalFiniteNumber(v.atlas_y)
  );
}

const isMarkerList = (v: unknown): v is MarkerItem[] => Array.isArray(v) && v.every(isMarkerItem);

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

const PROFILE_SYNC_KEYS = ['profile', 'profiles', 'profileEpoch', 'filters', 'panel', 'collapsed', 'markers', 'counts', 'sync'];

function applyProfileIdentityFields(v: Record<string, unknown>, patch: Partial<AppState>): void {
  if (v.profile === null) patch.profile = null;
  else if (v.profile !== undefined) {
    const profile = parseProfileInfo(v.profile);
    if (profile) patch.profile = profile;
  }
  if (v.profiles !== undefined) {
    const profiles = parseProfiles(v.profiles);
    if (profiles) patch.profiles = profiles;
  }
  if (v.profileEpoch !== undefined) {
    const profileEpoch = parseProfileEpoch(v.profileEpoch);
    if (profileEpoch !== null) patch.profileEpoch = profileEpoch;
  }
}

function applyProfileDisplayFields(v: Record<string, unknown>, patch: Partial<AppState>): void {
  if (v.filters !== undefined) {
    const filters = parseFilters(v.filters);
    if (filters) patch.filters = filters;
  }
  if (v.panel !== undefined) {
    const panel = parsePanelState(v.panel);
    if (panel) patch.panel = panel;
  }
  if (v.collapsed !== undefined) {
    const collapsed = parseCollapsed(v.collapsed);
    if (collapsed !== null) patch.collapsed = collapsed;
  }
  if (v.counts !== undefined) {
    const counts = parseCounts(v.counts);
    if (counts !== undefined) patch.counts = counts;
  }
  if (v.sync !== undefined) {
    const sync = parseSyncState(v.sync);
    if (sync) patch.sync = sync;
  }
}

function buildProfilePatch(v: Record<string, unknown>): Partial<AppState> {
  const patch: Partial<AppState> = { markers: isMarkerList(v.markers) ? v.markers : [] };
  applyProfileIdentityFields(v, patch);
  applyProfileDisplayFields(v, patch);
  return patch;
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

function handleState(ctx: WireContext, v: unknown): void {
  if (!isRecordLike(v)) return;
  if (typeof v.armed !== 'boolean' || typeof v.receiving !== 'boolean') return;
  const patch: Partial<AppState> = { armed: v.armed, receiving: v.receiving };
  if (typeof v.chord === 'string' && v.chord) {
    patch.clickChord = v.chord;
    bumpField(ctx, 'input');
  }
  if (typeof v.chordMask === 'number' && Number.isInteger(v.chordMask)) patch.chordMask = v.chordMask;
  if (v.clickMode !== undefined) patch.clickMode = Boolean(v.clickMode);
  if (typeof v.state === 'number' && Number.isInteger(v.state)) patch.inputState = v.state;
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
  const nextMap: AppState['map'] = {
    ...curMap,
    located,
    zoom: mapZoomFor(located, m.zoom, curMap.zoom),
  };
  if (located) applyLocatedMapFields(nextMap, m);
  nextMap.captured_at = m.captured_at;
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

function applySnapshot(
  ctx: WireContext,
  snapRev: number,
  state: unknown,
  markers: unknown,
  labels: unknown,
  onSnapshotApplied?: () => void,
): void {
  if (ctx.disposed) return; // 구독 해제 후 도착한 snapshot은 폐기
  if (isRecordLike(state)) {
    if (state.profile === null && isFieldCurrent(ctx, snapRev, 'profile')) applyState({ profile: null });
    else if (state.profile !== undefined && isFieldCurrent(ctx, snapRev, 'profile')) {
      const profile = parseProfileInfo(state.profile);
      if (profile) applyState({ profile });
    }
    if (state.profiles !== undefined && isFieldCurrent(ctx, snapRev, 'profiles')) {
      const profiles = parseProfiles(state.profiles);
      if (profiles) applyState({ profiles });
    }
    if (state.profileEpoch !== undefined && isFieldCurrent(ctx, snapRev, 'profileEpoch')) {
      const profileEpoch = parseProfileEpoch(state.profileEpoch);
      if (profileEpoch !== null) applyState({ profileEpoch });
    }
    if (state.gameWindows !== undefined && isFieldCurrent(ctx, snapRev, 'gameWindows')) {
      const gameWindows = parseGameWindows(state.gameWindows);
      if (gameWindows) applyState({ gameWindows });
    }
    if (state.minimap !== undefined && isFieldCurrent(ctx, snapRev, 'minimap')) applyState({ minimap: sanitizeMinimap(state.minimap) });
    if (state.hoyolabMap !== undefined && isFieldCurrent(ctx, snapRev, 'hoyolabMap')) applyState({ hoyolabMap: sanitizeHoyolabMap(state.hoyolabMap) });
    if (state.capture !== undefined && isFieldCurrent(ctx, snapRev, 'capture')) {
      const capture = parseCaptureDiagnostics(state.capture);
      if (capture) applyState({ capture });
    }
    if (state.engine !== undefined && isFieldCurrent(ctx, snapRev, 'engine')) {
      const engine = parseEngineState(state.engine);
      if (engine) applyState({ engine });
    }
    if (state.map !== undefined && isFieldCurrent(ctx, snapRev, 'map')) {
      const map = parseMapViewState(state.map);
      if (map) applyState({ map });
    }
    if (state.sync !== undefined && isFieldCurrent(ctx, snapRev, 'sync')) {
      const sync = parseSyncState(state.sync);
      if (sync) applyState({ sync });
    }
    if (state.filters !== undefined && isFieldCurrent(ctx, snapRev, 'filters')) {
      const filters = parseFilters(state.filters);
      if (filters) applyState({ filters });
    }
    if (state.collapsed !== undefined && isFieldCurrent(ctx, snapRev, 'collapsed')) {
      const collapsed = parseCollapsed(state.collapsed);
      if (collapsed !== null) applyState({ collapsed });
    }
    if (state.panel !== undefined && isFieldCurrent(ctx, snapRev, 'panel')) {
      const panel = parsePanelState(state.panel);
      if (panel) applyState({ panel });
    }
    if (isRecordLike(state.input) && isFieldCurrent(ctx, snapRev, 'input')) {
      const input = state.input;
      if (typeof input.clickChord === 'string' && input.clickChord) {
        const mask = typeof input.clickChordMask === 'number' && Number.isInteger(input.clickChordMask)
          ? input.clickChordMask
          : useApp.getState().chordMask;
        applyState({ clickChord: input.clickChord, chordMask: mask, clickMode: input.clickMode === true });
      }
    }
    if (state.counts !== undefined && isFieldCurrent(ctx, snapRev, 'counts')) {
      const counts = parseCounts(state.counts);
      if (counts !== undefined) applyState({ counts });
    }
  }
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

async function loadInitialSnapshot(
  ctx: WireContext,
  b: WirableBridge,
  snapRev: number,
  onSnapshotApplied?: () => void,
): Promise<void> {
  const [state, markers, labels] = await Promise.all([
    b.invoke<unknown>('state:get').catch(() => null),
    b.invoke<unknown>('markers:current').catch(() => null),
    b.invoke<unknown>('labels:list').catch(() => null),
  ]);
  applySnapshot(ctx, snapRev, state, markers, labels, onSnapshotApplied);
}

function disposeContext(ctx: WireContext): void {
  ctx.disposed = true;
  for (const off of ctx.offs) {
    try { off(); } catch { /* noop */ }
  }
  ctx.offs.length = 0;
}

/** store 셋터를 이벤트에 연결. 해제 함수를 반환한다(React cleanup용). */
export function wireStore(b: WirableBridge, onSnapshotApplied?: () => void): () => void {
  const ctx: WireContext = { offs: [], disposed: false, latestPose: null, rev: 0, fieldRev: new Map() };

  const input = b.input;
  subscribeIf(ctx, 'profile', input.onProfile, handleProfile);
  subscribeIf(ctx, 'gameWindows', input.onGameWindows, handleGameWindows);
  subscribeIf(ctx, 'capture', input.onCapture, handleCapture);
  subscribeIf(ctx, 'counts', input.onCounts, handleCounts);
  subscribeIf(ctx, 'state', input.onState, handleState);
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
  void loadInitialSnapshot(ctx, b, snapRev, onSnapshotApplied);

  return () => disposeContext(ctx);
}

/** 실제 Electron bridge로 배선(오버레이·컨트롤 창 모두). */
export function wireStoreElectron(onSnapshotApplied?: () => void): () => void {
  return wireStore(bridge, onSnapshotApplied);
}
