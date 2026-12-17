// Direct coverage for the profile selftest restore path with stubbed windows and profile store.
import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { runProfileSelftest } from '../../electron/support/profile-selftest';

describe('runProfileSelftest', () => {
  it('validates restored profile data from the expected file and exits 0', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'genshin-profile-selftest-'));
    const aDoc = { name: 'A', collected: [{ map_id: 2, point_id: 1, collected: true }], favorites: [], filters: {}, display: { opacity: 0.9, markerSize: 1, hideCollected: false, collapsed: false } };
    const bDoc = { ...aDoc, name: 'B', display: { ...aDoc.display, markerSize: 1.7 } };
    writeFileSync(path.join(dir, 'profile-expected.json'), JSON.stringify({ a: 'a', b: 'b', aDoc, bDoc }));
    const window = {
      webContents: { executeJavaScript: vi.fn(async () => true) },
    } as unknown as BrowserWindow;
    const finish = vi.fn();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await runProfileSelftest({
      control: window,
      overlay: window,
      owner: () => ({ profileId: 'b', exportProfile: () => bDoc }) as never,
      lookup: (id: string) => ({ profileId: id, exportProfile: () => (id === 'a' ? aDoc : bDoc) }) as never,
      dir,
      restore: true,
      finish,
    });
    logSpy.mockRestore();
    expect(finish).toHaveBeenCalledWith(0);
    expect(window.webContents.executeJavaScript).toHaveBeenCalled();
  });
});
