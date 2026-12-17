/** Shared finite-number guards used by validation and geometry helpers. */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function finiteInteger(value: unknown): number | null {
  return isFiniteNumber(value) ? Math.trunc(value) : null;
}
