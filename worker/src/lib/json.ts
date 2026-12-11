/**
 * Whether two JSON texts (or nulls) hold the same value. Postgres jsonb reorders object keys and changes
 * spacing, so text read back from it differs from JSON.stringify's for an equal value.
 */
export function sameJson(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  return a === b || deepEqual(JSON.parse(a), JSON.parse(b));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((v, i) => deepEqual(v, other[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}
