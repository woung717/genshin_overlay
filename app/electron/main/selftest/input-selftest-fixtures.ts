// 입력 셀프테스트 시작 준비: 마커/타깃 대기와 시각 fixture 검증.
import type { LocationMessage } from '../../data/protocol/protocol';
import { markerMetrics } from '../../map/marker-sizing';
import { markerAnchorDy } from '../../map/marker-anchor';
import { app } from 'electron';
import { readProbe, sleep } from '../overlay/probe';
import { handleLocation } from '../runtime/calibration/location-apply';
import { readOverlayScript, pushInputCheck } from './input-selftest-support';
import type { Probe } from '../../main-types';
import { S } from '../../main-state';
import { panelPreferences } from '../panel/panel-preferences';

const ZOOM_POSES: Array<[number, number]> = [[.75, 1], [1, 4 / 3], [1.5, 36 / 25], [.75, 1]];

async function waitForVisibleMarkers(startedAt: number, ms = 60000): Promise<boolean> {
  while (Date.now() - startedAt < ms) {
    const p = await readProbe();
    if (p && (p.screenMarkerCount ?? 0) > 0 && Boolean(p.located)) return true;
    await sleep(400);
  }
  return false;
}

async function waitForInputTargets(startedAt: number): Promise<boolean> {
  // inputTargets가 메인에 등록되기 전까지(오버레이 publish ~1초) 기다린다.
  while (Date.now() - startedAt < S.SELFTEST_TIMEOUT_MS) {
    if (S.inputTargets.length > 0) return true;
    await sleep(200);
  }
  return false;
}

interface InputSelftestReady { markers: boolean; targets: boolean }

export async function waitForInputSelftestReady(startedAt: number): Promise<InputSelftestReady> {
  const markers = await waitForVisibleMarkers(startedAt);
  pushInputCheck('markers_visible_before_input', Boolean(markers), 'fixture 진행 후 첫 화면안 마커 확인');
  const targets = await waitForInputTargets(startedAt);
  pushInputCheck('targets_registered', Boolean(targets), `inputTargets=${S.inputTargets.length}`);
  return { markers, targets };
}

interface IconEvidence { icons: number; opacity: number }
interface RenderedMarker { diameter: number; iconExtent: number; hit: number }
interface MarkerMetricsExpectation { radius: number; hitHalf: number }
interface ZoomPoseEvidence { factor: number; diameter: number | null; iconExtent: number | null; hit: number | null; pass: boolean }

async function readIconEvidence(): Promise<IconEvidence | null> {
  const result = await readOverlayScript(`({icons:window.__pixi_state?.().iconSprites??0,opacity:Number(getComputedStyle(document.querySelector('[data-overlay-root]')).opacity)})`);
  return result as IconEvidence | null;
}

async function verifyBundledIconsOverlay(): Promise<void> {
  let iconEvidence: IconEvidence | null = null;
  const iconDeadline = Date.now() + S.ICON_CHECK_TIMEOUT_MS;
  do {
    iconEvidence = await readIconEvidence();
    if (iconEvidence && iconEvidence.icons > 0) break;
    await sleep(100);
  } while (Date.now() < iconDeadline);
  pushInputCheck('bundledIconsAndTranslucentOverlay', Boolean(iconEvidence && iconEvidence.icons > 0 && iconEvidence.opacity === .88), JSON.stringify(iconEvidence));
}

async function readRenderedMarker(): Promise<RenderedMarker | null> {
  const result = await readOverlayScript(`({diameter:window.__pixi_state?.().markerDiameter??0,iconExtent:window.__pixi_state?.().iconExtent??0,hit:window.__genshinOverlayProbe?.()?.firstDomMarker?.w??0})`);
  return result as RenderedMarker | null;
}

function renderedMarkerMatches(rendered: RenderedMarker, expected: MarkerMetricsExpectation): boolean {
  return Math.abs(rendered.diameter - expected.radius * 2) < .02
    && Math.abs(rendered.iconExtent - expected.radius * 1.65) < .02
    && rendered.hit === expected.hitHalf * 2;
}

function zoomedPoseAffine(a: LocationMessage['affine'], factor: number): LocationMessage['affine'] {
  const affine = [...a] as LocationMessage['affine'];
  const cx = S.gameContent.width * S.gameScale.x / 2;
  const cy = S.gameContent.height * S.gameScale.y / 2;
  for (const i of [0, 1, 3, 4]) affine[i] /= factor;
  affine[2] += (a[0] * cx + a[1] * cy) * (1 - 1 / factor);
  affine[5] += (a[3] * cx + a[4] * cy) * (1 - 1 / factor);
  return affine;
}

async function waitForRenderedMarker(expected: MarkerMetricsExpectation): Promise<RenderedMarker | null> {
  let rendered: RenderedMarker | null = null;
  const deadline = Date.now() + S.MARKER_SIZE_TIMEOUT_MS;
  do {
    rendered = await readRenderedMarker();
    if (rendered && renderedMarkerMatches(rendered, expected)) break;
    await sleep(50);
  } while (Date.now() < deadline);
  return rendered;
}

async function verifyOneZoomPose(originalPose: LocationMessage, factor: number, expectedScale: number, manualScale: number): Promise<ZoomPoseEvidence> {
  const a = originalPose.affine;
  const affine = zoomedPoseAffine(a, factor);
  handleLocation({ ...originalPose, zoom: originalPose.zoom * factor, affine });
  const expected = markerMetrics(manualScale, expectedScale);
  const rendered = await waitForRenderedMarker(expected);
  const pass = Boolean(rendered && renderedMarkerMatches(rendered, expected));
  return { factor, diameter: rendered?.diameter ?? null, iconExtent: rendered?.iconExtent ?? null, hit: rendered?.hit ?? null, pass };
}

async function verifyZoomPoses(): Promise<void> {
  // Replay zoom poses through the real main → store → Pixi/DOM path. No game input.
  const originalPose = S.latestLocation;
  const zoomEvidence: ZoomPoseEvidence[] = [];
  if (originalPose) {
    const manual = panelPreferences().markerSize;
    try {
      for (const [factor, expectedScale] of ZOOM_POSES) {
        zoomEvidence.push(await verifyOneZoomPose(originalPose, factor, expectedScale, manual));
      }
    } finally {
      handleLocation(originalPose);
      await sleep(150);
    }
  }
  pushInputCheck('zoomScalesIconsAndHitTargets', zoomEvidence.length === ZOOM_POSES.length && zoomEvidence.every((e) => e.pass), JSON.stringify(zoomEvidence));
}

async function verifyIncidentalActivation(): Promise<void> {
  // Exercise the actual app activation listener, without activating an OS app.
  S.mainWin?.hide();
  app.emit('activate');
  await sleep(200);
  pushInputCheck('incidentalActivationDoesNotRaiseSettings', Boolean(S.mainWin) && !S.mainWin?.isVisible(), '합성 activate 이벤트 중 캡처 활성: 설정 창 비표시 유지');
}

async function collapsePanelForSelftest(): Promise<boolean> {
  // 패널이 확장되면 fixture 지도의 우측 절반이 패널 뒤로 가려져 claim 가능한 마커가 0일 수 있다.
  // 실제 panel:collapse IPC로 접어 가림을 최소화하고(26px 탭만 남음), 모든 시나리오 끝에 복원한다.
  // 이 접기/펼치기 자체가 가림 충돌 상황을 만드는 유일한 현실적 조작이며 입력 정책 검증 대상이다.
  await readOverlayScript(`window.genshinOverlay ? window.genshinOverlay.invoke('panel:collapse', true) : null`);
  let collapsedReady = false;
  for (let i = 0; i < 30 && !collapsedReady; i++) {
    const p = await readProbe();
    collapsedReady = (p?.publishedStats?.markerKeys ?? 0) > 0 && Boolean(p?.collapsed);
    if (!collapsedReady) await sleep(250);
  }
  pushInputCheck('panelCollapsedForClaimableTargets', collapsedReady, collapsedReady ? 'panel:collapse IPC로 접음 — 뒤 가림 최소화(등록 마커>0)' : '패널 접힘 후에도 등록 마커 0');
  return collapsedReady;
}

interface MarkerGeometry { dom: NonNullable<Probe['firstDomMarker']> | null; marker: Probe['markerAtFirstDom'] | null; size: number; zoom: number; counts: Probe | null }

function sameGeometrySnapshot(d: NonNullable<Probe['firstDomMarker']>, m: NonNullable<Probe['markerAtFirstDom']>, geo: MarkerGeometry): boolean {
  if (d.w !== (geo.dom?.w ?? -1)) return false;
  if (Math.abs(m.x - (geo.marker?.x ?? 1e9)) >= 0.5) return false;
  return Math.abs(m.y - (geo.marker?.y ?? 1e9)) < 0.5;
}

function storeGeometrySnapshot(target: MarkerGeometry, g: Probe | null): void {
  target.dom = g?.firstDomMarker ?? null;
  target.marker = g?.markerAtFirstDom ?? null;
  target.size = (g as { markerSize?: number } | null)?.markerSize ?? 1;
  target.zoom = g?.markerZoomScale ?? 1;
}

async function collectMarkerGeometry(): Promise<MarkerGeometry> {
  const geo: MarkerGeometry = { dom: null, marker: null, size: 1, zoom: 1, counts: null };
  for (let i = 0; i < 40; i++) {
    const g = await readProbe();
    geo.counts = g;
    const d = g?.firstDomMarker ?? null;
    const m = g?.markerAtFirstDom ?? null;
    if (d && m && sameGeometrySnapshot(d, m, geo)) {
      storeGeometrySnapshot(geo, g);
      break;
    }
    storeGeometrySnapshot(geo, g);
    await sleep(250);
  }
  return geo;
}

function hitRectMatchesGeometry(geo: MarkerGeometry): boolean {
  if (!geo.dom || !geo.marker) return false;
  const metrics = markerMetrics(geo.size, geo.zoom);
  const anchorDy = markerAnchorDy(geo.marker.label_id ?? 0, false, metrics.radius);
  const centerX = geo.dom.x + geo.dom.w / 2;
  const centerY = geo.dom.y + geo.dom.h / 2;
  if (Math.abs(centerX - geo.marker.x) > 2) return false;
  if (Math.abs(centerY - (geo.marker.y + anchorDy)) > 2) return false;
  return geo.dom.w === metrics.hitHalf * 2 && geo.dom.h === metrics.hitHalf * 2;
}

function geometryDomDetail(geo: MarkerGeometry, expectedHalf: number): string {
  const domText = geo.dom ? `${Math.round(geo.dom.x)},${Math.round(geo.dom.y)},${Math.round(geo.dom.w)}×${Math.round(geo.dom.h)}` : 'none';
  const mx = geo.marker ? Math.round(geo.marker.x) : 'n/a';
  const my = geo.marker ? Math.round(geo.marker.y) : 'n/a';
  const dy = geo.marker ? markerAnchorDy(geo.marker.label_id ?? 0, false, markerMetrics(geo.size, geo.zoom).radius) : 0;
  return `geom(${domText}) marker(${mx},${my}${dy ? `,dy=${dy}` : ''}) expectedSize=${expectedHalf * 2}`;
}

function screenVisibleOnlyRegisteredOk(counts: Probe | null): boolean {
  const stats = counts?.publishedStats;
  if (!stats || !stats.ok) return false;
  const markerKeys = stats.markerKeys ?? -1;
  return markerKeys > 0 && markerKeys <= (counts?.markerCount ?? -2);
}

function screenVisibleOnlyRegisteredDetail(counts: Probe | null): string {
  const stats = counts?.publishedStats;
  return `등록 마커=${stats?.markerKeys} store=${counts?.markerCount} 가림=${stats?.occludedMarkers} 화면밖=${stats?.offscreenMarkers} 스크롤절단=${stats?.scrollClippedTargets}(표시 마커 키만 등록)`;
}

async function verifyMarkerGeometry(): Promise<Probe | null> {
  // 히트 rect geometry 일치: DOM hit rect(point_id 식별)와 동일 마커의 store 좌표·표시 크기가 일치해야 한다.
  // fixture 추적 중 위치 갱신이 계속되므로, rect/store가 충분히 안정된 순간에 비교한다.
  const geo = await collectMarkerGeometry();
  const expectedHalf = markerMetrics(geo.size, geo.zoom).hitHalf;
  pushInputCheck('hitRectMatchesMarkerGeometry', hitRectMatchesGeometry(geo), geometryDomDetail(geo, expectedHalf));
  pushInputCheck('screenVisibleOnlyRegistered', screenVisibleOnlyRegisteredOk(geo.counts), screenVisibleOnlyRegisteredDetail(geo.counts));
  return geo.counts;
}

export async function prepareInputFixtures(): Promise<boolean> {
  await verifyBundledIconsOverlay();
  await verifyZoomPoses();
  await verifyIncidentalActivation();
  const collapsedReady = await collapsePanelForSelftest();
  if (!collapsedReady) return false;
  await verifyMarkerGeometry();
  const firstRect = S.inputTargets[0];
  // fake cursor를 첫 조작 target rect 중앙으로 두고 이후 updateInput의 수신 전환을 검증한다.
  S.fakeCursor = { x: Math.round(firstRect.x + firstRect.width / 2), y: Math.round(firstRect.y + firstRect.height / 2) };
  return true;
}

