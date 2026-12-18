// storeSync 이벤트 payload 정규화 공용 헬퍼.
export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecordValue(value) ? value : {};
}

export function isFiniteNumberValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function finiteOrNull(value: unknown): number | null {
  if (isFiniteNumberValue(value)) return value;
  return null;
}

export function finiteOr(value: unknown, fallback: number): number {
  if (isFiniteNumberValue(value)) return value;
  return fallback;
}

export function positiveFiniteOr(value: unknown, fallback: number): number {
  if (isFiniteNumberValue(value) && value > 0) return value;
  return fallback;
}

export function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return value;
  return null;
}

export function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  return undefined;
}

export function safePositiveIntOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  return null;
}

export function safeNonNegativeIntOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  return null;
}

export function nonNegativeRoundedOr(value: unknown, fallback: number): number {
  if (isFiniteNumberValue(value)) return Math.max(0, Math.round(value));
  return fallback;
}

export function stringOrNull(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return null;
}

export function nonEmptyStringOrNull(value: unknown): string | null {
  if (typeof value === 'string' && value) return value;
  return null;
}

export function hasFiniteNumbers(raw: Record<string, unknown>, keys: string[]): boolean {
  for (const key of keys) {
    if (!isFiniteNumberValue(raw[key])) return false;
  }
  return true;
}

