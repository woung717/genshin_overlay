// HoYoLAB page 모듈 import 전에 필요한 최소 브라우저 전역 설정.
const EXAMPLE_ORIGIN = 'https://example.com';

export const windowObject: Record<string, unknown> = { top: {} };
const globals = globalThis as Record<string, unknown>;
globals.window = windowObject;
globals.location = { origin: EXAMPLE_ORIGIN };
globals.document = { querySelector: () => null, addEventListener: () => undefined };
