// Direct coverage for the HoYoLAB map bridge detail and collapse-ui sections.
import { describe, expect, it, vi } from 'vitest';
import { BRIDGE_DETAIL_SCRIPT } from '../../../electron/hoyolab/map/bridge/detail';
import { BRIDGE_COLLAPSE_UI_SCRIPT } from '../../../electron/hoyolab/map/bridge/collapse-ui';

interface DetailApi {
  detail: (pointId: unknown) => Promise<Record<string, unknown>>;
  parsePointDetailValue: (data: unknown, pointId: number) => Record<string, unknown>;
  detailImageUrl: (value: unknown) => string | null;
  rememberPointDetail: (pointId: number, value: unknown) => unknown;
  cacheSize: () => number;
  cacheHas: (pointId: number) => boolean;
}

function loadDetailScript(fetchMock: ReturnType<typeof vi.fn>): DetailApi {
  const windowObject = { fetch: fetchMock };
  return new Function(
    'window',
    `${BRIDGE_DETAIL_SCRIPT}
    return {
      detail,
      parsePointDetailValue,
      detailImageUrl,
      rememberPointDetail,
      cacheSize: () => detailCache.size,
      cacheHas: (pointId) => detailCache.has(pointId),
    };`,
  )(windowObject) as DetailApi;
}

class FakeClassList {
  readonly values = new Set<string>();
  add(value: string): void { this.values.add(value); }
  remove(value: string): void { this.values.delete(value); }
  contains(value: string): boolean { return this.values.has(value); }
}

class FakeContainer {
  constructor(
    private readonly elements: Map<string, FakeElement>,
    private readonly appended: FakeElement[],
  ) {}

  appendChild(child: FakeElement): FakeElement {
    this.appended.push(child);
    this.elements.set(child.id, child);
    return child;
  }
}

class FakeElement {
  id = '';
  type = '';
  title = '';
  textContent = '';
  style: Record<string, string> = { cssText: '', display: '' };
  attrs: Record<string, string> = {};
  listeners: Record<string, (event: Record<string, unknown>) => void> = {};
  isConnected = true;
  classList = new FakeClassList();
  appendTarget?: FakeContainer;
  setAttribute(key: string, value: string): void { this.attrs[key] = value; }
  addEventListener(type: string, listener: (event: Record<string, unknown>) => void): void { this.listeners[type] = listener; }
  appendChild(child: FakeElement): FakeElement {
    if (!this.appendTarget) return child;
    return this.appendTarget.appendChild(child);
  }
}

class FakeDocument {
  readonly elements = new Map<string, FakeElement>();
  readonly appended: FakeElement[] = [];
  readonly documentElement = new FakeElement();
  readonly head: FakeContainer;
  readonly body: FakeContainer;

  constructor() {
    const container = new FakeContainer(this.elements, this.appended);
    this.documentElement.appendTarget = container;
    this.head = container;
    this.body = container;
  }

  getElementById(id: string): FakeElement | null {
    return this.elements.get(id) ?? null;
  }

  createElement(_tag: string): FakeElement {
    return new FakeElement();
  }
}

function createFakeDom() {
  const document = new FakeDocument();
  return {
    document,
    documentElement: document.documentElement,
    appended: document.appended,
    elements: document.elements,
  };
}

interface CollapseApi {
  installCollapseButton: () => FakeElement | null;
  applyCollapseState: (next: unknown) => void;
  getState: () => { collapsed: boolean; hidden: boolean };
}

function loadCollapseScript(document: unknown, post: (value: unknown) => void): CollapseApi {
  return new Function(
    'document',
    'post',
    `${BRIDGE_COLLAPSE_UI_SCRIPT}
    return { installCollapseButton, applyCollapseState, getState: () => collapseState };`,
  )(document, post) as CollapseApi;
}
const SECURE_SCHEME = ['https', '://'].join('');
const IMAGE_URL = `${SECURE_SCHEME}img.example/detail.png`;
const LONG_IMAGE_URL = `${SECURE_SCHEME}example.com/${'a'.repeat(2048)}`;

describe('BRIDGE_DETAIL_SCRIPT', () => {
  const validResponse = {
    ok: true,
    status: 200,
    json: async () => ({
      retcode: 0,
      data: {
        info: { id: 42, label_id: 13, content: 'marker text', img: ` ${IMAGE_URL} ` },
        last_update_time: '2024-01-01T00:00:00Z',
      },
    }),
  };

  it('exposes a non-empty readable detail fragment', () => {
    expect(BRIDGE_DETAIL_SCRIPT.length).toBeGreaterThan(500);
    expect(BRIDGE_DETAIL_SCRIPT).toContain("'/v1/map/point/info?app_sn='");
    expect(BRIDGE_DETAIL_SCRIPT).toContain('const DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;');
    expect(BRIDGE_DETAIL_SCRIPT).toContain('detailError(pointId, error)');
  });

  it('fetches, validates, trims and caches point details', async () => {
    const fetchMock = vi.fn(async () => validResponse);
    const api = loadDetailScript(fetchMock);

    await expect(api.detail('42')).resolves.toEqual({
      ok: true,
      point_id: 42,
      label_id: 13,
      content: 'marker text',
      img: IMAGE_URL,
      last_update_time: '2024-01-01T00:00:00Z',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { credentials: string; signal: unknown }];
    expect(url).toContain('/v1/map/point/info?app_sn=ys_obc&lang=ko-kr&point_id=42');
    expect(init.credentials).toBe('include');
    expect(init.signal).toBeInstanceOf(AbortSignal);

    // 같은 마커는 TTL 내 캐시를 재사용한다.
    await expect(api.detail(42)).resolves.toMatchObject({ ok: true, point_id: 42 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid ids and surfaces transport/validation failures with point_id', async () => {
    const fetchMock = vi.fn();
    const api = loadDetailScript(fetchMock);

    await expect(api.detail('not-a-number')).resolves.toEqual({
      ok: false,
      content: '',
      img: null,
      error: 'Error: 마커 ID 오류',
    });
    await expect(api.detail(0)).resolves.toMatchObject({ ok: false, error: 'Error: 마커 ID 오류' });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
    await expect(api.detail(7)).resolves.toEqual({
      ok: false,
      point_id: 7,
      content: '',
      img: null,
      error: 'Error: HoYoLAB HTTP 503',
    });

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ retcode: 1001, data: {} }) });
    await expect(api.detail(8)).resolves.toMatchObject({ ok: false, point_id: 8, error: 'Error: HoYoLAB 1001' });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ retcode: 0, data: { info: { id: 999 }, last_update_time: null } }),
    });
    const mismatch = await api.detail(9);
    expect(mismatch).toMatchObject({ ok: false, point_id: 9, img: null });
    expect(String(mismatch.error)).toContain('마커 상세 응답이 비어 있음');
  });

  it('normalizes optional fields and bounds the detail cache', () => {
    const api = loadDetailScript(vi.fn());
    expect(api.detailImageUrl(['http', '://insecure.example/a.png'].join(''))).toBeNull();
    expect(api.detailImageUrl(LONG_IMAGE_URL)).toBeNull();
    expect(api.detailImageUrl(`  ${IMAGE_URL}  `)).toBe(IMAGE_URL);

    const parsed = api.parsePointDetailValue({
      retcode: 0,
      data: {
        info: { id: 3, label_id: -2, content: 'x'.repeat(20_005), img: 'javascript:alert(1)' },
        last_update_time: 123,
      },
    }, 3);
    expect(parsed).toEqual({
      point_id: 3,
      label_id: null,
      content: 'x'.repeat(20_000),
      img: null,
      last_update_time: null,
    });

    for (let id = 1; id <= 301; id += 1) api.rememberPointDetail(id, { point_id: id });
    expect(api.cacheSize()).toBe(300);
    expect(api.cacheHas(1)).toBe(false);
    expect(api.cacheHas(301)).toBe(true);
  });
});

describe('BRIDGE_COLLAPSE_UI_SCRIPT', () => {
  it('exposes a non-empty readable collapse UI fragment', () => {
    expect(BRIDGE_COLLAPSE_UI_SCRIPT.length).toBeGreaterThan(1000);
    expect(BRIDGE_COLLAPSE_UI_SCRIPT).toContain('genshin-overlay-map-collapse-style');
    expect(BRIDGE_COLLAPSE_UI_SCRIPT).toContain("type: 'collapse_toggle'");
    expect(BRIDGE_COLLAPSE_UI_SCRIPT).toContain('const collapsed = collapseState.collapsed && !collapseState.hidden');
  });

  it('installs the button/style once and posts collapse_toggle with event guards', () => {
    const dom = createFakeDom();
    const post = vi.fn();
    const api = loadCollapseScript(dom.document, post);

    const first = api.installCollapseButton();
    expect(first).not.toBeNull();
    expect(first?.id).toBe('genshin-overlay-map-collapse');
    expect(first?.textContent).toBe('◀');
    expect(first?.attrs['aria-label']).toBe('지도 창 접기');
    expect(first?.style.cssText).toContain('position:fixed;top:50%;left:0;transform:translateY(-50%)');
    expect(first?.style.cssText).toContain('width:18px;height:44px;padding:0');

    const style = dom.elements.get('genshin-overlay-map-collapse-style');
    expect(style?.textContent).toContain('html.genshin-overlay-map-collapsed body{visibility:hidden!important;}');
    expect(style?.textContent).toContain('top:14px!important;transform:none!important;');

    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    };
    first?.listeners.click(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(event.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({ type: 'collapse_toggle' });

    const pointerEvent = { stopPropagation: vi.fn() };
    first?.listeners.pointerdown(pointerEvent);
    expect(pointerEvent.stopPropagation).toHaveBeenCalledTimes(1);

    const second = api.installCollapseButton();
    expect(second).toBe(first);
    expect(dom.appended.filter((el) => el.id === 'genshin-overlay-map-collapse')).toHaveLength(1);
    expect(dom.appended.filter((el) => el.id === 'genshin-overlay-map-collapse-style')).toHaveLength(1);
  });

  it('applies collapsed/hidden states and survives DOM failures', () => {
    const dom = createFakeDom();
    const api = loadCollapseScript(dom.document, vi.fn());

    api.applyCollapseState({ collapsed: true, hidden: false });
    const button = dom.elements.get('genshin-overlay-map-collapse');
    expect(button?.textContent).toBe('▶');
    expect(button?.title).toBe('지도 창 펼치기');
    expect(button?.attrs['aria-label']).toBe('지도 창 펼치기');
    expect(button?.style.display).toBe('flex');
    expect(dom.documentElement.classList.contains('genshin-overlay-map-collapsed')).toBe(true);
    expect(api.getState()).toEqual({ collapsed: true, hidden: false });

    api.applyCollapseState({ collapsed: true, hidden: true });
    expect(button?.style.display).toBe('none');
    expect(button?.textContent).toBe('◀');
    expect(dom.documentElement.classList.contains('genshin-overlay-map-collapsed')).toBe(false);

    // 잘못된 상태 객체는 마지막 상태를 유지한다.
    api.applyCollapseState(null);
    expect(api.getState()).toEqual({ collapsed: true, hidden: true });

    api.applyCollapseState({ collapsed: false, hidden: false });
    expect(button?.style.display).toBe('flex');
    expect(button?.textContent).toBe('◀');
    expect(button?.title).toBe('지도 창 접기');

    const brokenDocument = {
      getElementById: () => { throw new Error('dom broken'); },
      createElement: () => { throw new Error('dom broken'); },
      documentElement: { classList: new FakeClassList() },
    };
    const broken = loadCollapseScript(brokenDocument, vi.fn());
    expect(broken.installCollapseButton()).toBeNull();
    expect(() => broken.applyCollapseState({ collapsed: true, hidden: false })).not.toThrow();
  });
});

