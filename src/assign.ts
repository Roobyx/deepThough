import type { NameEntry } from './types.js';

/** Case- and whitespace-insensitive form used for every comparison. */
export function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * Reads an exclusion list from a query parameter or a JSON body.
 *
 * A caller may send `exclude=a,b`, repeated `exclude` parameters (already
 * flattened by the caller), or a JSON array. Anything else is ignored rather
 * than failing the request: an exclusion list is advisory, and a service asking
 * for a name should not be turned away because it sent the wrong shape.
 */
export function parseExclude(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }
  return [];
}

function unit(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999999, Math.max(0, value));
}

/**
 * Picks a name nobody in `exclude` is using and that is not `current`.
 *
 * The exclusions are best effort: when every name is taken the picker falls
 * back to avoiding only `current`, and then to the whole pool. A duplicate is
 * still a distinct identity for a caller that keeps its own hidden tag, so
 * refusing to answer would be worse than repeating a name.
 */
export function pickName(
  entries: readonly NameEntry[],
  exclude: Iterable<string> = [],
  current: string | null = null,
  random: () => number = Math.random,
): NameEntry {
  if (entries.length === 0) throw new Error('the name catalog is empty');

  const taken = new Set<string>();
  for (const name of exclude) {
    const key = normalizeName(name);
    if (key !== '') taken.add(key);
  }
  const own = current === null ? null : normalizeName(current);

  const free = entries.filter((entry) => {
    const key = entry.name.toLowerCase();
    return key !== own && !taken.has(key);
  });
  const withoutOwn = entries.filter((entry) => entry.name.toLowerCase() !== own);
  const candidates = free.length > 0 ? free : withoutOwn.length > 0 ? withoutOwn : entries;

  const index = Math.floor(unit(random) * candidates.length);
  const chosen = candidates[index];
  if (chosen) return chosen;
  const first = candidates[0];
  if (first) return first;
  throw new Error('the name catalog is empty');
}
