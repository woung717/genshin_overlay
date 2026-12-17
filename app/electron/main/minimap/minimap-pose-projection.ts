// 미니맵/atlas 좌표 변환과 현재 추적 포즈 계산.
import { minimapPose } from '../../map/minimap/pose';
import { minimapStoredScale, minimapScaleFromReference } from '../../map/minimap/scale';
import { viewBBox } from '../../map/projection';
import { minimapDataActive, minimapSettings } from './minimap-runtime-state';
import type { MarkerPose } from '../../main-types';
import { S } from '../../main-state';

function mapMarkerPose(): MarkerPose | null {
  if (!(S.mapOpen && S.latestLocation && S.mapLocated && S.currentMapId !== null)) return null;
  const loc = S.latestLocation;
  const player = (loc.player ? capturePointAtlas(loc.affine, loc.player.x, loc.player.y) : null) ?? captureCenterAtlas(loc.affine);
  return { mode: 'map', mapId: S.currentMapId, floor: S.lastFloor, affine: loc.affine, player: player ?? undefined };
}

function minimapMarkerPose(): MarkerPose | null {
  if (!(minimapDataActive() && S.minimapAnchor && S.minimapTrack && S.minimapCircleCapture)) return null;
  const scale = minimapScaleFor(S.minimapAnchor.mapId, S.minimapAnchor.floor);
  const pose = minimapPose(S.minimapAnchor, S.minimapTrack, scale, S.minimapCircleCapture);
  if (!pose) return null;
  return {
    mode: 'minimap',
    mapId: pose.mapId,
    floor: pose.floor,
    affine: pose.affine,
    circle: S.minimapCircleCapture,
    minimapScale: scale,
    player: pose.player,
  };
}

export function activeMarkerPose(): MarkerPose | null {
  return mapMarkerPose() ?? minimapMarkerPose();
}

export function minimapScaleFor(mapId: number | null | undefined, floor?: number | null): number {
  if (mapId === null || mapId === undefined) return 1;
  const stored = minimapStoredScale(minimapSettings().scaleByMap, mapId, floor ?? null);
  if (stored === null) return 1;
  // scaleByMap은 1920px 캡처 기준으로 저장된다. 게임 창/해상도가 달라지면
  // 현재 캡처 폭에 맞춰 환산해야 마커가 같은 지형에 투영된다.
  return minimapScaleFromReference(stored, minimapCaptureWidth()) ?? stored;
}

/** 보정 배율이 기준으로 삼는 현재 캡처(물리) 폭. */
export function minimapCaptureWidth(): number {
  if (S.lastCaptureRaster.width > 0) return S.lastCaptureRaster.width;
  // 기본 gameContent(1280×720)를 실제 캡처 폭으로 오인하지 않는다.
  if (S.gameWindowVisible || S.gameWindowReady) {
    const width = Math.round(S.gameContent.width * S.gameScale.x);
    if (Number.isFinite(width) && width > 0) return width;
  }
  return 1920;
}

/** atlas→캡처 affine에서 현재 화면 중심의 atlas 좌표를 구한다. */
export function captureCenterAtlas(affine: [number, number, number, number, number, number]): { x: number; y: number } | null {
  return capturePointAtlas(affine, S.gameContent.width * S.gameScale.x / 2, S.gameContent.height * S.gameScale.y / 2);
}

/** 캡처(px) → atlas affine으로 임의 화면 점의 atlas 좌표를 구한다. */
export function capturePointAtlas(affine: [number, number, number, number, number, number], px: number, py: number): { x: number; y: number } | null {
  if (![px, py].every(Number.isFinite)) return null;
  const [a00, a01, tx, a10, a11, ty] = affine;
  const x = a00 * px + a01 * py + tx;
  const y = a10 * px + a11 * py + ty;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function minimapBBoxForPose(pose: MarkerPose, minimapReachDip: number) {
  const scale = pose.minimapScale ?? 1;
  // 로스터 여유(DIP)를 atlas px로 환산한다. scale은 atlas/capture, gameScale은 capture/DIP.
  const reachAtlas = minimapReachDip * scale * Math.max(Math.abs(S.gameScale.x), Math.abs(S.gameScale.y));
  const radius = (pose.circle?.radius ?? 0) * scale + reachAtlas + 64;
  const px = pose.player?.x ?? 0;
  const py = pose.player?.y ?? 0;
  return { x0: px - radius, y0: py - radius, x1: px + radius, y1: py + radius };
}

export function bboxForPose(pose: MarkerPose, minimapReachDip = 0) {
  if (pose.mode === 'map') {
    return viewBBox({ width: S.gameContent.width, height: S.gameContent.height }, pose.affine, S.gameScale, 128);
  }
  return minimapBBoxForPose(pose, minimapReachDip);
}

