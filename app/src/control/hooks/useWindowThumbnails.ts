import { useEffect, useState } from 'react';
import { bridge } from '../../bridge';
import type { GameWindowEntry } from '../../store';
import type { WindowThumbnail } from '../../../electron/capture/window-thumbnails';
import { responseEnvelopeFailure } from '../model/controlActions';

export const thumbnailKey = (pid: number, id?: string): string => `${pid}:${id ?? ''}`;

/** 창 목록에서 미리보기 갱신이 필요한 식별·표시 상태만 서명으로 묶는다. */
export function windowsSignature(windows: GameWindowEntry[]): string {
  return JSON.stringify(windows.map((w) => [w.pid, w.window_id, w.visible, w.minimized]));
}

/** 현재 창 목록에 해당하는 썸네일 행만 keyed 레코드로 고른다. */
export function selectThumbnails(rows: WindowThumbnail[], ids: ReadonlySet<string>): Record<string, WindowThumbnail> {
  const next: Record<string, WindowThumbnail> = {};
  for (const row of rows) {
    const key = thumbnailKey(row.pid, row.window_id);
    if (ids.has(key)) next[key] = row;
  }
  return next;
}

/** 썸네일 갱신 주기·저장 정책 안내 문구. 백엔드 이름이 있으면 앞에 붙인다. */
export function thumbnailNotice(rows: WindowThumbnail[]): string {
  const backend = rows.find((row) => row.backend)?.backend;
  return (backend ? backend + ' · ' : '') + '5초마다 자동 갱신 · 이미지는 파일로 저장하지 않습니다';
}

export function thumbnailErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useWindowThumbnails(windows: GameWindowEntry[], enabled: boolean): { images: Record<string, WindowThumbnail>; notice: string } {
  const [images, setImages] = useState<Record<string, WindowThumbnail>>({});
  const [notice, setNotice] = useState('미리보기 준비 중');
  useEffect(() => {
    let disposed = false;
    void bridge.invoke('game:preview_enabled', enabled).catch((error) => {
      if (!disposed) setNotice(thumbnailErrorMessage(error));
    });
    return () => {
      disposed = true;
      // Best-effort cleanup: format/ignore preview-disable failure after unmount/enabled change.
      void bridge.invoke('game:preview_enabled', false).catch(thumbnailErrorMessage);
    };
  }, [enabled]);
  const signature = windowsSignature(windows);
  useEffect(() => {
    let disposed = false, busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ids = new Set(windows.map((w) => thumbnailKey(w.pid, w.window_id)));
    setImages({});
    if (!enabled) { setNotice('미리보기 꺼짐'); return; }
    if (!windows.length) { setNotice('창 목록을 기다리는 중'); return; }
    const isVisible = (): boolean => document.visibilityState !== 'hidden';
    const refresh = async (): Promise<void> => {
      if (disposed) return;
      if (!isVisible()) { if (timer) clearTimeout(timer); setImages({}); setNotice('설정 창이 보이면 갱신합니다'); return; }
      if (busy) return;
      if (timer) clearTimeout(timer);
      busy = true;
      try {
        await bridge.invoke('game:window_list');
        const rows = await bridge.invoke<WindowThumbnail[] | { ok?: boolean; error?: string; reason?: string }>('game:thumbnails');
        if (disposed) return;
        if (!Array.isArray(rows)) throw new Error(responseEnvelopeFailure(rows, '미리보기 응답 오류') ?? '미리보기 응답 오류');
        setImages(selectThumbnails(rows, ids));
        setNotice(thumbnailNotice(rows));
      } catch (error) {
        if (!disposed) { setImages({}); setNotice(thumbnailErrorMessage(error)); }
      } finally {
        busy = false;
        // Count five seconds from the completed IPC request. A fixed interval
        // can reach main just before its five-second cache expires and skip a refresh.
        if (!disposed && isVisible()) timer = setTimeout(() => void refresh(), 5000);
      }
    };
    void refresh();
    const visible = (): void => { void refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { disposed = true; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [signature, enabled]);
  return { images, notice };
}
