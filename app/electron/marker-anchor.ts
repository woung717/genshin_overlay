/**
 * 지도 모드에서 핀형 마커(신상 2, 워프 3)의 배지 앵커를 좌표(핀 끝)에 맞춘다.
 *
 * MarkerCanvas는 배지 중심을 좌표에 그리므로, 게임/HoYoLAB 핀 끝과 비교하면
 * 배지 몸통이 반지름만큼 아래로 내려가 보인다. 지도 모드에서는 배지 아래 끝이
 * 좌표에 오도록 y를 반지름만큼 올린다. 미니맵과 수집품은 기존 중심 앵커를
 * 유지한다.
 */
export function markerAnchorDy(labelId: number, minimap: boolean, radiusDip: number): number {
  if (minimap) return 0;
  if (labelId !== 2 && labelId !== 3) return 0;
  // 반지름이 비정상이면 NaN/-0을 만들지 않고 기존 중심 앵커로 폴백한다.
  return Number.isFinite(radiusDip) && radiusDip > 0 ? -radiusDip : 0;
}
