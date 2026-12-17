// 오버레이 입력 히트타깃 계산: 순수 사각형 기하 + 스크롤 컨테이너 절단.
// OverlayApp의 조작 대상 등록과 테스트가 같은 계산을 공유한다.
export interface Rect { x: number; y: number; width: number; height: number }

const EPSILON = 0.01;

export function isEmptyRect(rect: Rect | null): boolean {
  return !rect || rect.width <= EPSILON || rect.height <= EPSILON;
}

export function intersectRects(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return null;
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
}

/** 사각형 r에서 oc와 겹치는 부분을 뺀 나머지 조각들. */
export function subtractRect(r: Rect, oc: Rect): Rect[] {
  const core = intersectRects(r, oc);
  if (!core) return [r];
  const out: Rect[] = [];
  if (core.x - r.x > EPSILON) out.push({ x: r.x, y: r.y, width: core.x - r.x, height: r.height });
  if ((r.x + r.width) - (core.x + core.width) > EPSILON) out.push({ x: core.x + core.width, y: r.y, width: (r.x + r.width) - (core.x + core.width), height: r.height });
  if (core.y - r.y > EPSILON) out.push({ x: core.x, y: r.y, width: core.width, height: core.y - r.y });
  if ((r.y + r.height) - (core.y + core.height) > EPSILON) out.push({ x: core.x, y: core.y + core.height, width: core.width, height: (r.y + r.height) - (core.y + core.height) });
  return out;
}

export function subtractRects(r: Rect, occluders: Rect[]): Rect[] {
  let parts: Rect[] = [r];
  for (const oc of occluders) {
    const nextParts: Rect[] = [];
    for (const part of parts) nextParts.push(...subtractRect(part, oc));
    parts = nextParts;
    if (parts.length === 0) break;
  }
  return parts;
}

export function isScrollContainer(overflowY: string, overflowX: string): boolean {
  return /(auto|scroll|hidden|clip)/.test(`${overflowY}${overflowX}`);
}

export function clipRectToViewport(r: Rect | null, viewport: { width: number; height: number }): { rect: Rect | null; viewportClipped: boolean } {
  const before = r;
  const rect = intersectRects(r, { x: 0, y: 0, width: viewport.width, height: viewport.height });
  const viewportClipped = rect === null ? true : (rect.width * rect.height < (before?.width ?? 0) * (before?.height ?? 0) - EPSILON);
  return { rect, viewportClipped };
}

export interface ClippedElementRect { rect: Rect | null; scrollClipped: boolean; viewportClipped: boolean }

export interface ClipEnvironment {
  getStyle?: (el: Element) => { overflowY: string; overflowX: string };
  viewport?: { width: number; height: number };
  root?: Element | null;
}

const EMPTY_CLIP_ENV: ClipEnvironment = {};

interface ResolvedClipEnvironment {
  getStyle: (el: Element) => { overflowY: string; overflowX: string };
  viewport: { width: number; height: number };
  root: Element | null;
}

function resolveClipEnvironment(env: ClipEnvironment): ResolvedClipEnvironment {
  const getStyle = env.getStyle ? env.getStyle : (node: Element) => getComputedStyle(node);
  const viewport = env.viewport ? env.viewport : { width: window.innerWidth, height: window.innerHeight };
  const root = env.root === undefined ? document.documentElement : env.root;
  return { getStyle, viewport, root };
}

function clipAtScrollNode(
  node: HTMLElement,
  cur: Rect,
  getStyle: ResolvedClipEnvironment['getStyle'],
): { rect: Rect | null; scrollClipped: boolean; fullyClipped: boolean } {
  const cs = getStyle(node);
  if (!isScrollContainer(cs.overflowY, cs.overflowX)) {
    return { rect: cur, scrollClipped: false, fullyClipped: false };
  }
  const b = node.getBoundingClientRect();
  const next = intersectRects(cur, { x: b.x + node.clientLeft, y: b.y + node.clientTop, width: node.clientWidth, height: node.clientHeight });
  if (!next) return { rect: null, scrollClipped: true, fullyClipped: true };
  const reduced = next.width * next.height < cur.width * cur.height - EPSILON;
  return { rect: next, scrollClipped: reduced, fullyClipped: false };
}

/** 조상 스크롤 컨테이너와 뷰포트로 요소 rect를 절단한다. */
export function clipElementRect(el: HTMLElement, r: Rect | null, env: ClipEnvironment = EMPTY_CLIP_ENV): ClippedElementRect {
  const resolved = resolveClipEnvironment(env);
  let cur: Rect | null = r;
  let scrollClipped = false;
  let node: HTMLElement | null = el.parentElement;
  while (node && node !== resolved.root && cur) {
    const step = clipAtScrollNode(node, cur, resolved.getStyle);
    if (step.fullyClipped) return { rect: null, scrollClipped: true, viewportClipped: false };
    if (step.scrollClipped) scrollClipped = true;
    cur = step.rect;
    node = node.parentElement;
  }
  const clipped = clipRectToViewport(cur, resolved.viewport);
  return { rect: clipped.rect, scrollClipped, viewportClipped: clipped.viewportClipped };
}

export function rectInsideViewport(rect: Rect, viewport: { width: number; height: number }): boolean {
  return rect.x >= -EPSILON && rect.y >= -EPSILON
    && rect.x + rect.width <= viewport.width + EPSILON
    && rect.y + rect.height <= viewport.height + EPSILON
    && rect.width > 0 && rect.height > 0;
}

/** 패널 가림 사각형을 오버레이 창 기준 비율(0..1)로 정규화한다. */
export function occlusionFractions(panelRoots: Rect[], viewport: { width: number; height: number }): Rect[] {
  return panelRoots.map((r) => ({
    x: Math.max(0, r.x) / viewport.width,
    y: Math.max(0, r.y) / viewport.height,
    width: Math.min(r.width, viewport.width) / viewport.width,
    height: Math.min(r.height, viewport.height) / viewport.height,
  }));
}
