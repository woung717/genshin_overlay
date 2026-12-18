// IPC 핸들러: HoYoLAB 계정/원격 동기화 채널.
import { isRecord } from '../../data/number-guards';
import { deadlineLogged, withDeadline } from '../../support/deadline';
import { logIpcFailure } from '../../support/errorhandler';
import { parseReusableSnapshot } from '../../hoyolab/hoyolab';
import { ensureHoyolabManagerReady } from '../hoyolab/window/hoyolab-manager-window';
import { refreshHoyolabMapAccount } from '../hoyolab/hoyolab-manager-state';
import { applyRemoteSnapshot } from '../hoyolab/hoyolab-collection-mutations';
import { backupCurrentProfile } from '../../data/profile-backup';
import { ensureWritableAccount, remoteCollectedSnapshot, remoteDiff } from '../hoyolab/hoyolab-remote-sync';
import { broadcastProfile } from '../runtime/profiles-progress';
import { maybeFocusBrowserMap } from '../hoyolab/window/hoyolab-browser-focus';
import { S } from '../../main-state';

interface RemoteSyncActionOptions {
  channel: string;
  label: string;
  timeoutMs: number;
  deniedAction?: string;
  deadlineLabel?: string;
  readyFailure?: (error: string | undefined) => unknown;
  fn: () => Promise<unknown>;
}

/** 원격 동기화 IPC 공통 가드: fixture 거부 → 관리 창 준비 확인 → 마감 시간 실행. */
export async function runRemoteSyncAction(options: RemoteSyncActionOptions): Promise<unknown> {
  if (options.deniedAction !== undefined && S.fixtureGuard.denyRemote(`${options.channel} IPC`)) {
    return { error: `fixture 모드에서 ${options.deniedAction} 금지` };
  }
  const ready = await ensureHoyolabManagerReady();
  if (!ready.ok) {
    return options.readyFailure ? options.readyFailure(ready.error) : { error: ready.error };
  }
  return withDeadline(
    options.timeoutMs,
    options.label,
    options.fn,
    deadlineLogged(options.deadlineLabel ?? options.label),
  );
}

async function connectSyncAccount(): Promise<unknown> {
  const accountResult = await refreshHoyolabMapAccount('manual');
  if (!accountResult.ok || !accountResult.account) {
    return { error: accountResult.error ?? 'HoYoLAB 로그인 계정을 확인하지 못했습니다. 관리 창에서 로그인한 뒤 다시 시도해 주세요.' };
  }
  try {
    S.persist.linkProfile(accountResult.account);
  } catch (error) {
    logIpcFailure(S.db, 'ipc', 'sync:connect', error);
    return { error: String(error) };
  }
  broadcastProfile();
  return { ok: true, account: accountResult.account, account_name: accountResult.name ?? null };
}

async function refreshSyncSnapshot(): Promise<unknown> {
  // 게임 지도 열림 여부와 무관하게 HoYoLAB 관리 창의 현재 지도를 기준으로 읽는다.
  const snapshot = await remoteCollectedSnapshot();
  return snapshot.ok
    ? { ok: true, mapId: snapshot.mapId, collected: snapshot.collected.length, account: snapshot.account }
    : { error: snapshot.error };
}

function focusSyncResponse(result: { stale?: boolean; focus: Promise<{ ok?: boolean; via?: string; error?: string } | null> }): Promise<Record<string, unknown>> {
  return result.focus.then((response) => {
    if (!response) return { ok: false, reason: 'HoYoLAB 지도 응답 시간 초과' };
    return response.ok
      ? { ok: true, via: response.via ?? null, stale: result.stale === true }
      : { ok: false, reason: response.error ?? 'HoYoLAB 지도 중심 이동 실패' };
  });
}

function focusSyncNow(): Record<string, unknown> | Promise<Record<string, unknown>> {
  const result = maybeFocusBrowserMap({ force: true, wait: true });
  if (!result.ok) return result;
  if (!result.focus) return { ok: false, reason: 'HoYoLAB 지도 응답 시간 초과' };
  return focusSyncResponse({ stale: result.stale, focus: result.focus });
}

type SuccessfulRemoteSnapshot = Extract<Awaited<ReturnType<typeof remoteCollectedSnapshot>>, { ok: true }>;
interface WritableRemoteSnapshot { account: string; snapshot: SuccessfulRemoteSnapshot }
interface RemoteSnapshotFailure { error: string }

async function requireWritableSnapshot(payload: unknown): Promise<WritableRemoteSnapshot | RemoteSnapshotFailure> {
  const account = await ensureWritableAccount();
  if (!account) return { error: '현재 프로필이 HoYoLAB 계정에 연결되어 있지 않습니다. 먼저 계정을 연결해 주세요.' };
  const reuse = parseReusableSnapshot(isRecord(payload) ? payload.diff : undefined, account, Date.now());
  const snapshot = await remoteCollectedSnapshot(reuse);
  if (!snapshot.ok) return { error: snapshot.error };
  if (snapshot.account !== account) return { error: 'HoYoLAB 관리 창 계정이 현재 프로필과 다릅니다. 계정을 다시 확인해 주세요.' };
  return { account, snapshot };
}

async function diffSyncRemote(payload: unknown = undefined): Promise<unknown> {
  const resolved = await requireWritableSnapshot(payload);
  if ('error' in resolved) return resolved;
  const { account, snapshot } = resolved;
  // collected+at을 함께 돌려주면 덮어쓰기 단계에서 이 스냅샷을 재사용해
  // 확인 후 원격을 다시 읽는 대기(최대 수십 초)를 건너뛸 수 있다.
  return { ok: true, mapId: snapshot.mapId, account, ...remoteDiff(snapshot.mapId, snapshot.collected), collected: snapshot.collected, at: Date.now() };
}

function backupProfileForUpdate(label: string): string | { error: string } {
  try {
    return backupCurrentProfile(label);
  } catch (error) {
    logIpcFailure(S.db, 'ipc', `sync:${label}`, error);
    return { error: '로컬 기록 백업 실패로 덮어쓰기를 중단했습니다: ' + String(error) };
  }
}

async function applyRemoteSnapshotFromPayload(payload: unknown): Promise<unknown> {
  const resolved = await requireWritableSnapshot(payload);
  if ('error' in resolved) return resolved;
  const backup = backupProfileForUpdate('remote-apply');
  if (typeof backup !== 'string') return backup;
  const changed = applyRemoteSnapshot(resolved.snapshot.mapId, resolved.account, resolved.snapshot.collected);
  return { ok: true, changed, backup };
}

function buildPushOps(mapId: number, remoteCollected: number[]): Array<{ point_id: number; action: 'mark' | 'unmark' }> {
  const remote = new Set(remoteCollected);
  const local = S.persist.getCollected(mapId);
  const ops: Array<{ point_id: number; action: 'mark' | 'unmark' }> = [];
  for (const pointId of local) if (!remote.has(pointId)) ops.push({ point_id: pointId, action: 'mark' });
  for (const pointId of remote) if (!local.has(pointId)) ops.push({ point_id: pointId, action: 'unmark' });
  return ops;
}

async function pushAllToRemote(payload: unknown): Promise<unknown> {
  const resolved = await requireWritableSnapshot(payload);
  if ('error' in resolved) return resolved;
  const backup = backupProfileForUpdate('remote-push');
  if (typeof backup !== 'string') return backup;
  const ops = buildPushOps(resolved.snapshot.mapId, resolved.snapshot.collected);
  if (!ops.length) return { ok: true, queued: 0, backup };
  S.persist.enqueue(resolved.account, resolved.snapshot.mapId, ops);
  S.sync.scheduleFlush();
  return { ok: true, queued: ops.length, backup };
}

function flushPendingSync(): Promise<number> {
  return S.sync.flushPending(true);
}

function handleSyncConnect(): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:connect',
    deniedAction: '원격 계정 연결',
    label: '계정 연결',
    timeoutMs: 20000,
    fn: connectSyncAccount,
  });
}

function handleSyncRefresh(): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:refresh',
    deniedAction: '원격 새로 고침',
    label: '원격 상태 읽기',
    timeoutMs: 45000,
    fn: refreshSyncSnapshot,
  });
}

function handleSyncFollow(payload: unknown): unknown {
  if (!isRecord(payload) || typeof payload.enabled !== 'boolean') return { error: '게임 위치 추적 설정 값 오류' };
  const enabled = payload.enabled;
  S.persist.setSetting('browser.follow_game', enabled);
  if (enabled) maybeFocusBrowserMap({ force: true });
  return { ok: true, enabled };
}

function handleSyncFocusNow(): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:focus_now',
    deniedAction: '지도 이동',
    label: '지도 중심 이동',
    timeoutMs: 15000,
    readyFailure: (error) => ({ ok: false, reason: error }),
    fn: async () => focusSyncNow(),
  });
}

function handleSyncDiff(payload: unknown): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:diff',
    deniedAction: '원격 비교',
    label: '원격 비교',
    timeoutMs: 70000,
    fn: () => diffSyncRemote(payload),
  });
}

function handleSyncApplyRemote(payload: unknown): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:apply_remote',
    deniedAction: '원격 덮어쓰기',
    label: '원격 덮어쓰기(HoYoLAB → 앱)',
    deadlineLabel: '원격 덮어쓰기',
    timeoutMs: 70000,
    fn: () => applyRemoteSnapshotFromPayload(payload),
  });
}

function handleSyncPushAll(payload: unknown): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:push_all',
    deniedAction: '원격 덮어쓰기',
    label: '원격 반영(앱 → HoYoLAB)',
    deadlineLabel: '원격 반영',
    timeoutMs: 70000,
    fn: () => pushAllToRemote(payload),
  });
}

function handleSyncFlush(): Promise<unknown> {
  return runRemoteSyncAction({
    channel: 'sync:flush',
    label: '대기 변경 전송',
    timeoutMs: 120000,
    fn: flushPendingSync,
  });
}

export function buildSyncHandlers(): Record<string, (payload: unknown, sender?: Electron.WebContents) => Promise<unknown> | unknown> {
  return {
    'sync:connect': handleSyncConnect,
    'sync:refresh': handleSyncRefresh,
    'sync:follow': handleSyncFollow,
    'sync:focus_now': handleSyncFocusNow,
    'sync:diff': handleSyncDiff,
    'sync:apply_remote': handleSyncApplyRemote,
    'sync:push_all': handleSyncPushAll,
    'sync:flush': handleSyncFlush,
  };
}
