// HoYoLAB 공유 WebContentsView/브리지/접기 상태 통신.
import { buildHoyolabPageBridgeScript, isAllowedHoyolabUrl } from '../../hoyolab/hoyolab-map';
import { S } from '../../main-state';

export function hoyolabWebContents(): Electron.WebContents | null {
  const wc = S.hoyolabView?.webContents;
  return wc && !wc.isDestroyed() ? wc : null;
}

export function hoyolabManagerOpen(): boolean {
  // 관리 창은 오버레이 지도 창과 같은 HoYoLAB 페이지(view)를 쓴다.
  return Boolean(S.hoyolabView && !S.hoyolabView.webContents.isDestroyed());
}

function hasAllowedHoyolabUrl(wc: Electron.WebContents): boolean {
  try {
    return isAllowedHoyolabUrl(wc.getURL());
  } catch {
    return false;
  }
}

export async function ensureHoyolabPageBridge(): Promise<boolean> {
  const wc = hoyolabWebContents();
  if (!wc || !hasAllowedHoyolabUrl(wc)) return false;
  if (S.hoyolabMapBridgeReady) return true;
  const installed = await wc.executeJavaScript(
    `Boolean(window.__genshinOverlayHoyolab && window.__genshinOverlayHoyolab.version === 21)`,
    true,
  );
  if (!installed) await wc.executeJavaScript(buildHoyolabPageBridgeScript(), true);
  S.hoyolabMapBridgeReady = true;
  sendHoyolabCollapseState();
  return true;
}

/** 페이지의 접기/펼치기 버튼 상태(아이콘/표시 여부)를 공유 preload를 통해 갱신한다. */
export function sendHoyolabCollapseState(): void {
  const wc = hoyolabWebContents();
  if (!wc || wc.isDestroyed() || wc.isLoading()) return;
  try {
    wc.send('hoyolab_map:collapse_state', {
      type: 'collapse_state',
      collapsed: S.hoyolabMapCollapsed,
      hidden: S.hoyolabManagerMode,
    });
  } catch { /* page may be navigating */ }
}
