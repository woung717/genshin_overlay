// 미니맵 상태 페이로드/브로드캐스트/진단 로그.
import { log } from '../../data/db';
import { broadcast } from '../overlay/broadcast';
import { minimapCalibrationHold, minimapDataActive, minimapRosterMarkerVisible, minimapSettings } from './minimap-runtime-state';
import { minimapCaptureWidth, minimapScaleFor } from './minimap-pose-projection';
import { S } from '../../main-state';

export function refreshMinimapMarkerCount(): void {
  const roster = S.minimapRoster;
  if (!roster) { S.minimapMarkerCount = 0; return; }
  let count = 0;
  for (const m of roster.markers) if (minimapRosterMarkerVisible(roster, m)) count += 1;
  S.minimapMarkerCount = count;
}

export function calibrationScopeKey(mapId: number, floorId: number | null): string {
  return `${mapId}:${floorId ?? -1}`;
}

export function calibrationSnapAtlas(pointId: number): { x: number; y: number } | null {
  return S.snapByPointId.get(pointId)?.atlas ?? null;
}

function minimapScopeIds(): { mapId: number | null; floor: number | null } {
  const mapId = S.minimapAnchor?.mapId ?? S.currentMapId ?? S.manualMapId ?? null;
  const floor = S.minimapAnchor ? S.minimapAnchor.floor ?? null : (S.mapOpen ? S.lastFloor : null);
  return { mapId, floor };
}

export function minimapStatePayload(): Record<string, unknown> {
  const { mapId, floor } = minimapScopeIds();
  return {
    enabled: minimapSettings().enabled,
    auto: minimapSettings().auto,
    dynamicScale: minimapSettings().dynamicScale,
    placeCache: minimapSettings().placeCache,
    fps: minimapSettings().fps,
    place_cache: S.minimapPlaceStats,
    calibration: S.minimapAutoStatus,
    active: minimapDataActive(),
    anchored: S.minimapAnchor !== null,
    anchor_map_id: S.minimapAnchor?.mapId ?? null,
    anchor_floor: S.minimapAnchor?.floor ?? null,
    anchor_source: S.minimapAnchorSource,
    visible: S.minimapVisible,
    lost: S.minimapLost,
    tracking: minimapDataActive(),
    circle: S.minimapCircleDip,
    scale: minimapScaleFor(mapId, floor),
    dx: S.minimapTrack?.dx ?? 0,
    dy: S.minimapTrack?.dy ?? 0,
    visible_markers: S.minimapMarkerCount,
    calibrating: minimapCalibrationHold(),
    pending: S.mapOpen && S.minimapAnchorPending && Date.now() >= S.mapResumeGraceUntil,
    captured_at: S.minimapCapturedAt,
  };
}

function minimapDiagnosticSignature(reason: string, p: Record<string, unknown>): string {
  return JSON.stringify([reason, p.active, p.anchored, p.anchor_map_id, p.anchor_floor, p.visible, p.lost, p.calibrating, p.visible_markers, p.scale, p.anchor_source, p.calibration, p.pending]);
}

function minimapDiagnosticLine(reason: string, p: Record<string, unknown>): string {
  const anchor = S.minimapAnchor ? `${Math.round(S.minimapAnchor.x)},${Math.round(S.minimapAnchor.y)}` : '-';
  const auto = S.minimapAutoStatus as { state?: string };
  const autoReason = S.minimapAutoStatus.reason ? ` autoReason=${S.minimapAutoStatus.reason}` : '';
  return `${reason} active=${p.active} anchored=${p.anchored} map=${p.anchor_map_id ?? '-'} floor=${p.anchor_floor ?? '-'} anchor=${anchor} source=${S.minimapAnchorSource ?? '-'} visible=${p.visible} lost=${p.lost} calibrating=${p.calibrating} markers=${p.visible_markers} scale=${Number(p.scale).toFixed(2)} captureW=${minimapCaptureWidth()} dx=${Number(p.dx).toFixed(1)} dy=${Number(p.dy).toFixed(1)} pending=${p.pending} auto=${auto.state ?? '-'}${autoReason}`;
}

export function logMinimapDiagnostic(reason: string): void {
  const p = minimapStatePayload();
  const sig = minimapDiagnosticSignature(reason, p);
  if (sig === S.lastMinimapDiagnostic) return;
  S.lastMinimapDiagnostic = sig;
  log(S.db, 'info', 'minimap', minimapDiagnosticLine(reason, p));
}

export function broadcastMinimapState(): void {
  const payload = minimapStatePayload();
  broadcast('minimap:state', payload);
  if (!payload.pending) {
    S.minimapPendingLogged = false;
    return;
  }
  if (S.minimapPendingLogged) return;
  S.minimapPendingLogged = true;
  // 예전에는 오버레이에 '미니맵 기준 인식 중' 안내를 띄웠다. 화면을 가리지
  // 않도록 표시는 없애고, 같은 상태를 진단 로그에만 남긴다.
  logMinimapDiagnostic('map-anchor-pending');
}
