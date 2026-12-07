import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { type Catalog, loadCatalog } from '../catalog.js';
import { createApp } from '../server.js';
import type { NameEntry } from '../types.js';

const full = loadCatalog();
const sample = full.names.slice(0, 4);
const small: Catalog = {
  version: 1,
  generatedAt: full.generatedAt,
  names: sample,
  bySlug: new Map(sample.map((entry) => [entry.slug, entry])),
};

let server: Server;
let base: string;

before(async () => {
  server = createApp({ catalog: small });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

function first(): NameEntry {
  const entry = sample[0];
  if (!entry) throw new Error('the sample is empty');
  return entry;
}

describe('the deepThought API', () => {
  it('reports health', async () => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const body = await response.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.names, sample.length);
  });

  it('lists the catalog with absolute image URLs', async () => {
    const response = await fetch(`${base}/v1/names`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.count, sample.length);
    assert.equal(body.names[0].name, first().name);
    assert.ok(body.names[0].image_url.startsWith(`${base}/images/`));
  });

  it('serves one name by slug', async () => {
    const response = await fetch(`${base}/v1/names/${first().slug}`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.name, first().name);
  });

  it('returns 404 for an unknown slug', async () => {
    const response = await fetch(`${base}/v1/names/not-a-real-npc`);
    assert.equal(response.status, 404);
  });

  it('assigns a name that is neither excluded nor current', async () => {
    const excluded = sample.slice(0, 3).map((entry) => entry.name);
    const current = excluded[0];
    const target = sample[3];
    assert.ok(target);
    const response = await fetch(
      `${base}/v1/names/random?exclude=${encodeURIComponent(excluded.join(','))}&current=${encodeURIComponent(current ?? '')}`,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.name, target.name);
  });

  it('accepts an assign body', async () => {
    const target = sample[3];
    assert.ok(target);
    const response = await fetch(`${base}/v1/names/assign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exclude: sample.slice(0, 3).map((entry) => entry.name),
        current: sample[0]?.name,
      }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.name, target.name);
  });

  it('serves the art an entry points at', async () => {
    const image = await fetch(`${base}${first().image}`);
    assert.equal(image.status, 200);
    assert.match(image.headers.get('content-type') ?? '', /^image\//);
    assert.ok((await image.arrayBuffer()).byteLength > 0);
  });

  it('answers preflight requests', async () => {
    const response = await fetch(`${base}/v1/names`, { method: 'OPTIONS' });
    assert.equal(response.status, 204);
    assert.match(response.headers.get('access-control-allow-methods') ?? '', /POST/);
  });

  it('serves the gallery', async () => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
  });
});
