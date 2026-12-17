// 테스트에서 electron 소스 트리 전체를 문자열로 읽는 공통 도우미.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(__dirname, '..', '..');

export const readTree = (dir: string): string => readdirSync(dir, { withFileTypes: true })
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return readTree(full);
    return /\.(ts|tsx)$/.test(entry.name) ? readFileSync(full, 'utf8') : '';
  })
  .join('\n');
