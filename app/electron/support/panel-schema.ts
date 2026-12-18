// 패널 press-route payload와 slider(patch)의 순수 검증/정규화(단위 테스트 대상).
// - NaN·문자열·음수·누락값으로 렌더러/저장소를 깨뜨리지 않게 걸러낸다.
// - 범위: markerSize 0.6–2.0(0.1 스텝 UI), opacity 0.3–1.0(0.05 스탭 UI) — 저장은 범위 클램프.

export const PANEL_TABS = ['markers', 'settings'] as const;
export type PanelTab = typeof PANEL_TABS[number];

function isPanelTab(value: unknown): value is PanelTab {
  return PANEL_TABS.some((tab) => tab === value);
}

const MAX_REGION_LABEL_IDS = 2000;

export interface PanelSettingsPatch {
  opacity: number;
  markerSize: number;
  hideCollected: boolean;
}

export function clampNumber(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * panel:settings payload 검증: 부분 patch라도 숫자 키는 유한+범위 필요(NaN/음수/누락 거부),
 * boolean 키는 실제 boolean 필요. 통과 값은 클램프해 반환한다. 하나라도 위반하면 전체 거부.
 */
export function sanitizePanelSettings(
  input: unknown,
): { ok: true; patch: Partial<PanelSettingsPatch> } | { ok: false; reason: string } {
  if (input === null || typeof input !== 'object') return { ok: false, reason: 'panel settings 객체 아님' };
  const p = input as Record<string, unknown>;
  const out: Partial<PanelSettingsPatch> = {};
  if ('opacity' in p) {
    if (typeof p.opacity !== 'number' || !Number.isFinite(p.opacity)) return { ok: false, reason: 'opacity 유한 숫자 아님' };
    if (p.opacity < 0.3 - 1e-9 || p.opacity > 1 + 1e-9) return { ok: false, reason: `opacity 범위 위반(${p.opacity})` };
    out.opacity = clampNumber(p.opacity, 0.3, 1);
  }
  if ('markerSize' in p) {
    if (typeof p.markerSize !== 'number' || !Number.isFinite(p.markerSize)) return { ok: false, reason: 'markerSize 유한 숫자 아님' };
    if (p.markerSize < 0.6 - 1e-9 || p.markerSize > 2 + 1e-9) return { ok: false, reason: `markerSize 범위 위반(${p.markerSize})` };
    out.markerSize = clampNumber(p.markerSize, 0.6, 2);
  }
  if ('hideCollected' in p) {
    if (typeof p.hideCollected !== 'boolean') return { ok: false, reason: 'hideCollected boolean 아님' };
    out.hideCollected = p.hideCollected;
  }
  if (Object.keys(out).length === 0) return { ok: false, reason: 'panel settings 변경 키 없음' };
  return { ok: true, patch: out };
}

export function parseBooleanPanelActionPayload(payload: unknown): { ok: true; value: boolean } | { ok: false; reason: string } {
  if (typeof payload === 'boolean') return { ok: true, value: payload };
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const value = (payload as Record<string, unknown>).value;
    if (typeof value === 'boolean') return { ok: true, value };
  }
  return { ok: false, reason: 'value boolean 아님' };
}

export interface PanelActionPayloadMap {
  'filters:region': { map_id: number; area_id: number; label_ids: number[]; enabled: boolean };
  'panel:tree': { key: string; value: boolean };
  'filters:set': { label_id: number; enabled: boolean; with_children: boolean };
  'filters:set_all': { value: boolean };
  'filters:set_all_on': { value: true };
  'filters:set_all_off': { value: false };
  'panel:collapse': { value: boolean };
  'panel:hide_collected': { value: boolean };
  'app:open_settings': Record<string, never>;
  'panel:tab': { tab: PanelTab };
}

export type PanelAction = keyof PanelActionPayloadMap;
export type SanitizedPanelAction<A extends PanelAction = PanelAction> =
  | { ok: true; action: A; value: PanelActionPayloadMap[A] }
  | { ok: false; reason: string };

/**
 * press-route 액션 payload 검증(동작별 스키마).
 * action별로 유한 숫자/boolean/enum을 검증하고 정규화한 payload를 반환한다.
 */
export function sanitizePanelActionPayload<A extends PanelAction>(action: A, payload: unknown): SanitizedPanelAction<A>;
export function sanitizePanelActionPayload(action: string, payload: unknown): { ok: true; action: PanelAction; value: Record<string, unknown> } | { ok: false; reason: string };
export function sanitizePanelActionPayload(action: string, payload: unknown): { ok: true; action: PanelAction; value: Record<string, unknown> } | { ok: false; reason: string } {
  const p = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
  const num = (k: string): number | null => {
    const v = p[k];
    if (v === undefined) return null;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return Number(v);
  };
  const bool = (k: string): boolean | null => {
    const v = p[k];
    if (v === undefined) return null;
    if (typeof v !== 'boolean') return null;
    return v;
  };
  switch (action) {
    case 'filters:region': {
      const mapId = num('map_id'), areaId = num('area_id'), enabled = bool('enabled');
      const ids = p.label_ids;
      if (mapId === null || !Number.isInteger(mapId) || mapId <= 0 || areaId === null || !Number.isInteger(areaId) || areaId < 0 || enabled === null || !Array.isArray(ids) || ids.length === 0 || ids.length > MAX_REGION_LABEL_IDS || !ids.every((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)) {
        return { ok: false, reason: '지역 필터 형식 오류' };
      }
      return { ok: true, action, value: { map_id: mapId, area_id: areaId, label_ids: [...new Set(ids)], enabled } };
    }
    case 'panel:tree': {
      if (typeof p.key !== 'string' || !/^\d+:\d+(?::\d+)?$/.test(p.key) || bool('value') === null) return { ok: false, reason: '트리 접기 형식 오류' };
      return { ok: true, action, value: { key: p.key, value: p.value } };
    }
    case 'filters:set': {
      const labelId = num('label_id');
      if (labelId === null || !Number.isInteger(labelId) || labelId <= 0) return { ok: false, reason: 'label_id 정수 아님' };
      const enabled = bool('enabled');
      if (enabled === null) return { ok: false, reason: 'enabled boolean 아님' };
      const withChildren = bool('with_children');
      if (p.with_children !== undefined && withChildren === null) return { ok: false, reason: 'with_children boolean 아님' };
      return { ok: true, action, value: { label_id: labelId, enabled, with_children: withChildren === null ? true : withChildren } };
    }
    case 'filters:set_all':
    case 'filters:set_all_on':
    case 'filters:set_all_off': {
      if (action === 'filters:set_all') {
        const value = bool('value');
        if (value === null) return { ok: false, reason: 'value boolean 아님' };
        return { ok: true, action, value: { value } };
      }
      return { ok: true, action, value: { value: action === 'filters:set_all_on' } };
    }
    case 'panel:collapse':
    case 'panel:hide_collected': {
      const value = bool('value');
      if (value === null) return { ok: false, reason: 'value boolean 아님' };
      return { ok: true, action, value: { value } };
    }
    case 'app:open_settings':
      return { ok: true, action, value: {} };
    case 'panel:tab': {
      const tab = p.tab;
      if (!isPanelTab(tab)) return { ok: false, reason: 'tab 값이 markers|settings 아님' };
      return { ok: true, action, value: { tab } };
    }
    default:
      return { ok: false, reason: `알 수 없는 패널 액션(${action})` };
  }
}
