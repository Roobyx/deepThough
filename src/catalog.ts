import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CatalogFile, ImageKind, NameEntry } from './types.js';

const IMAGE_KINDS: ReadonlySet<string> = new Set<ImageKind>(['journal', 'art', 'avatar']);
const MAX_NAME_CHARS = 80;

export interface Catalog {
  version: number;
  generatedAt: string;
  names: readonly NameEntry[];
  bySlug: ReadonlyMap<string, NameEntry>;
}

/** The catalog shipped with the service, unless an override names another. */
export function defaultCatalogPath(): string {
  return (
    process.env.DEEPTHOUGHT_CATALOG ?? fileURLToPath(new URL('../data/names.json', import.meta.url))
  );
}

function fail(index: number, why: string): never {
  throw new Error(`data/names.json entry ${index}: ${why}`);
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function parseEntry(value: unknown, index: number): NameEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(index, 'not an object');
  }
  const record = value as Record<string, unknown>;

  const name = record.name;
  if (typeof name !== 'string') fail(index, 'name is not a string');
  const trimmed = name.trim();
  if (trimmed === '' || trimmed !== name || [...name].length > MAX_NAME_CHARS) {
    fail(index, `name ${JSON.stringify(name)} is not a usable display name`);
  }
  if (hasControlCharacter(name))
    fail(index, `name ${JSON.stringify(name)} has a control character`);

  const slug = record.slug;
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    fail(index, `slug ${JSON.stringify(slug)} is not URL-safe`);
  }

  const npcId = record.npcId;
  if (npcId !== null && (typeof npcId !== 'number' || !Number.isInteger(npcId) || npcId <= 0)) {
    fail(index, 'npcId is neither a positive integer nor null');
  }

  if (typeof record.boss !== 'boolean') fail(index, 'boss is not a boolean');

  const image = record.image;
  if (typeof image !== 'string' || !image.startsWith('/images/') || image.includes('..')) {
    fail(index, `image ${JSON.stringify(image)} is not an /images/ path`);
  }

  if (typeof record.imageKind !== 'string' || !IMAGE_KINDS.has(record.imageKind)) {
    fail(index, `imageKind ${JSON.stringify(record.imageKind)} is unknown`);
  }

  if (typeof record.source !== 'string' || record.source.trim() === '') {
    fail(index, 'source is empty');
  }

  return {
    name,
    slug,
    npcId: npcId as number | null,
    boss: record.boss,
    image,
    imageKind: record.imageKind as ImageKind,
    source: record.source,
  };
}

/** Reads and validates a catalog file. Throws rather than serving a broken pool. */
export function loadCatalog(path: string = defaultCatalogPath()): Catalog {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read the name catalog at ${path}: ${String(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`the name catalog at ${path} is not an object`);
  }
  const file = parsed as Partial<CatalogFile>;
  if (file.version !== 1) throw new Error(`unsupported catalog version ${String(file.version)}`);
  if (typeof file.generatedAt !== 'string') throw new Error('the catalog has no generatedAt');
  if (!Array.isArray(file.names) || file.names.length === 0) {
    throw new Error('the catalog has no names');
  }

  const names: NameEntry[] = [];
  const bySlug = new Map<string, NameEntry>();
  const seenNames = new Set<string>();
  file.names.forEach((value, index) => {
    const entry = parseEntry(value, index);
    const nameKey = entry.name.toLowerCase();
    if (seenNames.has(nameKey)) fail(index, `duplicate name ${JSON.stringify(entry.name)}`);
    if (bySlug.has(entry.slug)) fail(index, `duplicate slug ${JSON.stringify(entry.slug)}`);
    seenNames.add(nameKey);
    bySlug.set(entry.slug, entry);
    names.push(entry);
  });

  return { version: file.version, generatedAt: file.generatedAt, names, bySlug };
}
