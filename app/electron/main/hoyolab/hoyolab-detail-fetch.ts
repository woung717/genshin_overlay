// 숨김 로딩된 HoYoLAB 지도 페이지에서 마커 상세를 조회한다.
import type { HoyolabDetailResponse } from '../../hoyolab/hoyolab';
import { validateManagerDetailResponse } from '../../hoyolab/hoyolab-manager';
import { ensureHoyolabPageBridge, hoyolabWebContents } from './hoyolab-page-bridge';
import { S } from '../../main-state';

export function hoyolabPageAlive(): boolean {
  return Boolean(hoyolabWebContents());
}

/** 숨김 로딩된 지도 페이지에서 마커 상세를 읽는다. 로딩 중이면 null(잠시 후 재시도). */
export async function fetchHoyolabDetailFromMapWindow(pointId: number): Promise<HoyolabDetailResponse | null> {
  if (!hoyolabPageAlive()) return null;
  const wc = hoyolabWebContents();
  if (!wc || wc.isLoading()) return null;
  try {
    if (!(await ensureHoyolabPageBridge())) return null;
    const raw = await wc.executeJavaScript(
      `(() => { const b = window.__genshinOverlayHoyolab; return b && typeof b.detail === 'function' ? b.detail(${pointId}) : null; })()`,
      true,
    );
    if (raw === null || raw === undefined) return null;
    const validated = validateManagerDetailResponse(raw);
    if (validated) return validated;
    return { ok: false, point_id: pointId, content: '', img: null, error: 'HoYoLAB 지도 응답 형식 오류' };
  } catch (error) {
    S.hoyolabMapBridgeReady = false;
    return S.detailFailure(pointId, `HoYoLAB 지도 호출 실패: ${String(error).slice(0, 180)}`);
  }
}
