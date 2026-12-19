// 렌더러 probe/selftest가 현재 마커 히트 기하 상태(shift/가시성)를 읽는 작은 브리지.
// useMarkerEngine이 실제 Pixi/가시성 상태를 공급하고, overlay probe가 같은 상태로
// 기하 히트박스를 계산한다.
export interface MarkerHitRuntimeState {
  shift: { x: number; y: number };
  visible: ReadonlyMap<string, boolean>;
}

type MarkerHitStateProvider = () => MarkerHitRuntimeState;

let provider: MarkerHitStateProvider | null = null;

export function setMarkerHitStateProvider(next: MarkerHitStateProvider): () => void {
  provider = next;
  return () => {
    if (provider === next) provider = null;
  };
}

export function readMarkerHitState(): MarkerHitRuntimeState | null {
  return provider?.() ?? null;
}
