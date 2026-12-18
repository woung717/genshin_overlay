/** Shared finite-number guards used by validation and geometry helpers. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function finiteInteger(value: unknown): number | null {
  return isFiniteNumber(value) ? Math.trunc(value) : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function nonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isSafeIntegerValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export function isNullablePositiveInt(value: unknown): value is number | null {
  return value === null || positiveInt(value);
}

export function isOptionalPositiveInt(value: unknown): value is number | undefined {
  return value === undefined || positiveInt(value);
}

export function isOptionalNullablePositiveInt(value: unknown): value is number | null | undefined {
  return value === undefined || isNullablePositiveInt(value);
}
