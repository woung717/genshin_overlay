// release.ts 직접 테스트: release 플래그 파싱과 기본 숨김 초기값.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/bridge', () => ({ bridge: { invoke: vi.fn(async () => ({ release: false })) } }));

import { parseReleaseFlag, useReleaseMode } from '../../../src/control/model/release';

function ReleaseProbe(): React.ReactElement {
  const release = useReleaseMode();
  return React.createElement('span', null, String(release));
}

describe('release mode', () => {
  it('parses only boolean release flags', () => {
    expect(parseReleaseFlag({ release: true })).toBe(true);
    expect(parseReleaseFlag({ release: false })).toBe(false);
    expect(parseReleaseFlag({ release: 'false' })).toBeNull();
    expect(parseReleaseFlag({})).toBeNull();
    expect(parseReleaseFlag(null)).toBeNull();
    expect(parseReleaseFlag(undefined)).toBeNull();
    expect(parseReleaseFlag('release')).toBeNull();
  });

  it('defaults to hidden until app:info reports a development build', () => {
    expect(renderToStaticMarkup(React.createElement(ReleaseProbe))).toBe('<span>true</span>');
  });
});
