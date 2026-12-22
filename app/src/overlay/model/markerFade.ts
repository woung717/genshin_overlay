// 지도 이동 중 마커 컨테이너 투명도 전환(순수 계산). Pixi/RAF와 분리해 테스트한다.
export const MARKER_FADE_MS = 180;

export interface MarkerFadeState {
  alpha: number;
  from: number;
  to: number;
  startedAt: number;
  duration: number;
  active: boolean;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function smoothstep(t: number): number {
  const p = clamp01(t);
  return p * p * (3 - 2 * p);
}

/** 마커 컨테이너 목표 투명도. 미니맵 마커는 지도 위치(located)와 무관하게 항상 표시한다. */
export function markerFadeTarget(located: boolean, minimap: boolean): 0 | 1 {
  return located || minimap ? 1 : 0;
}

export function initialMarkerFade(alpha = 1): MarkerFadeState {
  const value = clamp01(alpha);
  return { alpha: value, from: value, to: value, startedAt: 0, duration: MARKER_FADE_MS, active: false };
}

/** 현재 시각 기준으로 전환을 진행한다. 끝났으면 active=false인 상태를 돌려준다. */
export function stepMarkerFade(state: MarkerFadeState, now: number): MarkerFadeState {
  if (!state.active) return state;
  const duration = Math.max(1, state.duration);
  const progress = clamp01((now - state.startedAt) / duration);
  const alpha = state.from + (state.to - state.from) * smoothstep(progress);
  if (progress >= 1) return { ...state, alpha: state.to, active: false };
  return { ...state, alpha, active: true };
}

/**
 * 목표 투명도(1=표시, 0=이동 중 숨김)로 전환을 시작한다.
 * 전환 도중 목표가 바뀌면 현재 보간값에서 부드럽게 이어간다.
 */
export function retargetMarkerFade(
  state: MarkerFadeState,
  target: number,
  now: number,
  duration = MARKER_FADE_MS,
): MarkerFadeState {
  const to = clamp01(target);
  if (state.to === to && (state.active || state.alpha === to)) return state;
  const current = stepMarkerFade(state, now);
  const safeDuration = Math.max(1, duration);
  if (current.alpha === to) {
    return { alpha: to, from: to, to, startedAt: now, duration: safeDuration, active: false };
  }
  return { alpha: current.alpha, from: current.alpha, to, startedAt: now, duration: safeDuration, active: true };
}
