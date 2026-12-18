import { describe, expect, it, vi } from 'vitest';
import { formatErrorDetail, logIpcFailure } from '../../electron/support/errorhandler';

describe('IPC failure logging', () => {
  it('stores the stack and cause chain in app_log under the channel scope', () => {
    const run = vi.fn();
    const db = { prepare: vi.fn(() => ({ run })) } as never;
    const error = new Error('outer', { cause: new Error('inner') });

    logIpcFailure(db, 'ipc', 'sync:connect', error);

    expect(run).toHaveBeenCalledTimes(1);
    const [, level, scope, message, detail] = run.mock.calls[0] as unknown[];
    expect(level).toBe('error');
    expect(scope).toBe('ipc');
    expect(message).toBe('sync:connect 실패');
    expect(String(detail)).toContain('Error: outer');
    expect(String(detail)).toContain('Caused by: Error: inner');
    expect(formatErrorDetail('plain failure')).toBe('plain failure');
  });
});
