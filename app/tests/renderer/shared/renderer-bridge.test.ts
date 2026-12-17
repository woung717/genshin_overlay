// bridge.ts 지연 조회/주입 테스트: 모듈 import 시 window에 의존하지 않는다.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bridge, getBridge, setRendererBridge } from '../../../src/bridge';
import type { GenshinOverlayBridge } from '../../../electron/preload';

afterEach(() => {
  setRendererBridge(null);
});

describe('renderer bridge accessor', () => {
  it('resolves the injected bridge lazily through the proxy', async () => {
    const invoke = vi.fn(async () => 'ok');
    const fake = { invoke } as unknown as GenshinOverlayBridge;
    setRendererBridge(fake);
    expect(getBridge()).toBe(fake);
    await expect(bridge.invoke('test:channel')).resolves.toBe('ok');
    expect(invoke).toHaveBeenCalledWith('test:channel');
  });

  it('reports a clear error when no preload bridge is installed', () => {
    expect(() => getBridge()).toThrow('Genshin Overlay bridge is unavailable');
  });
});
