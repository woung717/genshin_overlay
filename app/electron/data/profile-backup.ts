// 현재 프로필 JSON 백업 파일 작성.
import path from 'node:path';
import fs from 'node:fs';
import { S } from '../main-state';

export function backupCurrentProfile(reason: string): string {
  const dir = path.join(S.userDataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${reason}-${new Date().toISOString().replace(/[:.]/g, '-')}-${S.persist.profileId}.json`);
  fs.writeFileSync(file, JSON.stringify(S.persist.exportProfile(), null, 2), { mode: 0o600, flag: 'wx' });
  return file;
}

