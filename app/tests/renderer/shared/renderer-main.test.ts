// main.tsx 직접 테스트: URL 쿼리별 창 종류 판별과 #root 마운트.
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountApp, RootFor, windowKind } from '../../../src/main';

describe('renderer bootstrap', () => {
  it('chooses overlay only for window=overlay', () => {
    expect(windowKind('?window=overlay')).toBe('overlay');
    expect(windowKind('?foo=1&window=overlay')).toBe('overlay');
    expect(windowKind('?window=control')).toBe('control');
    expect(windowKind('')).toBe('control');
    expect(windowKind('?window=overlays')).toBe('control');
  });

  it('renders the strict-mode root component for the requested window', () => {
    const control = RootFor({ kind: 'control' });
    expect(control.type).toBe(React.StrictMode);
    expect((control.props as { children: React.ReactElement }).children.type).toBeDefined();
    expect((control.props as { children: React.ReactElement }).children.type).not.toBe(
      (RootFor({ kind: 'overlay' }).props as { children: React.ReactElement }).children.type,
    );
  });

  it('mounts into the #root element with the resolved window kind', () => {
    const container = { id: 'root' } as unknown as Element;
    const root = { render: vi.fn() } as unknown as { render: (el: React.ReactElement) => void };
    const doc = { getElementById: vi.fn((id: string) => (id === 'root' ? container : null)) };
    const create = vi.fn(() => root as never);
    const returned = mountApp(doc as never, '?window=overlay', create as never);
    expect(create).toHaveBeenCalledWith(container);
    expect(returned).toBe(root);
    expect(root.render).toHaveBeenCalledTimes(1);
    const rendered = root.render.mock.calls[0][0] as React.ReactElement;
    expect(rendered.type).toBe(RootFor);
    expect((rendered.props as { kind: string }).kind).toBe('overlay');
  });
});
