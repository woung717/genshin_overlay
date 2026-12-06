/** Keep GPU objects alive across camera updates; destroy only removed markers. */
export function reconcileMarkers<T>(pool: Map<string, T>, keys: Iterable<string>, create: (key: string) => T, destroy: (value: T) => void): void {
  const wanted = new Set(keys);
  for (const [key, value] of pool) if (!wanted.has(key)) { destroy(value); pool.delete(key); }
  for (const key of wanted) if (!pool.has(key)) pool.set(key, create(key));
}
