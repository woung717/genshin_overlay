// 브리지 수신 화이트리스트 회귀 검사.
// v0.1.14 맥 실기에서 hoyolab.labels_response를 main.ts의 extBridge 수신 조건에서
// 빠뜨려 응답이 앱 문턱에서 조용히 버려졌다 — 요청은 성공했는데 20초 무음 타임아웃으로
// 보였다. protocol.ts에 응답 타입을 추가할 때 이 화이트리스트를 함께 고치는지 확인한다.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('bridge response allowlist', () => {
  it('protocol의 모든 hoyolab 응답 타입이 main.ts 브리지 수신 조건에 있다', () => {
    const protocol = readFileSync(path.resolve(__dirname, '../electron/protocol.ts'), 'utf8');
    const main = readFileSync(path.resolve(__dirname, '../electron/main.ts'), 'utf8');
    const types = [...protocol.matchAll(/type: '(hoyolab\.[a-z_]+_response)';/g)].map((m) => m[1]);
    expect(new Set(types).size).toBeGreaterThanOrEqual(7); // query/write/account/focus/labels/labels_write/detail
    for (const t of types) {
      expect(main).toContain(`'${t}'`);
    }
  });

  it('오버레이 말풍선 상세 IPC가 preload allowlist에 있다', () => {
    const preload = readFileSync(path.resolve(__dirname, '../electron/preload.ts'), 'utf8');
    expect(preload).toContain("'hoyolab:detail'");
  });
});
