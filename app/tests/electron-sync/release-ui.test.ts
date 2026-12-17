// release(패키징) 빌드에서는 개발용 엔진 상태 UI를 숨긴다.
// - main은 app.isPackaged를 app:info로 노출하고 preload allowlist에 포함한다.
// - 설정 창의 엔진 상태 덤프와 캡처 진단의 엔진 라인은 release에서 렌더링하지 않는다.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const read = (rel: string): string => readFileSync(path.resolve(__dirname, '..', '..', rel), 'utf8');
const readTree = (rel: string): string => {
  const dir = path.resolve(__dirname, '..', '..', rel);
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return readTree(path.relative(path.resolve(__dirname, '..', '..'), full));
      return /\.(ts|tsx)$/.test(entry.name) ? readFileSync(full, 'utf8') : '';
    })
    .join('\n');
};

describe('release engine status visibility', () => {
  it('exposes app.isPackaged as app:info and allows the IPC channel', () => {
    const main = readTree('electron');
    expect(main).toContain("'app:info'");
    expect(main).toContain('release: app.isPackaged');
    expect(read('electron/preload.ts')).toContain("'app:info'");
  });

  it('keeps engine status visible in development and hidden in release', () => {
    const control = readTree('src/control');
    expect(control).toContain('useReleaseMode');
    expect(control).toContain('{!release &&');
    expect(control).toContain('<CaptureControls release={release} />');

    const capture = read('src/control/CaptureControls.tsx');
    expect(capture).toContain('{!release && <div');
    expect(capture).toContain('엔진: {d.engineState}');
  });

  it('defaults to hidden until the app reports a development build', () => {
    const hook = read('src/control/model/release.ts');
    expect(hook).toContain('useState(true)');
    expect(hook).toContain("bridge.invoke<{ release?: unknown }>('app:info')");
  });
});
