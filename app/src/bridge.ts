import type { GenshinOverlayBridge } from '../electron/preload';

declare global {
  interface Window {
    genshinOverlay?: GenshinOverlayBridge;
  }
}

let injectedBridge: GenshinOverlayBridge | null = null;

/** 테스트/임베드 환경에서 preload 없이 브리지를 주입한다. null이면 주입을 해제한다. */
export function setRendererBridge(next: GenshinOverlayBridge | null): void {
  injectedBridge = next;
}

/** preload가 노출한 브리지를 호출 시점에 읽는다. 모듈 import 시 window에 의존하지 않는다. */
export function getBridge(): GenshinOverlayBridge {
  if (injectedBridge) return injectedBridge;
  if (typeof window !== 'undefined' && window.genshinOverlay) return window.genshinOverlay;
  throw new Error('Genshin Overlay bridge is unavailable');
}

/** 기존 호출부를 위한 지연 프록시: 실제 브리지는 프로퍼티 접근 시점에 해석한다. */
export const bridge: GenshinOverlayBridge = new Proxy({} as GenshinOverlayBridge, {
  get(_target, property) {
    const current = getBridge();
    const value = Reflect.get(current, property, current);
    return typeof value === 'function' ? value.bind(current) : value;
  },
  has(_target, property) {
    return property in getBridge();
  },
});
