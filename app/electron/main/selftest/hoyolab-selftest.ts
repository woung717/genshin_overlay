// HoYoLAB 페이지/오버레이 probe 기반 셀프테스트 수집과 종료.
import { finishSelftest } from './zero-shown';
import { S } from '../../main-state';

interface SelftestProbe {
  markerCount?: number;
  screenMarkerCount?: number;
  pixiVisible?: number;
  mapOpen?: boolean;
  located?: boolean;
  engineState?: string;
  collapsed?: boolean;
  firstMarker?: { map_id: number; point_id: number } | null;
  firstDomMarker?: { x: number; y: number; w: number; h: number } | null;
  canvasCss?: { w: number; h: number } | null;
  canvasBacking?: { w: number; h: number; resolution: number } | null;
}

function pushSelftestFailure(t: number, error: string): void {
  S.selftestSamples.push({ t, markerCount: -1, screenMarkerCount: -1, pixiVisible: -1, canvasCss: null, canvasBacking: null, firstMapId: null, firstPointId: null, mapOpen: false, located: false, engineState: 'probing', collapsed: false, error });
}

function probeCanvasCss(o: SelftestProbe): { w: number; h: number } | null {
  return o.canvasCss ? { w: o.canvasCss.w, h: o.canvasCss.h } : null;
}

function probeCanvasBacking(o: SelftestProbe): { w: number; h: number; resolution: number } | null {
  if (!o.canvasBacking) return null;
  return { w: o.canvasBacking.w, h: o.canvasBacking.h, resolution: o.canvasBacking.resolution };
}

function probeMissingCounts(o: SelftestProbe): boolean {
  return o.markerCount === undefined || o.screenMarkerCount === undefined || o.pixiVisible === undefined;
}

function selftestSampleFromProbe(t: number, o: SelftestProbe) {
  return {
    t,
    markerCount: o.markerCount ?? -1,
    screenMarkerCount: o.screenMarkerCount ?? -1,
    pixiVisible: o.pixiVisible ?? -1,
    canvasCss: probeCanvasCss(o),
    canvasBacking: probeCanvasBacking(o),
    firstMapId: o.firstMarker?.map_id ?? null,
    firstPointId: o.firstMarker?.point_id ?? null,
    mapOpen: Boolean(o.mapOpen),
    located: Boolean(o.located),
    engineState: String(o.engineState ?? 'unknown'),
    collapsed: Boolean(o.collapsed),
    error: null,
  };
}

function recordSelftestProbe(t: number, raw: unknown): void {
  const o = raw as SelftestProbe | null;
  if (o === null) {
    pushSelftestFailure(t, 'probe 미설치');
    S.rendererConsoleErrors.push('probe 미설치');
    return;
  }
  S.selftestSamples.push(selftestSampleFromProbe(t, o));
  if (probeMissingCounts(o)) {
    S.rendererConsoleErrors.push('probe 미완성(missing screen/pixi fields)');
  }
}

async function runSelftestSample(startedAt: number): Promise<void> {
  const t = Date.now() - startedAt;
  try {
    const p = await S.overlay?.webContents
      .executeJavaScript('window.__genshinOverlayProbe ? window.__genshinOverlayProbe() : null', true);
    recordSelftestProbe(t, p);
  } catch (e) {
    pushSelftestFailure(t, String(e));
  }
}

function classifyConsoleMessage(_e: unknown, level: number | unknown, message: string): void {
  if (typeof level === 'number' && level >= 2) S.rendererConsoleErrors.push(message);
}

export function startSelftest(): void {
  if (!S.overlay) return;
  const startedAt = Date.now();
  S.overlay.webContents.on('console-message', classifyConsoleMessage);
  const sample = setInterval(() => { void runSelftestSample(startedAt); }, 400);
  setTimeout(() => { clearInterval(sample); finishSelftest(); }, 78000);
}
