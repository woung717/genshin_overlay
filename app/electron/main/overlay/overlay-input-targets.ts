// 오버레이 IPC 입력 타깃/가림 영역 처리.
import { pushMarkers } from '../minimap/minimap-roster-push';
import { showOverlay } from './overlay-visibility';
import { S } from '../../main-state';

interface OverlayInputTargetsPayload {
  rects?: Array<{ x: number; y: number; width: number; height: number }>;
  markerKeys?: string[];
  occlusions?: import('../../data/protocol/protocol').RectF[];
}

type OverlayTargetRect = { x: number; y: number; width: number; height: number };

function sanitizeInputTargets(rects: unknown[]): OverlayTargetRect[] {
  const targets: OverlayTargetRect[] = [];
  for (const row of rects) {
    if (!row || typeof row !== 'object') continue;
    const t = row as OverlayTargetRect;
    if (Number.isFinite(t.x) && Number.isFinite(t.y) && t.width > 0 && t.height > 0) targets.push(t);
  }
  return targets;
}

function sanitizeOcclusions(rows: import('../../data/protocol/protocol').RectF[]): import('../../data/protocol/protocol').RectF[] {
  const valid: import('../../data/protocol/protocol').RectF[] = [];
  for (const row of rows) {
    const validPoint = Number.isFinite(row.x) && Number.isFinite(row.y) && Number.isFinite(row.width) && Number.isFinite(row.height);
    if (validPoint && row.x >= 0 && row.y >= 0 && row.width >= 0 && row.height >= 0 && row.width <= 1 && row.height <= 1) valid.push(row);
    if (valid.length >= 64) break;
  }
  return valid;
}

function applyOverlayOcclusions(payload: OverlayInputTargetsPayload): void {
  if (!Array.isArray(payload.occlusions)) return;
  const occlusions = sanitizeOcclusions(payload.occlusions);
  S.engineHandleRef?.client.setMasks(occlusions);
  const signature = JSON.stringify(occlusions);
  if (signature === S.occlusionSignature) return;
  S.overlayOcclusions = occlusions;
  S.occlusionSignature = signature;
  if (S.mapLocated && S.latestLocation) pushMarkers(false);
}

function handleOverlayInputTargetsPayload(raw: unknown): void {
  const p = raw as OverlayInputTargetsPayload | Array<{ x: number; y: number; width: number; height: number }> | null;
  // 클리핑(화면밖·패널 가림·스크롤 절단) 결과로 등록되는 실제 히트 rect와
  // 등록된 마커 정체 집합. 마커 route는 이 집합을 재검증한다.
  const rects = Array.isArray(p) ? p : p?.rects;
  if (!Array.isArray(rects)) return;
  S.inputTargets = sanitizeInputTargets(rects);
  if (Array.isArray(p) || !p) return;
  applyOverlayOcclusions(p);
  if (!Array.isArray(p.markerKeys)) return;
  const keys = p.markerKeys.filter((key): key is string => typeof key === 'string');
  S.registeredMarkerKeys = new Set(keys);
}

export function showOverlayIfMapOpen(): void {
  if (S.mapOpen) showOverlay();
}

export function handleOverlayIpcMessage(channel: string, args: unknown[]): void {
  if (channel === 'overlay:input_targets') {
    handleOverlayInputTargetsPayload(args[0]);
    return;
  }
  if (channel !== 'overlay:ready') return;
  // 렌더러가 새로 뜨면 DOM 호버 상태도 초기화된다. 다음 tick에 강제로 다시 주입한다.
  S.lastHoverMove = null;
  showOverlayIfMapOpen();
}

export function clearOverlayInputTargets(): void { S.inputTargets = []; S.registeredMarkerKeys.clear(); }
