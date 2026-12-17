// 미니맵 앵커/배율/캐시 상태를 엔진과 동기화한다.
import type { MinimapAnchorCommand } from '../../data/protocol/protocol';
import { minimapScaleVerified } from '../../map/minimap/scale';
import { playerFromMinimapTrack } from '../../map/minimap/pose';
import { minimapSettings } from './minimap-runtime-state';
import { minimapScaleFor } from './minimap-pose-projection';
import { S } from '../../main-state';

type AnchorSettings = ReturnType<typeof minimapSettings>;

function anchorScope(hasAnchor: boolean): { mapId: number | null; floor: number | null } {
  const mapId = S.minimapAnchor?.mapId ?? S.currentMapId ?? S.manualMapId ?? null;
  const floor = hasAnchor ? (S.minimapAnchor?.floor ?? null) : (S.mapOpen ? S.lastFloor : null);
  return { mapId, floor };
}

function buildAnchorSyncSnapshot(
  source: MinimapAnchorCommand['source'] | null,
  settings: AnchorSettings,
  anchored: boolean,
  player: { x: number; y: number } | null,
  mapId: number | null,
  floor: number | null,
  scale: number | undefined,
  scaleVerified: boolean,
): Omit<MinimapAnchorCommand, 'v' | 'type'> {
  const snapshot: Omit<MinimapAnchorCommand, 'v' | 'type'> = {
    anchored,
    enabled: settings.placeCache,
    map_id: mapId,
    floor_id: floor ?? null,
  };
  if (anchored && player) {
    snapshot.x = player.x;
    snapshot.y = player.y;
    snapshot.scale = scale;
    snapshot.scale_verified = scaleVerified;
  }
  if (source) snapshot.source = source;
  return snapshot;
}

function buildMinimapAnchorSync(source: MinimapAnchorCommand['source'] | null, settings: AnchorSettings): {
  signature: string;
  snapshot: Omit<MinimapAnchorCommand, 'v' | 'type'>;
} {
  const player = minimapPlayerForSync();
  const anchored = Boolean(S.minimapAnchor && player);
  const { mapId, floor } = anchorScope(Boolean(S.minimapAnchor));
  const scale = anchored ? minimapScaleFor(mapId, floor) : undefined;
  // 자동 보정/장소 캐시 배율이거나 지도별 저장값이 있으면 엔진이 추적 경로를
  // 키프레임으로 저장해도 되는 배율이다. 저장값 없는 기본 1.0은 절대 배율이
  // 아니므로 경로 저장에 쓰지 않는다.
  const scaleVerified = anchored && minimapScaleVerified(
    S.minimapAnchorSource, settings.scaleByMap,
    S.minimapAnchor?.mapId ?? null, S.minimapAnchor?.floor ?? floor,
  );
  const signature = JSON.stringify([
    settings.placeCache, anchored, mapId, floor,
    player?.x ?? null, player?.y ?? null, scale ?? null,
    scaleVerified, source ?? null, S.minimapLost,
  ]);
  const snapshot = buildAnchorSyncSnapshot(source, settings, anchored, player, mapId, floor, scale, scaleVerified);
  return { signature, snapshot };
}

/**
 * 앵커/배율/캐시 사용 상태를 엔진에 동기화한다. Phase 1에서는 엔진이
 * anchored/enabled만 사용하지만, x/y/scale은 Phase 2의 추적 중 캐시 쓰기와
 * 앵커 ack 경로를 위해 미리 보낸다. 정상 추적 중 반복 전송은 5초로 제한한다.
 */
export function notifyEngineMinimapAnchor(
  source: MinimapAnchorCommand['source'] | null = S.minimapAnchorSource,
  force = false,
): void {
  const client = S.engineHandleRef?.client;
  if (!client || !S.persist) return;
  const settings = minimapSettings();
  const { signature, snapshot } = buildMinimapAnchorSync(source, settings);
  const now = Date.now();
  if (!force && signature === S.minimapAnchorSyncSignature && now - S.minimapAnchorSyncAt < S.MINIMAP_ANCHOR_SYNC_MIN_MS) return;
  S.minimapAnchorSyncAt = now;
  S.minimapAnchorSyncSignature = signature;
  client.setMinimapAnchor(snapshot);
}

/** 현재 앵커·추적에서 엔진에 알릴 플레이어 atlas 좌표를 계산한다. */
export function minimapPlayerForSync(): { x: number; y: number } | null {
  if (!S.minimapAnchor) return null;
  const track = S.minimapTrack ?? { dx: 0, dy: 0 };
  return playerFromMinimapTrack(S.minimapAnchor, track, minimapScaleFor(S.minimapAnchor.mapId, S.minimapAnchor.floor));
}

