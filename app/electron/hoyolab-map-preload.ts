/// <reference lib="dom" />
// HoYoLAB 지도 창/관리 창 공용 preload.
// - 원격 페이지(main world)는 contextIsolation 때문에 Electron API를 직접 못 쓴다.
// - 지도 창의 우클릭 마커 히트(앱 즐겨찾기), 사이트 핀/언핀(수집), 마커 표시 선택 변경을 좁은 postMessage 계약으로 받아 메인 프로세스에 전달한다.
// - 앱 → 페이지 응답(즐겨찾기 상태)도 같은 계약으로 되돌려 토스트를 띄운다.
// 쿠키/토큰/페이지 DOM은 메인 프로세스로 보내지 않는다.
import { ipcRenderer } from 'electron';

const ALLOWED_ORIGIN = 'https://act.hoyolab.com';
const MARKER_KIND = 'marker_context';
const PIN_CHANGED_KIND = 'pin_changed';
const LABELS_CHANGED_KIND = 'labels_changed';
const COLLAPSE_TOGGLE_KIND = 'collapse_toggle';
const COLLAPSE_STATE_KIND = 'collapse_state';

function validOrigin(): boolean {
  return location.origin === ALLOWED_ORIGIN;
}

function finitePositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readLabelVisibilityRows(value: unknown, max: number): Array<{ label_id: number; visible: boolean }> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) return null;
  const rows: Array<{ label_id: number; visible: boolean }> = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const r = row as Record<string, unknown>;
    const labelId = Number(r.label_id);
    if (!finitePositiveInt(labelId) || typeof r.visible !== 'boolean') return null;
    rows.push({ label_id: labelId, visible: r.visible });
  }
  return rows;
}

window.addEventListener('message', (event: MessageEvent) => {
  if (!validOrigin()) return;
  if (event.origin !== location.origin || event.source !== window) return;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || data.__genshinOverlayHoyolab !== true) return;
  if (data.type === COLLAPSE_TOGGLE_KIND) {
    // 오버레이 지도 창 위쪽 접기/펼치기 버튼: 토글 요청만 메인에 전달한다.
    ipcRenderer.send('hoyolab_map:collapse_toggle');
    return;
  }
  if (data.type === LABELS_CHANGED_KIND) {
    // 마커 표시 선택 변경: leaf/그룹 행만 검증해 메인에 전달한다(이름 등 나머지 메타는 버린다).
    const labels = readLabelVisibilityRows(data.labels, 4000);
    const groups = readLabelVisibilityRows(data.groups, 2000);
    if (!labels || !groups || labels.length === 0) return;
    const pageMapId = Number(data.page_map_id);
    ipcRenderer.send('hoyolab_map:labels_changed', {
      type: LABELS_CHANGED_KIND,
      labels,
      groups,
      page_map_id: finitePositiveInt(pageMapId) ? pageMapId : null,
      baseline: data.baseline === true,
    });
    return;
  }
  if (data.type === PIN_CHANGED_KIND) {
    // 사이트 핀/언핀(수집 marked) 변경: 앱 수집 기록 동기화용으로 좁게 검증해 전달한다.
    const mapId = Number(data.map_id);
    const pointId = Number(data.point_id);
    if (!finitePositiveInt(mapId) || !finitePositiveInt(pointId) || typeof data.marked !== 'boolean') return;
    const recordId = Number(data.record_id);
    const labelId = Number(data.label_id);
    ipcRenderer.send('hoyolab_map:pin_changed', {
      type: PIN_CHANGED_KIND,
      map_id: mapId,
      point_id: pointId,
      marked: data.marked,
      ...(finitePositiveInt(recordId) ? { record_id: recordId } : {}),
      ...(finitePositiveInt(labelId) ? { label_id: labelId } : {}),
    });
    return;
  }
  if (data.type !== MARKER_KIND) return;
  const mapId = Number(data.map_id);
  const pointId = Number(data.point_id);
  if (!finitePositiveInt(mapId) || !finitePositiveInt(pointId)) return;
  ipcRenderer.send('hoyolab_map:marker_input', {
    type: MARKER_KIND,
    map_id: mapId,
    point_id: pointId,
  });
});

ipcRenderer.on('hoyolab_map:collapse_state', (_event, value: unknown) => {
  if (!validOrigin()) return;
  const data = value as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || data.type !== COLLAPSE_STATE_KIND) return;
  window.postMessage({
    __genshinOverlayHoyolab: true,
    type: COLLAPSE_STATE_KIND,
    collapsed: data.collapsed === true,
    hidden: data.hidden === true,
  }, location.origin);
});

ipcRenderer.on('hoyolab_map:marker_state', (_event, value: unknown) => {
  if (!validOrigin()) return;
  const data = value as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || data.type !== 'marker_state') return;
  const pointId = Number(data.point_id);
  if (!finitePositiveInt(pointId)) return;
  window.postMessage({
    __genshinOverlayHoyolab: true,
    type: 'marker_state',
    point_id: pointId,
    favorite: data.favorite === true,
    ...(typeof data.error === 'string' ? { error: data.error } : {}),
  }, location.origin);
});
