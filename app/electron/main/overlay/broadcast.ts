// 렌더러 창 공용 이벤트 브로드캐스트.
import { S } from '../../main-state';

export function broadcast(channel: string, payload: unknown): void {
  if (S.shuttingDown) return;
  for (const win of [S.overlay,S.mainWin]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel,payload);
  }
}
