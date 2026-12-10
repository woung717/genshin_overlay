/// <reference lib="dom" />
// HoYoLAB 지도 창 전용 preload.
// - 원격 페이지(main world)는 contextIsolation 때문에 Electron API를 직접 못 쓴다.
// - 페이지의 우클릭 마커 히트만 좁은 postMessage 계약으로 받아 메인 프로세스에 전달한다.
// - 앱 → 페이지 응답(즐겨찾기 상태)도 같은 계약으로 되돌려 토스트를 띄운다.
// 쿠키/토큰/페이지 DOM은 메인 프로세스로 보내지 않는다.
import { ipcRenderer } from 'electron';

const ALLOWED_ORIGIN = 'https://act.hoyolab.com';
const MARKER_KIND = 'marker_context';

function validOrigin(): boolean {
  return location.origin === ALLOWED_ORIGIN;
}

function finitePositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

window.addEventListener('message', (event: MessageEvent) => {
  if (!validOrigin()) return;
  if (event.origin !== location.origin || event.source !== window) return;
  const data = event.data as Record<string, unknown> | null;
  if (!data || typeof data !== 'object' || data.__genshinOverlayHoyolab !== true) return;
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
