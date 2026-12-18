// 패널 필터 액션 핸들러.
import { sanitizePanelActionPayload } from '../../support/panel-schema';
import { setRegionLabels } from '../../map/region-filters';
import { clearRegionOverrides, panelPreferences } from './panel-preferences';
import { broadcastFiltersState } from '../runtime/profiles-progress';
import { syncAppLabelFiltersToHoyolab } from '../hoyolab/hoyolab-filter-push';
import { pushMarkers } from '../minimap/minimap-roster-push';
import { broadcast } from '../overlay/broadcast';
import { S } from '../../main-state';

function setAllLabelFilters(value: boolean): boolean {
  S.persist.setAllLabelFilters(value);
  clearRegionOverrides();
  broadcastFiltersState();
  syncAppLabelFiltersToHoyolab();
  pushMarkers();
  return value;
}

function handleFiltersSet(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('filters:set', payload);
  if (!parsed.ok) return { error: parsed.reason };
  const { label_id: labelId, enabled, with_children: withChildren } = parsed.value;
  const children = [...S.persist.labelNames().entries()].filter(([, m]) => m.parent_id === labelId).map(([id]) => id);
  S.persist.setLabelFilter(labelId, enabled);
  if (withChildren) for (const id of children) S.persist.setLabelFilter(id, enabled);
  clearRegionOverrides([labelId, ...(withChildren ? children : [])]);
  broadcastFiltersState();
  syncAppLabelFiltersToHoyolab([labelId, ...(withChildren ? children : [])]);
  pushMarkers();
  return { label_id: labelId, enabled, children: withChildren ? children.length : 0 };
}

function handleFiltersSetAll(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('filters:set_all', payload);
  if (!parsed.ok) return { error: parsed.reason };
  return setAllLabelFilters(parsed.value.value);
}

function handleFiltersSetAllOn(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('filters:set_all_on', payload);
  if (!parsed.ok) return { error: parsed.reason };
  return setAllLabelFilters(true);
}

function handleFiltersSetAllOff(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('filters:set_all_off', payload);
  if (!parsed.ok) return { error: parsed.reason };
  return setAllLabelFilters(false);
}

function handleFiltersRegion(payload: unknown): unknown {
  const parsed = sanitizePanelActionPayload('filters:region', payload);
  if (!parsed.ok) return { error: parsed.reason };
  const { map_id, area_id, label_ids, enabled } = parsed.value;
  const valid = new Set((S.db.prepare('SELECT DISTINCT label_id FROM marker_cache WHERE map_id=? AND area_id=?').all(map_id, area_id) as Array<{ label_id: number }>).map((row) => row.label_id));
  if (!label_ids.every((id) => valid.has(id))) return { error: '지역에 없는 마커 종류' };
  const cur = panelPreferences();
  const next = { ...cur, regionFilters: setRegionLabels(cur.regionFilters ?? {}, map_id, area_id, label_ids, enabled) };
  S.persist.setSetting('panel', next);
  broadcast('panel:settings', next);
  pushMarkers();
  return true;
}

export function buildPanelFilterActionHandlers(): Record<string, (payload: unknown) => unknown> {
  return {
    'filters:set': handleFiltersSet,
    'filters:set_all': handleFiltersSetAll,
    'filters:set_all_on': handleFiltersSetAllOn,
    'filters:set_all_off': handleFiltersSetAllOff,
    'filters:region': handleFiltersRegion,
  };
}
