import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { checkLimit, hash, inspectCopy, inspectFixture, inspectJpeg } from './checks.mjs';
import { exactSize, makePhoto } from './fixture.mjs';
import { checkPorts, origin, withWorker } from './wrangler.mjs';

// Only synthetic fixtures, always Wrangler --local. Never send a file to a
// remote binding or accept a file path, URL or target from the command line.
const jpeg = await makePhoto();
const fixture = await inspectFixture(jpeg);
const token = crypto.randomUUID();
const inputs = [{ label: 'original', body: jpeg, kinds: ['view', 'thumb', 'download'], prepMs: 0 }];
for (const [width, quality] of [[2048, 90], [2048, 85], [480, 95]]) {
  const start = performance.now();
  // Keep synthetic EXIF on these test inputs so the existing checks still run.
  const body = await sharp(jpeg).resize(width).keepExif().jpeg({ quality }).toBuffer();
  const prepMs = Math.round(performance.now() - start);
  await inspectJpeg(body, width, width === 480 ? 320 : 1365);
  inputs.push({ label: width + '-q' + quality, body, prepMs, kinds: width === 480 ? ['thumb'] : ['view', 'thumb'] });
}

const sizes = { view: [2048, 1365], thumb: [480, 320], download: [3024, 2016] };
const original = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
const baseline = new Map();
const rows = [];

// Compare decoded RGB at the output dimensions with a single resize of the
// decoded original. PSNR measures pixel error, not subjective preference.
async function score(pixels, { width, height }) {
  const ref = await sharp(original.data, { raw: original.info })
    .resize(width, height, { fit: 'fill' }).raw().toBuffer();
  assert.equal(ref.length, pixels.length);
  let sum = 0;
  for (let i = 0; i < ref.length; i++) sum += (ref[i] - pixels[i]) ** 2;
  return sum === 0 ? 'identical' : Number((10 * Math.log10(255 ** 2 * ref.length / sum)).toFixed(2));
}

async function compare(localObject) {
  const cases = localObject ? [inputs[0]] : inputs;
  const hashes = cases.map(input => hash(input.body));
  const atLimit = localObject && exactSize(jpeg, 20_000_000);
  if (atLimit) hashes.push(hash(atLimit));
  await withWorker(false, token, hashes.join(','), async mode => {
    assert.equal(mode, 'local');
    console.log(localObject ? '로컬 Durable Object 검사' : '로컬 Worker 검사');
    async function submit(kind, body, status = 200, auth = token, forwarded = true) {
      const headers = { 'Content-Type': 'image/jpeg', 'X-Probe-Copy': 'vp8' };
      if (auth) headers.Authorization = 'Bearer ' + auth;
      const start = performance.now();
      const res = await fetch(origin + '/probe/' + kind, {
        method: 'POST', headers, body, duplex: 'half', redirect: 'error', signal: AbortSignal.timeout(60000),
      });
      const bytes = Buffer.from(await res.arrayBuffer());
      const elapsed = performance.now() - start;
      assert.equal(res.status, status);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert(!res.headers.has('access-control-allow-origin'));
      assert.equal(res.headers.get('x-probe-processor'), localObject && forwarded ? 'object' : null);
      assert.equal(res.headers.get('x-probe-transforms'), status === 200 ? '1' : '0');
      if (status !== 200) assert.equal(bytes.length, 0);
      else {
        assert.equal(res.headers.get('content-type'), 'image/webp');
        assert(['direct', 'vp8'].includes(res.headers.get('x-probe-copy')));
      }
      return { bytes, elapsed };
    }
    await submit('view', jpeg, 401, null, false);
    await submit('thumb', jpeg, 401, 'invalid', false);
    await submit('other', jpeg, 404, token, false);
    await submit('thumb', jpeg.subarray(0, -1), 422);
    if (atLimit) {
      await checkLimit(jpeg, atLimit, async (kind, body, status) => {
        // Only the streaming over-limit request should reach the object.
        const forwarded = status !== 413 || !Buffer.isBuffer(body);
        return (await submit(kind, body, status, token, forwarded)).bytes;
      });
    }

    for (const { label, body, prepMs, kinds } of cases) {
      for (const kind of kinds) {
        const { bytes } = await submit(kind, body);
        const { pixels, result } = await inspectCopy(bytes, ...sizes[kind]);
        if (localObject) assert(bytes.equals(baseline.get(kind)));
        else if (body === jpeg) baseline.set(kind, bytes);
        const times = [];
        for (let i = 0; i < 5; i++) {
          const sample = await submit(kind, body);
          assert(bytes.equals(sample.bytes));
          times.push(sample.elapsed);
        }
        rows.push({ path: localObject ? 'object' : 'worker', input: label, kind,
          inputBytes: body.length, prepMs, medianMs: Math.round(times.sort((a, b) => a - b)[2]),
          outputBytes: bytes.length, psnrDb: await score(pixels, result) });
      }
    }
  }, { localObject });
  await checkPorts();
}

await mkdir('results', { recursive: true });
const report = { phase: 'L', binding: 'local', runs: 5, warmup: 1, rows, edgeCpuMs: null };
try {
  await compare(false);
  await compare(true);
  assert.equal(hash(jpeg), fixture.sha256);
  Object.assign(report, { objectBytesMatched: true, authAndInputChecks: true,
    metadataClean: true, originalUnchanged: true, status: '통과' });
  console.table(rows);
  console.log('로컬 비교 통과 · Cloudflare 서버 CPU 미측정');
} catch (error) {
  report.status = '실패';
  console.error('로컬 비교 실패 · 완료한 항목 수', rows.length, error.diagnostic?.reason ?? '');
  process.exitCode = 1;
}
await writeFile('results/compare-local.json', JSON.stringify(report, null, 2) + '\n');
