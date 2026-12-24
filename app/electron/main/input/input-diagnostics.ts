// 입력 진단: 게임 프로세스 관리자 권한 여부 확인.
import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { log } from '../../data/db';
import { broadcastInputState } from '../overlay/overlay-input';
import { S } from '../../main-state';

/**
 * 게임 프로세스의 관리자 권한 여부를 확인해 입력 진단에 반영한다.
 * 원신은 UAC로 관리자 권한으로 실행되고, 그 포커스 중에는 UIPI 때문에 일반 권한 프로세스의
 * GetAsyncKeyState가 0을 반환한다(조합키 감지 불가 → 클릭이 게임으로 통과).
 */
function parseElevationOutput(stdout: string): { self: boolean; game: boolean | null } {
  const parsed: Record<string, string> = {};
  for (const part of String(stdout).trim().split(';')) {
    const [key, value] = part.split('=');
    if (key !== undefined) parsed[key] = value ?? '';
  }
  const self = parsed.self === '1';
  const game = parsed.game === '1' ? true : parsed.game === '0' ? false : null;
  return { self, game };
}

export function checkGameElevation(pid: number): void {
  if (process.platform !== 'win32' || !pid || pid === S.elevationCheckedPid) return;
  S.elevationCheckedPid = pid;
  const helper = path.join(S.APP_ROOT, 'native', 'overlay-windows.exe');
  if (!fs.existsSync(helper)) return;
  execFile(helper, ['-Elevation', '-Pid', String(pid)], { windowsHide: true, encoding: 'utf8', timeout: 8000 }, (err, stdout) => {
    if (err) {
      log(S.db, 'warn', 'input', `게임 권한 확인 실패: ${err.message}`);
      return;
    }
    const { self, game } = parseElevationOutput(stdout);
    S.inputElevation = { self, game };
    if (game === true && !self) {
      log(S.db, 'warn', 'input', '게임이 관리자 권한으로 실행 중입니다. 게임 포커스 중에는 조합키가 감지되지 않을 수 있습니다. 앱을 관리자 권한으로 실행하거나 클릭 모드를 사용해야 합니다.');
    }
    broadcastInputState(true);
  });
}

