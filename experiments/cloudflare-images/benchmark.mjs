import assert from 'node:assert/strict';
import sharp from 'sharp';
import { hash, inspectCopy } from './checks.mjs';
import { makePhoto } from './fixture.mjs';
import worker from './src/index.ts';

// No network or encoder in the timed section. Supply a fresh buffer each
// time because the Worker owns the ArrayBuffer returned by the binding.
const jpeg = await makePhoto();
const token = crypto.randomUUID();
const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'image/jpeg',
  'Content-Length': String(jpeg.length), 'X-Probe-Copy': 'vp8' };
const env = { PROBE_TOKEN: token, PROBE_HASHES: hash(jpeg) };
const median = values => Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3));

for (const [kind, width, height, quality] of [['view', 2048, 1365, 82], ['thumb', 480, 320, 82], ['download', 3024, 2016, 95]]) {
  const encoded = await sharp(jpeg).resize(width).withExif({ IFD0: { Copyright: 'TEST-ONLY-71' } })
    .webp({ quality }).toBuffer();
  const total = [], validation = [];
  let expected;
  for (let i = -5; i < 21; i++) {
    const request = new Request('http://127.0.0.1/probe/' + kind, { method: 'POST', headers, body: jpeg });
    const buffer = Uint8Array.from(encoded).buffer;
    let received;
    const result = {
      status: 200, headers: new Headers({ 'Content-Type': 'image/webp' }),
      async arrayBuffer() { received = performance.now(); return buffer; },
    };
    const IMAGES = {
      input(stream) { this.stream = stream; return this; },
      transform() { return this; },
      async output() {
        let size = 0;
        for await (const chunk of this.stream) size += chunk.length;
        assert.equal(size, jpeg.length);
        return { response: () => result };
      },
    };
    const start = performance.now();
    const response = await worker.fetch(request, { ...env, IMAGES });
    const end = performance.now();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-probe-copy'), 'vp8');
    const copy = Buffer.from(await response.arrayBuffer());
    if (!expected) {
      await inspectCopy(copy, width, height);
      expected = copy;
    }
    assert(copy.equals(expected));
    if (i >= 0) {
      total.push(end - start);
      validation.push(end - received);
    }
  }
  console.log({ kind, mockWebPBytes: encoded.length, runs: total.length,
    validationMedianMs: median(validation), mockWorkerMedianMs: median(total) });
}
