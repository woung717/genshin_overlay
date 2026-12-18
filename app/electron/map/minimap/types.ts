// 미니맵 앵커/추적/장소 복원 순수 타입.
import type { Affine6 } from '../projection';

export const MINIMAP_ANCHOR_SOURCES = ['player', 'center', 'manual', 'auto', 'place'] as const;
export type MinimapAnchorSourceValue = typeof MINIMAP_ANCHOR_SOURCES[number];
export type MinimapAnchorSource = MinimapAnchorSourceValue | null;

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

/**
 * 지도 닫힘 직후 엔진이 지도 열기 직전 미니맵 지형과 첫 월드 프레임을
 * 비교한 결과. 같은 지형이면 centerShift(캡처 px)만큼 플레이어가 움직였고,
 * 다른 지형이면 텔레포트로 보고 앵커를 버린다.
 */
export interface MinimapCloseVerification {
  ok: boolean | null;
  method?: import('../../data/protocol/protocol-messages').MinimapCloseVerificationMethod;
  scaleFactor?: number;
  centerShift?: readonly [number, number];
  inliers?: number;
  score?: number;
  reason?: string;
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
  anchorSource: MinimapAnchorSource;
  anchor: MinimapAnchor | null;
  lost: boolean;
  session: number;
  placeSession: number;
  capturedAt?: number;
  now: number;
  maxAgeMs?: number;
}
