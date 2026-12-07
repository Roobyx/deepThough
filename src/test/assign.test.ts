import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseExclude, pickName } from '../assign.js';
import type { NameEntry } from '../types.js';

function entry(name: string): NameEntry {
  return {
    name,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    npcId: 1,
    boss: false,
    image: `/images/${name.toLowerCase()}.svg`,
    imageKind: 'avatar',
    source: 'test',
  };
}

const pool = [entry('Ragnaros'), entry('Onyxia'), entry('CThun'), entry('Garr')];

describe('pickName', () => {
  it('picks deterministically from the free names', () => {
    assert.equal(pickName(pool, [], null, () => 0).name, 'Ragnaros');
    assert.equal(pickName(pool, [], null, () => 0.99).name, 'Garr');
  });

  it('avoids every excluded name and the current one', () => {
    const picked = pickName(pool, ['Ragnaros', 'Onyxia'], 'Garr', () => 0);
    assert.equal(picked.name, 'CThun');
  });

  it('falls back to avoiding only the current name when all are excluded', () => {
    const picked = pickName(
      pool,
      pool.map((item) => item.name),
      'Ragnaros',
      () => 0,
    );
    assert.notEqual(picked.name, 'Ragnaros');
  });

  it('ignores case and whitespace in exclusions', () => {
    const picked = pickName(pool, ['  ragnaros ', 'ONYXIA'], null, () => 0);
    assert.equal(picked.name, 'CThun');
  });

  it('refuses an empty catalog', () => {
    assert.throws(() => pickName([]), /empty/);
  });
});

describe('parseExclude', () => {
  it('accepts a comma separated string', () => {
    assert.deepEqual(parseExclude('a, b,,c'), ['a', 'b', 'c']);
  });

  it('accepts an array of strings', () => {
    assert.deepEqual(parseExclude(['a', 2, 'b']), ['a', 'b']);
  });

  it('ignores anything else', () => {
    assert.deepEqual(parseExclude(null), []);
    assert.deepEqual(parseExclude({}), []);
  });
});
