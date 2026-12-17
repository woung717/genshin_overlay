// 입력 라우팅 공통: route 로그와 press/overlay 검증 도우미.
import { S } from '../../main-state';

export interface PressRef {
  id: number;
  downAt: number;
}
export type InputRouteLogEntry = (typeof S.inputRouteLog)[number];

export function pushInputRouteLog(entry: InputRouteLogEntry): void {
  S.inputRouteLog.push(entry);
  if (S.inputRouteLog.length > 128) S.inputRouteLog.shift();
}

export function parsePressInput(raw: unknown): { ok: true; press: PressRef | null } | { ok: false; reason: string } {
  if (raw === undefined || raw === null) return { ok: true, press: null };
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'press 형식 오류' };
  const press = raw as { id?: unknown; downAt?: unknown };
  if (typeof press.id !== 'number' || !Number.isFinite(press.id) || typeof press.downAt !== 'number' || !Number.isFinite(press.downAt)) {
    return { ok: false, reason: 'press 형식 오류' };
  }
  if (press.downAt <= S.profileSwitchedAt) return { ok: false, reason: '이전 프로필의 press' };
  return { ok: true, press: { id: press.id, downAt: press.downAt } };
}

export function isFreshModifierHeartbeat(): boolean {
  return Date.now() - S.lastModifierAt < 350;
}

export function isOverlaySender(sender: Electron.WebContents | null): boolean {
  return Boolean(S.overlay && !S.overlay.isDestroyed() && sender === S.overlay.webContents);
}

export function consumeDirectPress(pressId: number): boolean {
  if (S.directPressConsumed.has(pressId)) return false;
  S.directPressConsumed.add(pressId);
  if (S.directPressConsumed.size > 128) {
    const oldest = S.directPressConsumed.values().next().value;
    if (oldest !== undefined) S.directPressConsumed.delete(oldest);
  }
  return true;
}
