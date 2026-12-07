import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../catalog.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

describe('the shipped catalog', () => {
  const catalog = loadCatalog();

  it('holds the whole pool', () => {
    assert.ok(catalog.names.length >= 250, `only ${catalog.names.length} names`);
  });

  it('has no duplicate names or slugs', () => {
    assert.equal(
      new Set(catalog.names.map((entry) => entry.name.toLowerCase())).size,
      catalog.names.length,
    );
    assert.equal(catalog.bySlug.size, catalog.names.length);
  });

  it('has a non-empty image for every entry', () => {
    for (const entry of catalog.names) {
      const file = join(root, entry.image.replace(/^\//, ''));
      assert.ok(existsSync(file), `${entry.name} is missing ${entry.image}`);
      assert.ok(statSync(file).size > 0, `${entry.name} has an empty image`);
    }
  });

  it('keeps the journal art the service is built around', () => {
    const journal = catalog.names.filter((entry) => entry.imageKind === 'journal');
    assert.ok(journal.length >= 150, `only ${journal.length} journal images`);
  });
});
