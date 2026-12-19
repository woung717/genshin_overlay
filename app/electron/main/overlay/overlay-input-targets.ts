// 오버레이 IPC 입력 타깃/가림 영역 처리.
import { isRecord } from '../../data/number-guards';
import type { RectF } from '../../data/protocol/protocol';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { showOverlay } from './overlay-visibility';
import { S } from '../../main-state';

type OverlayTargetRect = { x: number; y: number; width: number; height: number };

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function sanitizeInputTargets(rows: unknown[]): OverlayTargetRect[] {
  const targets: OverlayTargetRect[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const { x, y, width, height } = row;
    if (!finiteNumber(x) || !finiteNumber(y) || !finiteNumber(width) || !finiteNumber(height)) continue;
    if (width <= 0 || height <= 0) continue;
    targets.push({ x, y, width, height });
  }
  return targets;
}

function sanitizeOcclusions(rows: unknown): RectF[] {
  if (!Array.isArray(rows)) return [];
  const valid: RectF[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const { x, y, width, height } = row;
    if (!finiteNumber(x) || !finiteNumber(y) || !finiteNumber(width) || !finiteNumber(height)) continue;
    if (x < 0 || y < 0 || width < 0 || height < 0 || width > 1 || height > 1) continue;
    valid.push({ x, y, width, height });
    if (valid.length >= 64) break;
  }
  return valid;
}

function applyOverlayOcclusions(payload: Record<string, unknown>): void {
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
  // 클리핑(화면밖·패널 가림·스크롤 절단) 결과로 등록되는 DOM 조작 대상(패널/툴팁) rect와
  // 렌더러가 현재 표시 중인 마커 정체 집합(진단/셀프테스트용). 지도 마커 route 검증은
  // DOM rect가 아니라 공용 기하 + 현재 표시 목록으로 재검증한다.
  if (!Array.isArray(raw) && !isRecord(raw)) return;
  const rects = Array.isArray(raw) ? raw : raw.rects;
  if (!Array.isArray(rects)) return;
  S.inputTargets = sanitizeInputTargets(rects);
  if (Array.isArray(raw)) return;
  applyOverlayOcclusions(raw);
  if (!Array.isArray(raw.markerKeys)) return;
  const keys = raw.markerKeys.filter((key): key is string => typeof key === 'string');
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
