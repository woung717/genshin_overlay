// 마커 말풍선(상세) 배치 계산. 오버레이 창 DIP 좌표 기준.
// - 마커 중심 anchor에서 위/아래 중 공간이 넓은 쪽에 붙인다.
// - 좌우는 창 밖으로 나가지 않게 clamp한다.
// - 실제 카드 높이는 CSS maxHeight로 제한하므로 여기서는 사용 가능한 높이만 계산한다.

export const DETAIL_TOOLTIP_WIDTH = 320;
export const DETAIL_TOOLTIP_MAX_HEIGHT = 360;
export const DETAIL_TOOLTIP_GAP = 16;
export const DETAIL_TOOLTIP_MARGIN = 8;

export interface DetailTooltipPlacement {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: 'above' | 'below';
  transform?: string;
}

export interface DetailTooltipOptions {
  width?: number;
  maxHeight?: number;
  gap?: number;
  margin?: number;
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

export function placeDetailTooltip(
  anchor: { x: number; y: number },
  viewport: { width: number; height: number },
  options: DetailTooltipOptions = {},
): DetailTooltipPlacement {
  const width = Math.max(120, options.width ?? DETAIL_TOOLTIP_WIDTH);
  const maxHeightLimit = Math.max(80, options.maxHeight ?? DETAIL_TOOLTIP_MAX_HEIGHT);
  const gap = Math.max(0, options.gap ?? DETAIL_TOOLTIP_GAP);
  const margin = Math.max(0, options.margin ?? DETAIL_TOOLTIP_MARGIN);
  const spaceAbove = Math.max(0, anchor.y - gap - margin);
  const spaceBelow = Math.max(0, viewport.height - anchor.y - gap - margin);
  // 위/아래 중 넓은 쪽. 공간이 같으면 마커를 덜 가리는 위쪽을 쓴다.
  const placement: 'above' | 'below' = spaceAbove >= spaceBelow ? 'above' : 'below';
  const maxHeight = Math.max(80, Math.min(maxHeightLimit, placement === 'above' ? spaceAbove : spaceBelow));
  const left = clamp(anchor.x - width / 2, margin, Math.max(margin, viewport.width - width - margin));
  const top = placement === 'above' ? anchor.y - gap : anchor.y + gap;
  return {
    left,
    top,
    width,
    maxHeight,
    placement,
    ...(placement === 'above' ? { transform: 'translateY(-100%)' } : {}),
  };
}
