// 미니맵 앵커/추적 계산(순수 함수, 테스트 대상).
//
// 큰 지도 화면에서 플레이어 마커를 찾아 앵커를 잡고, 미니맵 영상의 이동량
// (dx·dy, 캡처 px)을 누적해 플레이어 위치를 갱신한다. 큰 지도를 닫을 때는
// 엔진이 큰 지도 프레임과 미니맵 지형을 비교해 배율과 기준을 자동 보정한다.
// scale은 atlas px / 캡처 px이다.
import type { Affine6, Scale } from './projection';

export interface MinimapCircle {
  x: number;
  y: number;
  radius: number;
}

export interface MinimapAnchor {
  mapId: number;
  /** 큰 지도에서 확인한 현재 층. null/undefined = 지상. */
  floor?: number | null;
  x: number;
  y: number;
}

export interface MinimapTrack {
  /** 미니맵 지형이 화면에서 움직인 누적량(캡처 px). */
  dx: number;
  dy: number;
}

export interface MinimapPose {
  mapId: number;
  /** 큰 지도에서 확인한 층. null = 지상. */
  floor: number | null;
  /** atlas 좌표계의 플레이어 위치. */
  player: { x: number; y: number };
  /** atlas px / 캡처 px. */
  scale: number;
  /** 캡처 → atlas affine(큰 지도 인식 affine과 같은 방향). */
  affine: Affine6;
  circle: MinimapCircle;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * 저장 배율의 기준 캡처 폭. atlas px / 캡처 px는 캡처 해상도에 반비례하므로
 * (캡처 폭이 2배가 되면 배율은 절반) 지도별 배율을 이 폭 기준으로 정규화해
 * 저장한다. 1920px 시절 값과도 그대로 호환된다.
 */
export const MINIMAP_SCALE_REFERENCE_WIDTH = 1920;

/** 현재 캡처 폭의 atlas px/px를 1920px 기준 저장값으로 변환. */
export function minimapScaleToReference(scale: number, captureWidth: number): number | null {
  if (!finite(scale) || scale <= 0 || !finite(captureWidth) || captureWidth <= 0) return null;
  return scale * captureWidth / MINIMAP_SCALE_REFERENCE_WIDTH;
}

/** 1920px 기준 저장값을 현재 캡처 폭의 atlas px/px로 변환. */
export function minimapScaleFromReference(scale: number, captureWidth: number): number | null {
  if (!finite(scale) || scale <= 0 || !finite(captureWidth) || captureWidth <= 0) return null;
  return scale * MINIMAP_SCALE_REFERENCE_WIDTH / captureWidth;
}

/**
 * 캡처 폭이 바뀌면 누적 이동량(캡처 px)도 같은 비율로 환산해야 한다.
 * 플레이어의 atlas 위치는 불변이므로 새 추적값 = 기존 추적값 × 새 폭/옛 폭.
 */
export function rescaleMinimapTrack(track: MinimapTrack, fromWidth: number, toWidth: number): MinimapTrack | null {
  if (!finite(track.dx) || !finite(track.dy) || !finite(fromWidth) || !finite(toWidth) ||
      fromWidth <= 0 || toWidth <= 0) return null;
  const ratio = toWidth / fromWidth;
  return { dx: track.dx * ratio, dy: track.dy * ratio };
}

/** 미니맵 원은 16:9 폭 비율로 정의되므로 캡처 폭 변경 시 같은 비율로 환산한다. */
export function rescaleMinimapCircle(circle: MinimapCircle, fromWidth: number, toWidth: number): MinimapCircle | null {
  if (!finite(circle.x) || !finite(circle.y) || !finite(circle.radius) ||
      !finite(fromWidth) || !finite(toWidth) || fromWidth <= 0 || toWidth <= 0) return null;
  const ratio = toWidth / fromWidth;
  return { x: circle.x * ratio, y: circle.y * ratio, radius: circle.radius * ratio };
}

/**
 * 미니맵 배율을 저장할 키. 지상은 지도 ID, 지하층은 지도 ID:층으로 분리한다.
 * 같은 지도라도 층 지도 텍스처의 atlas 축척이 달라 미니맵 배율이 다를 수 있다.
 */
export function minimapScaleKey(mapId: number, floor: number | null | undefined): string {
  return floor !== null && floor !== undefined && Number.isSafeInteger(floor) && floor > 0
    ? `${mapId}:${floor}`
    : String(mapId);
}

/**
 * 저장된 미니맵 배율을 찾는다. 층별 값이 있으면 그 값을, 없으면 같은 지도의
 * 지상 값을 쓴다(기존 scaleByMap 저장값과의 호환).
 */
export function minimapStoredScale(
  scaleByMap: Readonly<Record<string, number>>,
  mapId: number,
  floor: number | null | undefined,
): number | null {
  const keys = floor !== null && floor !== undefined && Number.isSafeInteger(floor) && floor > 0
    ? [minimapScaleKey(mapId, floor), String(mapId)]
    : [String(mapId)];
  for (const key of keys) {
    const value = scaleByMap[key];
    if (finite(value) && value > 0) return value;
  }
  return null;
}

/**
 * 현재 앵커의 배율을 엔진 추적 경로 키프레임에 써도 되는지 판단한다.
 * 자동 보정/장소 캐시가 만든 배율이거나, 지도/층별 저장값이 있으면 검증된
 * 절대 배율이다. 저장값 없는 기본 1.0은 절대 배율이 아니므로 경로 저장에
 * 쓰면 잘못된 atlas 위치를 캐시에 남길 수 있다.
 */
export function minimapScaleVerified(
  source: 'player' | 'center' | 'manual' | 'auto' | 'place' | null | undefined,
  scaleByMap: Readonly<Record<string, number>>,
  mapId: number | null | undefined,
  floor: number | null | undefined,
): boolean {
  if (source === 'auto' || source === 'place') return true;
  if (mapId === null || mapId === undefined || !Number.isSafeInteger(mapId) || mapId <= 0) return false;
  return minimapStoredScale(scaleByMap, mapId, floor) !== null;
}

/**
 * 동적 보정 id가 아직 적용되지 않은 것인지 판단한다. 엔진은 미니맵 세션
 * 안에서 id를 단조 증가시키므로, 세션이 같으면 더 큰 id만 받는다. 새 세션은
 * id 공간이 다시 시작하므로 세션 변경 시 허용한다.
 */
export function minimapCorrectionAccepted(lastSession: number, lastId: number, session: number, id: number): boolean {
  if (!Number.isSafeInteger(session) || session < 0) return false;
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (!Number.isSafeInteger(lastSession) || lastSession < 0) return true;
  return session !== lastSession || id > lastId;
}

/**
 * 엔진 주기 체커가 보낸 배율·위치 보정을 현재 앵커에 적용한다.
 *
 * 현재 모델 player = anchor - track·scale 이므로:
 *   p_ref = anchor - referenceTrack·s_ref      (참조 프레임의 플레이어)
 *   s_new = s_ref / scaleFactor                (현재 배율)
 *   p_new = p_ref - s_new·centerShift          (현재 프레임의 플레이어)
 * 이 된다. 보정 직후 track은 0부터 새로 누적되고 anchor = p_new가 된다.
 *
 * centerShift는 현재 프레임의 캡처 px, scaleFactor는 R→C 지형 확대율이다.
 * scaleFactor/centerShift가 비정상이면 null을 돌려 호출부가 무시하게 한다.
 */
export function minimapCorrectionPose(
  anchor: MinimapAnchor,
  referenceTrack: MinimapTrack,
  scale: number,
  correction: { scaleFactor: number; centerShift: readonly [number, number]; maxCenterShift?: number },
): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null {
  if (!Number.isSafeInteger(anchor.mapId) || anchor.mapId <= 0) return null;
  if (!finite(anchor.x) || !finite(anchor.y)) return null;
  if (!finite(referenceTrack.dx) || !finite(referenceTrack.dy)) return null;
  if (!finite(scale) || scale <= 0) return null;
  const z = correction.scaleFactor;
  const [sx, sy] = correction.centerShift;
  if (!finite(z) || z < .25 || z > 4) return null;
  if (!finite(sx) || !finite(sy)) return null;
  const shift = Math.hypot(sx, sy);
  if (correction.maxCenterShift !== undefined && (!finite(correction.maxCenterShift) || shift > correction.maxCenterShift)) return null;
  const sNew = scale / z;
  if (!finite(sNew) || sNew < .1 || sNew > 8) return null;
  const px = anchor.x - referenceTrack.dx * scale;
  const py = anchor.y - referenceTrack.dy * scale;
  const nx = px - sx * sNew;
  const ny = py - sy * sNew;
  if (!finite(nx) || !finite(ny)) return null;
  return {
    anchor: { mapId: anchor.mapId, floor: anchor.floor ?? null, x: nx, y: ny },
    track: { dx: 0, dy: 0 },
    scale: sNew,
  };
}

/**
 * 지도 닫힘 직후 엔진이 지도 열기 직전 미니맵 지형과 첫 월드 프레임을
 * 비교한 결과. 같은 지형이면 centerShift(캡처 px)만큼 플레이어가 움직였고,
 * 다른 지형이면 텔레포트로 보고 앵커를 버린다.
 */
export interface MinimapCloseVerification {
  ok: boolean | null;
  method?: 'sift' | 'orb' | 'ncc' | 'phase' | 'none';
  scaleFactor?: number;
  centerShift?: readonly [number, number];
  inliers?: number;
  score?: number;
  reason?: string;
}

/**
 * 지도 닫힘 확인 결과를 앵커에 적용한다. 기준점은 지도가 닫힌 순간의
 * 앵커·추적값이므로, 그 사이 앱이 세션을 재기준화했는지와 무관하다.
 */
export function minimapCloseVerificationPose(
  anchor: MinimapAnchor,
  track: MinimapTrack,
  scale: number,
  verification: MinimapCloseVerification,
  maxCenterShift?: number,
): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null {
  if (verification.ok !== true) return null;
  const z = verification.scaleFactor;
  const shift = verification.centerShift;
  if (!finite(z) || z <= 0 || !shift || shift.length !== 2 || !finite(shift[0]) || !finite(shift[1])) return null;
  const factor = snapMinimapScaleFactor(z);
  if (factor === null) return null;
  return minimapCorrectionPose(anchor, track, scale, {
    scaleFactor: factor,
    centerShift: shift,
    maxCenterShift,
  });
}

/** 장소 캐시가 복원한 미니맵 앵커 후보(프로토콜 snake_case의 앱 내부 표현). */
export interface MinimapPlace {
  cacheId: string;
  session: number;
  mapId: number;
  floor: number | null;
  /** 미니맵 크롭 중심의 atlas 좌표. */
  x: number;
  y: number;
  /** atlas px / 현재 capture px. */
  scale: number;
  capturedAt?: number;
}

/** 장소 캐시 후보를 적용할지 판단하는 현재 앱 상태. */
export interface MinimapPlaceContext {
  mapOpen: boolean;
  closeVerifyPending: boolean;
  anchorSource: 'player' | 'center' | 'manual' | 'auto' | 'place' | null;
  anchor: MinimapAnchor | null;
  lost: boolean;
  session: number;
  placeSession: number;
  capturedAt?: number;
  now: number;
  maxAgeMs?: number;
}

/** 장소 캐시 후보를 앵커·추적으로 변환한다. 값이 비정상이면 null. */
export function minimapPlacePose(place: MinimapPlace): { anchor: MinimapAnchor; track: MinimapTrack; scale: number } | null {
  if (!place || typeof place.cacheId !== 'string' || place.cacheId.length === 0) return null;
  if (!Number.isSafeInteger(place.session) || place.session < 0) return null;
  if (!Number.isSafeInteger(place.mapId) || place.mapId <= 0) return null;
  if (place.floor !== null && (!Number.isSafeInteger(place.floor) || place.floor <= 0)) return null;
  if (!finite(place.x) || !finite(place.y)) return null;
  if (!finite(place.scale) || place.scale < .1 || place.scale > 8) return null;
  return {
    anchor: { mapId: place.mapId, floor: place.floor, x: place.x, y: place.y },
    track: { dx: 0, dy: 0 },
    scale: place.scale,
  };
}

/**
 * 장소 캐시 적용 규칙. 닫힘 검증/자동 보정이 우선이고, 정상 추적 중인
 * 앵커나 수동 앵커는 절대 덮지 않는다. 세션이 다르거나 오래된 후보도 버린다.
 */
export function minimapPlaceAccepted(place: MinimapPlace, context: MinimapPlaceContext): boolean {
  if (!minimapPlacePose(place)) return false;
  if (context.mapOpen || context.closeVerifyPending) return false;
  if (context.anchorSource === 'manual') return false;
  if (context.session !== context.placeSession) return false;
  // lost 상태에서 앵커가 이미 지워졌더라도 유효 앵커가 남아 있으면 덮지 않는다.
  if (context.anchor !== null && !context.lost) return false;
  if (context.capturedAt !== undefined) {
    if (!finite(context.capturedAt) || !finite(context.now)) return false;
    const maxAge = finite(context.maxAgeMs) && context.maxAgeMs! >= 0 ? context.maxAgeMs! : 2000;
    if (context.now - context.capturedAt > maxAge) return false;
    // 시계가 뒤로 간 상태의 미래 프레임도 신뢰하지 않는다.
    if (context.capturedAt - context.now > 1000) return false;
  }
  return true;
}

/** 미니맵 배율 레벨로 인정하는 확대 비율(1×/2×/3× 및 축소). */
export const MINIMAP_SCALE_FACTORS = [1, 2, 3, 1 / 2, 1 / 3] as const;
/** 관측 배율을 1×/2×/3× 레벨로 스냅할 때 허용하는 상대 오차. */
export const MINIMAP_SCALE_SNAP_TOLERANCE = .03;

/**
 * 체커가 측정한 배율 변화율 z를 관측 레벨(1, 2, 3, 1/2, 1/3)로 스냅한다.
 * 레벨 근처가 아니면 측정값을 그대로 돌려준다. 잘못된 값은 null.
 *
 * 앱은 `s_new = s_ref / snapMinimapScaleFactor(z)`로 배율 사다리를 유지한다.
 * s_ref가 이미 관측 레벨이면 s_ref/n도 같은 사다리의 레벨이 된다.
 */
export function snapMinimapScaleFactor(scaleFactor: number, tolerance = MINIMAP_SCALE_SNAP_TOLERANCE): number | null {
  if (!finite(scaleFactor) || scaleFactor <= 0) return null;
  if (!finite(tolerance) || tolerance < 0) return null;
  for (const level of MINIMAP_SCALE_FACTORS) {
    if (Math.abs(scaleFactor - level) <= level * tolerance) return level;
  }
  return scaleFactor;
}

/**
 * 절대 배율을 기준 배율(referenceScale, 보통 1× 값)의 1/n 레벨로 스냅한다.
 * 기준 배율을 모르면 입력을 그대로 돌려준다.
 */
export function snapMinimapScaleLevel(scale: number, referenceScale: number | null | undefined, tolerance = MINIMAP_SCALE_SNAP_TOLERANCE): number | null {
  if (!finite(scale) || scale <= 0) return null;
  if (!finite(referenceScale) || referenceScale <= 0) return scale;
  if (!finite(tolerance) || tolerance < 0) return null;
  for (const divisor of [1, 2, 3] as const) {
    const level = referenceScale / divisor;
    if (Math.abs(scale - level) <= level * tolerance) return level;
  }
  return scale;
}

/**
 * 큰 지도에서 확인한 플레이어 위치를 보존한 채 배율만 바꿀 때 쓰는 앵커.
 * player/수동 기준처럼 위치 자체가 이미 정확한 소스에서 사용한다.
 */
export function anchorWithMinimapScale(
  anchor: MinimapAnchor,
  track: MinimapTrack,
  oldScale: number,
  newScale: number,
): MinimapAnchor | null {
  const player = playerFromMinimapTrack(anchor, track, oldScale);
  if (!player || !finite(newScale) || newScale <= 0) return null;
  return { mapId: anchor.mapId, floor: anchor.floor ?? null, x: player.x, y: player.y };
}

/**
 * 미니맵 지형이 (dx,dy)만큼 움직였다면 플레이어는 그 반대 방향으로 이동했다.
 * 예: 지형이 왼쪽(-dx)으로 흐르면 플레이어는 오른쪽(+atlas)으로 간다.
 */
export function playerFromMinimapTrack(anchor: MinimapAnchor, track: MinimapTrack, scale: number): { x: number; y: number } | null {
  if (!finite(anchor.x) || !finite(anchor.y) || !finite(track.dx) || !finite(track.dy) || !finite(scale) || scale <= 0) return null;
  return { x: anchor.x - track.dx * scale, y: anchor.y - track.dy * scale };
}

/**
 * 엔진이 추적 세션을 새로 시작해 dx·dy가 0부터 다시 누적될 때, 지금 보이는
 * 플레이어 위치가 그대로 유지되도록 앵커를 이동한다.
 */
export function rebaseMinimapAnchor(anchor: MinimapAnchor, track: MinimapTrack, scale: number): MinimapAnchor | null {
  const player = playerFromMinimapTrack(anchor, track, scale);
  return player ? { mapId: anchor.mapId, floor: anchor.floor ?? null, x: player.x, y: player.y } : null;
}

/**
 * 큰 지도 자동 보정이 측정한 현재 플레이어와 앱의 LK 기준 플레이어 중
 * 현재 위치로 쓸 값을 고른다.
 *
 * 플레이어/수동 앵커는 지도가 열린 순간에는 정확하지만, 지도를 닫은 뒤 첫
 * 미니맵 프레임까지의 이동은 LK가 담지 못한다(세션 리셋). 보정의 delta는
 * 측정 중심과 예상 플레이어의 차이이므로, 노이즈보다 크면 측정 중심이
 * 현재 위치다. 작으면 정확한 기존 앵커를 유지해 SIFT 중심 흔들림을 막는다.
 */
export function calibrationPlayer(
  currentPlayer: { x: number; y: number } | null,
  measuredPlayer: { x: number; y: number } | null,
  delta: number | null,
  preserveDelta = 3,
): { x: number; y: number } | null {
  if (!measuredPlayer || !finite(measuredPlayer.x) || !finite(measuredPlayer.y)) return null;
  if (!currentPlayer || !finite(currentPlayer.x) || !finite(currentPlayer.y)) return measuredPlayer;
  if (delta === null || !Number.isFinite(delta)) return currentPlayer;
  if (!finite(preserveDelta) || preserveDelta < 0) return measuredPlayer;
  return delta <= preserveDelta ? currentPlayer : measuredPlayer;
}

/**
 * 큰 지도 화면 중심에서 계산한 새 기준이 현재 추적 중인 플레이어 위치와
 * 충분히 가까운지 판단한다. 지도가 플레이어 중심으로 열리지 않았거나
 * (패널·이동 후 재개방) 플레이어 마커 검출이 실패하면 화면 중심은 실제
 * 플레이어가 아닐 수 있다. 이미 검증된 기준(player/자동 보정/수동)이 있으면
 * 멀리 떨어진 중심값으로 덮어쓰지 않는다.
 */
export function centerAnchorAgrees(
  currentPlayer: { x: number; y: number } | null,
  center: { x: number; y: number },
  maxDistance: number,
): boolean {
  if (!currentPlayer) return true;
  if (!finite(currentPlayer.x) || !finite(currentPlayer.y) || !finite(center.x) || !finite(center.y)) return false;
  if (!finite(maxDistance) || maxDistance < 0) return false;
  return Math.hypot(center.x - currentPlayer.x, center.y - currentPlayer.y) <= maxDistance;
}

/**
 * 자동 보정이 알아낸 현재 미니맵 프레임의 플레이어 atlas 위치를, 현재 누적
 * 이동량과 함께 앵커로 되돌린다. pose.player = anchor - track·scale이므로
 * anchor = calibratedPlayer + track·scale이면 보정 직후 위치가 유지된다.
 */
export function anchorFromMinimapCalibration(
  mapId: number,
  calibratedPlayer: { x: number; y: number },
  track: MinimapTrack,
  scale: number,
): MinimapAnchor | null {
  if (!Number.isSafeInteger(mapId) || mapId <= 0) return null;
  if (!finite(calibratedPlayer.x) || !finite(calibratedPlayer.y) || !finite(track.dx) || !finite(track.dy) || !finite(scale) || scale <= 0) return null;
  return { mapId, x: calibratedPlayer.x + track.dx * scale, y: calibratedPlayer.y + track.dy * scale };
}

/**
 * 미니맵 마커 레이어를 originPlayer 기준으로 투영해 둔 뒤, 현재 플레이어에
 * 맞추기 위해 더해야 하는 오버레이 DIP 평행 이동량.
 *
 * 화면 좌표 = (marker - player)/scale + circle 이므로 두 플레이어의 차이는
 *   shift = (originPlayer - player) / scale / gameScale
 * 이다. 미니맵은 북쪽 고정·등방 배율이라 마커마다 계산할 필요가 없다.
 */
export function minimapMarkerShift(
  originPlayer: { x: number; y: number },
  currentPlayer: { x: number; y: number },
  scale: number,
  gameScale: Scale,
): { x: number; y: number } | null {
  if (!finite(originPlayer.x) || !finite(originPlayer.y) || !finite(currentPlayer.x) || !finite(currentPlayer.y)) return null;
  if (!finite(scale) || scale <= 0 || !finite(gameScale.x) || !finite(gameScale.y) || gameScale.x <= 0 || gameScale.y <= 0) return null;
  return {
    x: (originPlayer.x - currentPlayer.x) / scale / gameScale.x,
    y: (originPlayer.y - currentPlayer.y) / scale / gameScale.y,
  };
}

/**
 * 캡처 → atlas affine. 큰 지도 인식 affine과 같은 방향이어야 projectMarkerDip이
 * atlas 마커를 올바른 캡처 위치로 역투영한다. 플레이어 atlas 점은 미니맵 원의
 * 중심으로 간다: capture = (atlas - player)/scale + circle.
 */
export function minimapAffine(player: { x: number; y: number }, scale: number, circle: MinimapCircle): Affine6 | null {
  if (!finite(player.x) || !finite(player.y) || !finite(scale) || scale <= 0 || !finite(circle.x) || !finite(circle.y) || !finite(circle.radius) || circle.radius <= 0) return null;
  const s = scale; // atlas px / 캡처 px
  return [s, 0, player.x - circle.x * s, 0, s, player.y - circle.y * s];
}

/** 캡처 px 원을 오버레이 DIP 원으로 변환. */
export function minimapCircleToDip(circle: MinimapCircle | null | undefined, gameScale: Scale): MinimapCircle | null {
  if (!circle || !finite(circle.x) || !finite(circle.y) || !finite(circle.radius) || circle.radius <= 0) return null;
  if (!finite(gameScale.x) || !finite(gameScale.y) || gameScale.x <= 0 || gameScale.y <= 0) return null;
  return { x: circle.x / gameScale.x, y: circle.y / gameScale.y, radius: circle.radius / gameScale.x };
}

/** 아이콘 전체가 미니맵 원 안에 들어오는지(가장자리 잘림 방지). */
export function insideMinimapCircle(point: { x: number; y: number }, circle: MinimapCircle, half: number): boolean {
  if (!finite(point.x) || !finite(point.y) || !finite(circle.x) || !finite(circle.y) || !finite(circle.radius) || !finite(half)) return false;
  const limit = Math.max(0, circle.radius - Math.max(0, half) - 1);
  return Math.hypot(point.x - circle.x, point.y - circle.y) <= limit;
}

/** 앵커·추적·보정값·원을 한 번에 검증해 최종 포즈를 만든다. */
export function minimapPose(anchor: MinimapAnchor, track: MinimapTrack, scale: number, circle: MinimapCircle): MinimapPose | null {
  const player = playerFromMinimapTrack(anchor, track, scale);
  if (!player) return null;
  const affine = minimapAffine(player, scale, circle);
  if (!affine) return null;
  return { mapId: anchor.mapId, floor: anchor.floor ?? null, player, scale, affine, circle };
}
