// 지도 창 페이지 핀/수집(marked) 변경 대기열과 적용.
import { log } from '../../data/db';
import { hoyolabWebContents, ensureHoyolabPageBridge } from './hoyolab-page-bridge';
import type { HoyolabMarkedApplyResult, HoyolabMarkedChange, HoyolabPendingMarked } from '../../main-types';
import { S } from '../../main-state';

export function scheduleHoyolabMapMarkedFlush(delayMs = 0): void {
  if (S.shuttingDown || S.fixtureMode || S.hoyolabMapPendingMarkedTimer) return;
  S.hoyolabMapPendingMarkedTimer = setTimeout(() => {
    S.hoyolabMapPendingMarkedTimer = undefined;
    void flushHoyolabMapPendingMarked();
  }, Math.max(0, delayMs));
}

function clearSuccessfulPendingMarked(mapId: number, snapshot: HoyolabPendingMarked[]): void {
  const current = S.hoyolabMapPendingMarked.get(mapId);
  if (!current) return;
  for (const item of snapshot) {
    const latest = current.get(item.change.point_id);
    if (latest && latest.version === item.version) current.delete(item.change.point_id);
  }
  if (!current.size) S.hoyolabMapPendingMarked.delete(mapId);
}

function scheduleNextMarkedFlush(): void {
  if (S.hoyolabMapPendingMarked.size) scheduleHoyolabMapMarkedFlush(0);
}

function handlePendingMarkedFailure(mapId: number, reason: string): void {
  if (reason === 'window-closed' || reason === 'map-mismatch') {
    // 다른 지도를 보고 있거나 창이 없으면 그 페이지가 서버 상태를 새로 읽으므로 대기를 버린다.
    S.hoyolabMapPendingMarked.delete(mapId);
    S.hoyolabMapPendingMarkedRetries = 0;
    scheduleNextMarkedFlush();
    return;
  }
  S.hoyolabMapPendingMarkedRetries += 1;
  if (S.hoyolabMapPendingMarkedRetries > 20) {
    S.hoyolabMapPendingMarked.delete(mapId);
    S.hoyolabMapPendingMarkedRetries = 0;
    log(S.db, 'warn', 'hoyolab-map', `지도 창 핀 상태 반영 실패 map=${mapId} reason=${reason}`);
    scheduleNextMarkedFlush();
    return;
  }
  scheduleHoyolabMapMarkedFlush(250);
}

export async function flushHoyolabMapPendingMarked(): Promise<void> {
  if (S.hoyolabMapMarkedApplyBusy || S.shuttingDown || S.fixtureMode) return;
  if (!S.hoyolabMapPendingMarked.size) return;
  if (!S.hoyolabMapWin || S.hoyolabMapWin.isDestroyed()) {
    S.hoyolabMapPendingMarked.clear();
    return;
  }
  const first = S.hoyolabMapPendingMarked.entries().next().value as [number, Map<number, HoyolabPendingMarked>] | undefined;
  if (!first) return;
  const [mapId, pendingMap] = first;
  const snapshot = [...pendingMap.values()];
  if (!snapshot.length) {
    S.hoyolabMapPendingMarked.delete(mapId);
    return;
  }
  S.hoyolabMapMarkedApplyBusy = true;
  let result: { ok: boolean; reason?: string };
  try {
    result = await applyHoyolabMapWindowMarkedChangesNow(mapId, snapshot.map((item) => item.change));
  } finally {
    S.hoyolabMapMarkedApplyBusy = false;
  }
  if (result.ok) {
    clearSuccessfulPendingMarked(mapId, snapshot);
    S.hoyolabMapPendingMarkedRetries = 0;
    scheduleNextMarkedFlush();
    return;
  }
  handlePendingMarkedFailure(mapId, result.reason ?? 'unknown');
}

export async function applyHoyolabMapWindowMarkedChangesNow(
  mapId: number,
  changes: HoyolabMarkedChange[],
): Promise<HoyolabMarkedApplyResult> {
  const wc = hoyolabWebContents();
  if (!wc) return { ok: false, reason: 'window-closed' };
  if (wc.isLoading()) return { ok: false, reason: 'loading' };
  try {
    if (!(await ensureHoyolabPageBridge())) return { ok: false, reason: 'loading' };
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolab.applyMarkedChanges(${mapId}, ${JSON.stringify(changes)})`,
      true,
    ) as { ok?: unknown; reason?: unknown } | null;
    if (result && result.ok === true) return { ok: true };
    return { ok: false, reason: typeof result?.reason === 'string' ? result.reason : 'page-rejected' };
  } catch (error) {
    S.hoyolabMapBridgeReady = false;
    return { ok: false, reason: String(error).slice(0, 160) };
  }
}

/** 같은 HoYoLAB 지도 페이지에 핀 상태를 즉시 적용한다(서버 쓰기 없음). */
export async function applyHoyolabManagerMarkedChangesNow(mapId: number, rawChanges: unknown): Promise<boolean> {
  const changes = normalizeHoyolabMarkedChanges(rawChanges);
  if (!changes.length) return true;
  const wc = hoyolabWebContents();
  if (!wc || !S.hoyolabManagerReady) return false;
  try {
    const result = await wc.executeJavaScript(
      `window.__genshinOverlayHoyolabManager.applyMarkedChanges(${JSON.stringify({ mapId, changes })})`,
      true,
    ) as { ok?: unknown; reason?: unknown } | null;
    if (result?.ok === true) return true;
    if (typeof result?.reason === 'string' && result.reason.startsWith('map-mismatch')) return true;
    return false;
  } catch {
    return false;
  }
}

function parseMarkedChangeRow(item: unknown): HoyolabMarkedChange | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const row = item as Record<string, unknown>;
  const pointId = Number(row.point_id);
  if (!Number.isSafeInteger(pointId) || pointId <= 0 || typeof row.marked !== 'boolean') return null;
  const recordId = Number(row.id);
  const labelId = Number(row.label_id);
  return {
    point_id: pointId,
    marked: row.marked,
    ...(Number.isSafeInteger(recordId) && recordId > 0 ? { id: recordId } : {}),
    ...(Number.isSafeInteger(labelId) && labelId > 0 ? { label_id: labelId } : {}),
  };
}

export function normalizeHoyolabMarkedChanges(raw: unknown): HoyolabMarkedChange[] {
  if (!Array.isArray(raw)) return [];
  const out: HoyolabMarkedChange[] = [];
  for (const item of raw) {
    const change = parseMarkedChangeRow(item);
    if (!change) continue;
    out.push(change);
    if (out.length >= S.MAX_MARKED_CHANGES) break;
  }
  return out;
}
