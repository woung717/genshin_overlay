// Direct coverage for the capture feedback selftest runner using fake BrowserWindow objects.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { runCaptureFeedbackSelftest } from '../../electron/capture/capture-feedback-selftest';

afterEach(() => vi.unstubAllEnvs());

describe('runCaptureFeedbackSelftest', () => {
  it('writes passing checks and exits 0 with deterministic injected dependencies', async () => {
    const outFile = path.join(mkdtempSync(path.join(os.tmpdir(), 'genshin-selftest-')), 'out.json');
    vi.stubEnv('GENSHIN_OVERLAY_SELFTEST_OUT', outFile);
    let overlayBannerCalls = 0;
    const control = {
      webContents: { executeJavaScript: vi.fn(async () => true) },
    } as unknown as BrowserWindow;
    const overlay = {
      webContents: {
        executeJavaScript: vi.fn(async (script: string) => {
          if (script.includes('[data-overlay-test]')) {
            overlayBannerCalls += 1;
            return overlayBannerCalls === 1;
          }
          return true;
        }),
      },
    } as unknown as BrowserWindow;
    const exit = vi.fn();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await runCaptureFeedbackSelftest({
      control,
      overlay,
      inject: vi.fn(),
      exit,
      sleep: async () => undefined,
    });
    logSpy.mockRestore();
    expect(exit).toHaveBeenCalledWith(0);
    const result = JSON.parse(readFileSync(outFile, 'utf8')) as { ok: boolean; checks: Array<{ name: string; pass: boolean }> };
    expect(result.ok).toBe(true);
    expect(result.checks.length).toBeGreaterThan(5);
    expect(result.checks.every((check) => check.pass)).toBe(true);
  });
});
