// 프로필/진행 기록 브로드캐스트와 가져오기/내보내기.
import { importProfile } from '../../data/persist/progress';
import { broadcast } from '../overlay/broadcast';
import { buildProfileChangedPayload } from './state-snapshot';
import { logFailure } from '../../support/errorhandler';
import { S } from '../../main-state';

/** 필터 권위값을 두 창(overlay·control)에 즉시 반영한다 — 부모-자식 전파 후의 상태. */
export function broadcastFiltersState(): void {
  const map: Record<string, boolean> = {};
  for (const [k, v] of S.persist.getLabelFilters()) map[String(k)] = v;
  broadcast('filters:set', map);
}

export function importProgress(parsed: unknown): { ok: boolean; profile_id?: string; reason?: string } {
  try {
    const target = importProfile(S.persist, parsed, S.currentMapId ?? S.manualMapId);
    broadcastProfile();
    return { ok: true, profile_id: target.profileId };
  } catch (error) {
    logFailure(S.db, 'warn', 'profiles', '프로필 가져오기 실패', error);
    return { ok: false, reason: String(error) };
  }
}

export function broadcastProfile(): void {
  broadcast('profile:changed', buildProfileChangedPayload());
}

export function exportProgress(): { ok: boolean; json: string } {
  return { ok: true, json: JSON.stringify(S.persist.exportProfile()) };
}
