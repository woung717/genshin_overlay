// 재사용 가능한 원격 스냅샷 검증과 nonce 유틸.
export function randomNonce(): string {
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

/** sync:diff가 돌려준 스냅샷을 덮어쓰기 단계에서 다시 쓰기 위한 형태. */
export interface RemoteSnapshotReuse {
  mapId: number;
  account: string;
  collected: number[];
  at: number;
}

/** 재수집 목록 검증 상한(항목 수). */
const MAX_RECOLLECTED_IDS = 200_000;
/** 스냅샷 시각의 허용 미래 오차(ms). */
const MAX_SNAPSHOT_CLOCK_SKEW_MS = 5_000;

/**
 * 확인 대화상자에 보여준 diff 스냅샷 재사용 검증.
 * 같은 계정·양수 지도 ID·양수 정수 목록·기본 120초 이내만 받는다.
 * 하나라도 어긋나면 null을 돌려주고 호출자는 원격을 새로 읽는다(fail closed).
 */
export function parseReusableSnapshot(
  value: unknown,
  account: string,
  now: number,
  maxAgeMs = 120000,
): RemoteSnapshotReuse | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { mapId?: unknown; account?: unknown; collected?: unknown; at?: unknown };
  if (v.account !== account) return null;
  if (!Number.isSafeInteger(v.mapId) || Number(v.mapId) <= 0) return null;
  if (!Array.isArray(v.collected) || v.collected.length > MAX_RECOLLECTED_IDS) return null;
  for (const id of v.collected) {
    if (!Number.isSafeInteger(id) || Number(id) <= 0) return null;
  }
  if (typeof v.at !== 'number' || !Number.isFinite(v.at) || v.at <= 0) return null;
  const age = now - v.at;
  if (age < -MAX_SNAPSHOT_CLOCK_SKEW_MS || age > maxAgeMs) return null;
  return { mapId: Number(v.mapId), account: String(v.account), collected: v.collected as number[], at: v.at };
}
