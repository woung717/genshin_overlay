// 오버레이 probe 조회와 지연 대기 유틸.
import type { Probe } from '../../main-types';
import { S } from '../../main-state';

export async function readProbe(): Promise<Probe | null> {
  try {
    return await S.overlay?.webContents.executeJavaScript('window.__genshinOverlayProbe ? window.__genshinOverlayProbe() : null', true) as Probe ?? null;
  } catch { return null; }
}

export function sleep(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }

