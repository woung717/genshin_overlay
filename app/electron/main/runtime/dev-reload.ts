// 개발용 dev:watch에서 렌더러 빌드가 끝나면 열려 있는 창을 자동으로 새로고침한다.
// GENSHIN_DEV_WATCH=1일 때만 동작하며 일반 실행에는 영향을 주지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { S } from '../../main-state';

export function startDevRendererWatch(): void {
  if (process.env.GENSHIN_DEV_WATCH !== '1') return;
  const distDir = path.join(S.APP_ROOT, 'dist');
  let timer: NodeJS.Timeout | null = null;
  let watcher: fs.FSWatcher | null = null;
  const scheduleReload = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (S.shuttingDown) return;
      if (!fs.existsSync(path.join(distDir, 'renderer', 'index.html'))) return;
      if (S.mainWin && !S.mainWin.isDestroyed()) S.mainWin.webContents.reloadIgnoringCache();
      if (S.overlay && !S.overlay.isDestroyed()) S.overlay.webContents.reloadIgnoringCache();
    }, 250);
  };
  try {
    watcher = fs.watch(distDir, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const normalized = String(filename).replace(/\\/g, '/');
      if (normalized === 'renderer/index.html') scheduleReload();
    });
  } catch {
    return;
  }
  watcher.on('error', () => { /* 개발용 감시 실패는 무시한다 */ });
}
