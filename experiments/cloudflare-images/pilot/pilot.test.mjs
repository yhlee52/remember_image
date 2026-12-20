import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { makePhoto } from '../fixture.mjs';
import { start } from './local.mjs';

test('운영자 앨범 · 비공개 접근, 등록, 원본 대조, 재시작, 휴지통과 복원', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memory-map-pilot-'));
  let pilot;
  const request = async (suffix = '', { body, key, token = pilot.token, origin = pilot.url.origin } = {}) => {
    const headers = { origin };
    if (token) headers.authorization = 'Bearer ' + token;
    if (key) headers['x-upload-id'] = key;
    return fetch(new URL('/api/photos' + suffix, pilot.url), {
      method: body !== undefined ? 'POST' : 'GET', headers, body,
    });
  };
  try {
    pilot = await start(directory);
    const previous = pilot.token;
    assert.equal((await fetch(pilot.url)).status, 200);
    assert.equal((await request('', { token: '' })).status, 401);
    const body = await makePhoto(), key = crypto.randomUUID();
    assert.equal((await request('', { key, body, origin: 'https://other.invalid' })).status, 403);
    assert.equal((await request('', { key, body: Buffer.from('invalid') })).status, 422);
    const added = await request('', { body, key });
    assert.equal(added.status, 201);
    const { id } = await added.json();
    assert.equal((await (await request('', { body, key })).json()).id, id);
    const listing = await (await request()).json();
    assert.equal(listing.photos.length, 1);
    assert.ok(listing.used > body.length);
    const path = '/' + id + '/';
    for (const [kind, width] of [['thumb', 480], ['view', 2048]]) {
      const response = await request(path + kind);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const copy = sharp(await response.arrayBuffer());
      const info = await copy.metadata();
      assert.equal(info.width, width);
      assert.equal(info.format, 'webp');
      assert.ok(!info.exif && !info.xmp && !info.iptc);
      await copy.raw().toBuffer();
    }
    await pilot.mf.dispose();
    pilot = undefined;
    pilot = await start(directory);
    assert.equal((await request(path + 'thumb', { token: previous })).status, 401);
    assert.equal((await request(path + 'original', { token: '' })).status, 401);
    assert.deepEqual(Buffer.from(await (await request(path + 'original')).arrayBuffer()), body);
    assert.equal((await request(path + 'trash', { body: '' })).status, 200);
    assert.equal((await request(path + 'view')).status, 404);
    assert.equal((await request(path + 'original')).status, 404);
    const trashed = await (await request()).json();
    assert.equal(trashed.photos[0].state, 'trash');
    assert.equal(trashed.used, listing.used);
    assert.equal((await request(path + 'restore', { body: '' })).status, 200);
    assert.deepEqual(Buffer.from(await (await request(path + 'original')).arrayBuffer()), body);
  } finally {
    await pilot?.mf.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
});
