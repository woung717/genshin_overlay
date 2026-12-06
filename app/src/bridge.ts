import type { GenshinOverlayBridge } from '../electron/preload';

declare global {
  interface Window {
    genshinOverlay: GenshinOverlayBridge;
  }
}

export const bridge = window.genshinOverlay;
