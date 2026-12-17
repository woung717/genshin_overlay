// Pixi 마커 풀 생성·갱신(그리기). 상태 관리는 useMarkerEngine이 맡는다.
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { MarkerItem, OverlayPanelState } from '../../store';
import type { IconTextureCache } from '../iconAssets';
import { markerIconPath } from '../iconAssets';
import { reconcileMarkers } from '../model/markerPool';
import { markerAnchorDy } from '../../../electron/map/marker-anchor';
import { markerDisplayMetrics, markerFrameColor, markerKey, markerStyleKey } from '../model/markerCanvasModel';

export interface MarkerPoolItem {
  holder: Container;
  graphic: Graphics;
  icon: Sprite;
  style: string;
}

export function makeMarkerFrame(g: Graphics, size: number, color: number, fallback: boolean): void {
  g.clear();
  g.circle(0, 0, size - 0.7);
  g.fill({ color: 0x17232d, alpha: .86 });
  g.stroke({ width: 1.2, color, alpha: .9 });
  if (fallback) g.circle(0, 0, size * .22).fill({ color, alpha: .85 });
}

export function createMarkerPoolItem(container: Container): MarkerPoolItem {
  const holder = new Container();
  const graphic = new Graphics();
  const icon = new Sprite(Texture.EMPTY);
  icon.anchor.set(.5);
  icon.visible = false;
  holder.addChild(graphic, icon);
  container.addChild(holder);
  return { holder, graphic, icon, style: '' };
}

export function destroyMarkerPoolItem(item: MarkerPoolItem): void {
  item.holder.destroy({ children: true });
}

/** 마커 목록과 풀을 맞추고 각 홀더의 위치·투명도·아이콘·프레임을 갱신한다. */
export function updateMarkerPool(params: {
  container: Container;
  pool: Map<string, MarkerPoolItem>;
  markers: MarkerItem[];
  panel: Pick<OverlayPanelState, 'opacity' | 'markerSize'>;
  minimap: boolean;
  zoomScale: number;
  iconCache: IconTextureCache<Texture> | null;
}): void {
  const { container, pool, markers, panel, minimap, zoomScale, iconCache } = params;
  reconcileMarkers(pool, markers.map(markerKey), () => createMarkerPoolItem(container), destroyMarkerPoolItem);
  const metrics = markerDisplayMetrics(minimap, panel.markerSize, zoomScale);
  const size = metrics.radius;
  const alpha = panel.opacity;
  for (const m of markers) {
    const item = pool.get(markerKey(m))!;
    item.holder.position.set(m.x, m.y + markerAnchorDy(m.label_id, minimap, size));
    item.holder.alpha = alpha * (m.collected ? .5 : 1);
    const url = markerIconPath(m.label_id);
    const texture = url ? iconCache?.get(url) : undefined;
    item.icon.visible = !!texture;
    item.icon.texture = texture ?? Texture.EMPTY;
    if (texture) item.icon.scale.set(size * metrics.iconFactor / Math.max(texture.width, texture.height));
    const style = markerStyleKey(size, m, !!texture);
    if (item.style !== style) {
      makeMarkerFrame(item.graphic, size, markerFrameColor(m), !texture);
      item.style = style;
    }
  }
}
