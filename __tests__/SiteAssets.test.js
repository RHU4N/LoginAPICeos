const express = require('express');
const request = require('supertest');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createSiteAssets, TYPES, MAX_BYTES } = require('../src/infrastructure/storage/SiteAssets');
const siteAssetRoutes = require('../src/interfaces/routes/SiteAssetRoutes');
const { uploadSiteAssets } = require('../scripts/upload-site-assets-blob.cjs');

const stream = (body) => new Response(body).body;
const serve = (blob) => {
  const app = express();
  app.use('/assets/site', siteAssetRoutes({ read: createSiteAssets({ provider: 'vercel-blob', blob }) }));
  return app;
};
function fakeBlob({ corrupt = false } = {}) {
  const store = new Map();
  return {
    store,
    get: jest.fn(async (name) => store.has(name)
      ? { statusCode: 200, stream: stream(store.get(name)), blob: { size: store.get(name).length, etag: '"v1"' } }
      : null),
    put: jest.fn(async (name, body) => { store.set(name, corrupt ? Buffer.from('x') : Buffer.from(body)); }),
  };
}

test('private Vercel Blob keeps the route contract, type and ETag', async () => {
  const blob = fakeBlob();
  blob.store.set('site/logo.png', Buffer.from('png-bytes'));
  const app = serve(blob);
  const res = await request(app).get('/assets/site/logo.png').expect(200);
  expect(res.headers['content-type']).toBe('image/png');
  expect(res.headers.etag).toBe('"v1"');
  expect(res.headers['cache-control']).toBe('public, max-age=3600');
  expect(Buffer.from(res.body).toString()).toBe('png-bytes');
  expect(blob.get.mock.calls[0][1].access).toBe('private');
  await request(app).get('/assets/site/image.png').expect(404);
  await request(app).get('/assets/site/other.png').expect(404);
});

test('oversized blobs and provider errors are rejected without leaking details', async () => {
  const big = { get: async () => ({ statusCode: 200, stream: stream('a'), blob: { size: MAX_BYTES + 1 } }) };
  await request(serve(big)).get('/assets/site/logo.png').expect(502);
  const lying = { get: async () => ({ statusCode: 200, stream: stream(Buffer.alloc(MAX_BYTES + 1)), blob: { size: 1 } }) };
  await request(serve(lying)).get('/assets/site/logo.png').expect(502);
  const failing = { get: async () => { throw new Error('token vercel_blob_rw_SECRET'); } };
  const res = await request(serve(failing)).get('/assets/site/logo.png').expect(502);
  expect(JSON.stringify(res.body)).not.toContain('SECRET');
});

test('provider selection: Azure stays the default', () => {
  expect(createSiteAssets({ account: undefined })).toBeNull();
  expect(() => createSiteAssets({ provider: 'other' })).toThrow('provider');
});

describe('upload script', () => {
  let dir;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ceos-assets-'));
    for (const name of Object.keys(TYPES)) await fs.writeFile(path.join(dir, name), `content of ${name}`);
    await fs.writeFile(path.join(dir, 'private.txt'), 'never uploaded');
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));
  const quiet = { log: () => {} };

  test('uploads only the 12 allowed files, verified, and is idempotent', async () => {
    const blob = fakeBlob();
    expect(await uploadSiteAssets(dir, { blob, ...quiet })).toEqual({ uploaded: 12, unchanged: 0 });
    expect(blob.store.size).toBe(12);
    expect(await uploadSiteAssets(dir, { blob, ...quiet })).toEqual({ uploaded: 0, unchanged: 12 });
    expect(blob.put).toHaveBeenCalledTimes(12);
  });
  test('does not silently replace different content', async () => {
    const blob = fakeBlob();
    blob.store.set('site/logo.png', Buffer.from('old'));
    await expect(uploadSiteAssets(dir, { blob, ...quiet })).rejects.toThrow('--overwrite');
    expect((await uploadSiteAssets(dir, { blob, overwrite: true, ...quiet })).uploaded).toBe(12);
  });
  test('fails on hash mismatch and on a missing file before uploading', async () => {
    await expect(uploadSiteAssets(dir, { blob: fakeBlob({ corrupt: true }), ...quiet })).rejects.toThrow('SHA-256');
    const blob = fakeBlob();
    await expect(uploadSiteAssets(os.tmpdir(), { blob, ...quiet })).rejects.toThrow('ausente');
    expect(blob.put).not.toHaveBeenCalled();
  });
});
