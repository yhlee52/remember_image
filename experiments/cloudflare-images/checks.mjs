import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import exifr from 'exifr';
import sharp from 'sharp';
import { exactSize } from './fixture.mjs';
import worker from './src/index.ts';

const reference = 'b9f61a6a11fd2871862e805d832bd51dfbc6b8705b5992e5f4152e901541e644';
const limit = 20_000_000;

export function hash(input) {
  return createHash('sha256').update(input).digest('hex');
}

export async function localSamples(jpeg, followup = false) {
  const rotation = sharp(jpeg).resize(900).withMetadata({ orientation: 6 });
  // Keep the original L fixture. Isolate rotation from ICC handling in R 08.
  if (followup) rotation.withIccProfile('srgb', { attach: false });
  const rotated = await rotation.jpeg().toBuffer();
  const atLimit = exactSize(jpeg, limit);
  if (followup) {
    const highPixels = await sharp(jpeg).resize(6000, 4000).keepExif().jpeg({ quality: 90 }).toBuffer();
    return { rotated, highPixels, atLimit };
  }
  return { atLimit, rotated, small: await sharp(jpeg).resize(240).keepExif().jpeg().toBuffer() };
}

export async function inspectJpeg(jpeg, w, h, orientation = 1) {
  const { format, width, height } = await sharp(jpeg).metadata();
  assert.deepEqual([format, width, height], ['jpeg', w, h]);
  assert(jpeg.length <= limit);
  const tags = await exifr.parse(jpeg, { reviveValues: false, translateValues: false });
  assert.deepEqual([tags.ExifImageWidth, tags.ExifImageHeight, tags.Orientation], [w, h, orientation]);
  assert(tags.DateTimeOriginal === '2024:03:09 14:07:05' &&
    tags.latitude === 1.5 && tags.longitude === 2.25 &&
    tags.Artist === 'SYNTHETIC-71' && tags.Copyright === 'TEST-ONLY-71');
  return { bytes: jpeg.length, width, height, orientation, sampleMetadataMatched: true };
}

export async function inspectFixture(jpeg) {
  const { width, height } = await inspectJpeg(jpeg, 3024, 2016);
  const sha256 = hash(jpeg);
  return { bytes: jpeg.length, width, height, sha256, matchesReference: sha256 === reference,
    sampleMetadataMatched: true };
}

export async function inspectFollowup(jpeg, { rotated, highPixels, atLimit }) {
  assert.equal(atLimit.length, limit);
  assert((await sharp(jpeg).raw().toBuffer()).equals(await sharp(atLimit).raw().toBuffer()));
  return {
    rotated: await inspectJpeg(rotated, 900, 600, 6),
    highPixels: await inspectJpeg(highPixels, 6000, 4000),
    atLimit: { ...await inspectJpeg(atLimit, 3024, 2016), samePixels: true },
  };
}

// Only the optional HEIC test uses the isolated encoder. Neither an input
// file nor a caller-supplied path is accepted.
export async function heicSample(jpeg, token) {
  const python = process.platform === 'win32' ? '.probe-heic/Scripts/python.exe' : '.probe-heic/bin/python';
  if (!existsSync(python)) throw new Error('missing HEIC encoder');
  const input = await sharp(jpeg).resize(900).keepExif().jpeg({ quality: 90 }).toBuffer();
  const info = await inspectJpeg(input, 900, 600);
  const { exif } = await sharp(input).metadata();
  const bytes = execFileSync(python, ['-I', 'make-heic.py'], {
    input, windowsHide: true, timeout: 30_000, maxBuffer: limit, stdio: 'pipe',
  });
  assert.equal(bytes.toString('latin1', 4, 12), 'ftypheic');
  assert(bytes.length <= limit && bytes.subarray(-exif.length).equals(exif));
  const hashes = 'heic:' + hash(bytes) + ':' + exif.length;

  // Prove that the Worker accepts exactly these bytes before any remote
  // request. Stop at input(), as the local simulator lacks HEVC support.
  let received;
  const submit = (body, type, allow) => worker.fetch(new Request('http://127.0.0.1/probe/thumb', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': type }, body,
  }), { PROBE_TOKEN: token, PROBE_HASHES: allow, IMAGES: {
    input(stream) { received = new Response(stream); throw new Error('local stop'); },
  } });
  assert.equal((await submit(bytes, 'image/jpeg', hashes)).status, 415);
  assert.equal((await submit(bytes, 'image/heic', hash(jpeg))).status, 415);
  assert.equal((await submit(bytes.subarray(0, -1), 'image/heic', hashes)).status, 422);
  assert.equal((await submit(bytes, 'image/heic', 'heic:' + hash(bytes) + ':20')).status, 422);
  const mixed = hash(jpeg) + ',' + hashes;
  assert.equal((await submit(bytes, 'image/jpeg', mixed)).status, 422);
  assert.equal((await submit(jpeg, 'image/heic', mixed)).status, 422);
  assert.equal((await submit(input, 'image/jpeg', mixed)).status, 422);
  assert.equal(received, undefined);
  for (const [body, type, allow] of [
    [bytes, 'image/heic', hashes], [bytes, 'image/heic', mixed], [jpeg, 'image/jpeg', mixed],
  ]) {
    const stopped = await submit(body, type, allow);
    assert.equal(stopped.headers.get('x-probe-stage'), 'input');
    assert(body.equals(Buffer.from(await received.arrayBuffer())));
  }
  return { bytes, hashes, info: { ...info, bytes: bytes.length, format: 'HEIC', decoded: true, workerInput: true } };
}

// Independent decoder and metadata check. Don't reuse the Worker's verdict.
export async function inspectCopy(bytes, width, height) {
  const image = sharp(bytes, { failOn: 'warning' });
  const meta = await image.metadata();
  assert.equal(meta.format, 'webp');
  const { info, data } = await image.raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, width);
  // 2016 * 2048 / 3024 = 1365.333... The short edge may round up.
  assert(info.height === height || (width === 2048 && height === 1365 && info.height === 1366));
  assert(!meta.exif && !meta.xmp && !meta.iptc && !meta.icc && !meta.orientation);
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 16), 'WEBPVP8 ');
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
  const payload = bytes.readUInt32LE(16);
  assert.equal(20 + payload + (payload % 2), bytes.length);
  for (const marker of ['SYNTHETIC-71', 'TEST-ONLY-71', '2024:03:09 14:07:05',
    'Exif\0\0', 'http://ns.adobe.com/xap/', 'Photoshop 3.0', 'c2pa']) {
    assert(!bytes.includes(marker));
  }
  const result = { width, height: info.height, bytes: bytes.length, metadataClean: true };
  if (info.height !== height) result.rounding = '2016 × 2048 / 3024 = 1365.333… → 1366';
  return { result, pixels: data };
}

// Compare simultaneous responses with distinct, independently decoded
// references. Keep the reference bytes in memory only for this check.
export async function checkLargeCopies(request) {
  const samples = ['highPixels', 'atLimit'];
  const references = new Map();
  const copies = {};
  async function check(sample, kind, concurrent = false) {
    const bytes = await request(sample, kind, concurrent);
    const size = kind === 'view' ? [2048, 1365] : [3024, 2016];
    const { result } = await inspectCopy(bytes, ...size);
    if (concurrent) {
      assert(bytes.equals(references.get(sample)), 'concurrent download differs from its reference');
    } else if (kind === 'download') references.set(sample, bytes);
    copies[sample + '-' + (concurrent ? 'concurrent' : kind)] = result;
  }

  for (const kind of ['view', 'download']) {
    for (const sample of samples) await check(sample, kind);
  }
  assert(!references.get('highPixels').equals(references.get('atLimit')), 'indistinguishable references');
  // Wait for both in-flight requests before closing the Worker on failure.
  const pair = await Promise.allSettled(samples.map(sample => check(sample, 'download', true)));
  for (const response of pair) if (response.status === 'rejected') throw response.reason;
  return { copies, distinctReferences: true, concurrentMatched: true };
}

export async function checkLimit(jpeg, atLimit, request) {
  const pixels = await sharp(jpeg).raw().toBuffer();
  const over = exactSize(jpeg, limit + 1);
  for (const [input, size] of [[atLimit, limit], [over, limit + 1]]) {
    assert.equal(input.length, size);
    assert(pixels.equals(await sharp(input).raw().toBuffer()));
  }
  const bytes = await request('thumb', atLimit);
  await inspectCopy(bytes, 480, 320);
  await request('thumb', over, 413);
  // Streaming fetch omits Content-Length. Exercise the actual loopback transport.
  async function* chunks() {
    for (let i = 0; i < over.length; i += 65536) yield over.subarray(i, i + 65536);
  }
  await request('thumb', chunks(), 413);
  return { samePixels: true, atLimit: 200, over: 413, streamedOver: 413 };
}

export async function checkInputs(jpeg, request) {
  await request('thumb', Buffer.from('not a jpeg'), 422);
  await request('thumb', jpeg.subarray(0, -100), 422);
  await request('thumb', Buffer.concat([jpeg, jpeg]), 422);
  const damaged = Buffer.from(jpeg);
  damaged[1500] ^= 1;
  await request('thumb', damaged, 422);
  const brokenExif = Buffer.from(jpeg);
  brokenExif.fill(0, brokenExif.indexOf('Exif'), brokenExif.indexOf('Exif') + 4);
  await request('thumb', brokenExif, 422);
  await request('thumb', jpeg, 415, { type: 'text/plain' });
  await request('other', undefined, 404);
  await request('thumb', undefined, 405, { method: 'GET' });
}

// Force failure paths without adding any test endpoint to the Worker.
export async function checkGuards(jpeg, webp, token) {
  const url = 'http://127.0.0.1/probe/thumb';
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'image/jpeg' };
  let calls = 0;
  let output;
  let inputStream;
  const env = {
    PROBE_TOKEN: token,
    PROBE_HASHES: hash(jpeg),
    IMAGES: {
      input(stream) {
        calls++;
        inputStream = stream;
        return { transform: () => ({ output: () => output() }) };
      },
    },
  };
  async function denied(request, status, bindings = env) {
    const response = await worker.fetch(request, bindings);
    assert.equal(response.status, status);
    assert.equal(await response.text(), '');
    return response.headers;
  }

  for (const value of [undefined, '', ' ', 'different']) {
    const req = new Request(url, { method: 'POST', headers, body: jpeg });
    await denied(req, 401, { ...env, PROBE_TOKEN: value });
    assert(!req.bodyUsed);
  }
  const unconfigured = new Request(url, { method: 'POST', headers, body: jpeg });
  await denied(unconfigured, 422, { ...env, PROBE_HASHES: undefined });
  assert(!unconfigured.bodyUsed);
  const large = new Request(url, { method: 'POST', body: jpeg,
    headers: { ...headers, 'Content-Length': String(limit + 1) } });
  await denied(large, 413);
  assert(!large.bodyUsed);
  for (const length of [jpeg.length - 1, jpeg.length + 1]) {
    await denied(new Request(url, { method: 'POST', body: jpeg,
      headers: { ...headers, 'Content-Length': String(length) } }), 400);
  }
  const extraByte = new ReadableStream({
    start(controller) {
      controller.enqueue(jpeg);
      controller.enqueue(Uint8Array.of(0));
      controller.close();
    },
  });
  await denied(new Request(url, { method: 'POST', body: extraByte, duplex: 'half',
    headers: { ...headers, 'Content-Length': String(jpeg.length) } }), 400);
  let cancelled = false;
  let reads = 0;
  const stream = new ReadableStream({
    pull(controller) {
      reads++;
      if (reads > 2) throw new Error('read beyond the limit');
      controller.enqueue(new Uint8Array(reads === 1 ? limit : 1));
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  await denied(new Request(url, { method: 'POST', headers, body: stream, duplex: 'half' }), 413);
  assert(cancelled && reads === 2);
  assert.equal(calls, 0);

  // Check EXIF parsing independently of the hash guard.
  const noExif = await sharp(jpeg).jpeg().toBuffer();
  await denied(new Request(url, { method: 'POST', headers, body: noExif }), 422,
    { ...env, PROBE_HASHES: hash(noExif) });
  assert.equal(calls, 0);

  // The simulator's encoded bytes alone don't prove the requested quality.
  for (const [kind, edge, quality] of [['view', 2048, 82], ['thumb', 480, 82], ['download', 3024, 95]]) {
    let observed;
    const IMAGES = {
      input() { return this; },
      transform(resize) { observed = { resize }; return this; },
      output(encoding) {
        observed.encoding = encoding;
        throw new Error('simulated transform failure');
      },
    };
    const req = new Request('http://127.0.0.1/probe/' + kind, { method: 'POST', headers, body: jpeg });
    const rejected = await denied(req, 502, { ...env, IMAGES });
    assert.equal(rejected.get('x-probe-stage'), 'output');
    assert.deepEqual(observed, {
      resize: { width: edge, height: edge, fit: 'scale-down' },
      encoding: { format: 'image/webp', quality },
    });
  }

  // Provider text can contain sensitive values. Only diagnostic labels and
  // the numeric Images / upstream HTTP codes may cross the response boundary.
  const failure = Object.assign(new Error('Unexpected error response 403: forbidden ' + token), { code: 9523 });
  const diagnostic = async binding => denied(
    new Request(url, { method: 'POST', headers, body: jpeg }), 502, { ...env, IMAGES: binding });
  const beforeOutput = await diagnostic({ input() { throw new Error('binding not found'); } });
  assert.equal(beforeOutput.get('x-probe-stage'), 'input');
  assert.equal(beforeOutput.get('x-probe-transforms'), '0');
  const blocked = await diagnostic({
    input() { return this; },
    transform() { return this; },
    output() { throw failure; },
  });
  assert.equal(blocked.get('x-probe-transforms'), '1');
  assert.equal(blocked.get('x-probe-images-code'), '9523');
  assert.equal(blocked.get('x-probe-upstream'), '403');
  assert.equal(blocked.get('x-probe-category'), 'access');
  assert(!JSON.stringify([...blocked]).includes(token));

  const bad = [[jpeg, 'signature'], [webp.subarray(0, -1), 'riff-size']];
  for (const name of ['EXIF', 'XMP ', 'IPTC', 'C2PA', 'JUMB', 'ICCP', 'JUNK']) {
    const chunk = Buffer.concat([Buffer.from(name), Buffer.alloc(4)]);
    const copy = Buffer.concat([webp, chunk]);
    copy.writeUInt32LE(copy.length - 8, 4);
    bad.push([copy, ['ICCP', 'JUNK'].includes(name) ? 'layout' : 'metadata']);
  }
  // Test every alignment at the end of the compressed payload. A marker
  // in VP8 is forbidden even if that same signal is expected in EXIF.
  function markedFrames(source, payloadEnd) {
    const cases = [];
    for (const marker of ['sYNtheTIC-71', 'TeSt-OnLy-71', '2024:03:09 14:07:05', 'eXiF\0\0',
      '<X:xmPmeTA', 'http://NS.Adobe.Com/XAP/', 'pHotoSHop 3.0', 'c2Pa']) {
      for (const gap of [0, 1, 2]) {
        const copy = Buffer.from(source);
        copy.write(marker, payloadEnd - marker.length - gap, 'latin1');
        cases.push(copy);
      }
    }
    return cases;
  }
  for (const copy of markedFrames(webp, 20 + webp.readUInt32LE(16))) bad.push([copy, 'marker']);
  const invalidSize = Buffer.from(webp);
  invalidSize.writeUInt32LE(0xffffffff, 16);
  const invalidFrame = Buffer.from(webp);
  invalidFrame[23] = 0;
  const wrongWidth = Buffer.from(webp);
  wrongWidth.writeUInt16LE(479, 26);
  const badPad = Buffer.concat([webp, Buffer.from([74, 85, 78, 75, 1, 0, 0, 0, 1, 1])]);
  badPad.writeUInt32LE(badPad.length - 8, 4);
  bad.push([invalidSize, 'chunk-size'], [invalidFrame, 'frame'], [wrongWidth, 'dimensions'], [badPad, 'padding']);

  // Real, decodable WebP fixtures for two distinct kinds of metadata retention.
  const copyright = await sharp(jpeg).resize(480).withExif({ IFD0: { Copyright: 'TEST-ONLY-71' } }).webp().toBuffer();
  const allExif = await sharp(jpeg).resize(480).keepExif().webp().toBuffer();
  bad.push([copyright, 'metadata'], [allExif, 'metadata']);
  for (const [bytes, issue] of bad) {
    output = () => ({ response: () => new Response(bytes, { headers: { 'Content-Type': 'image/webp' } }) });
    const info = await denied(new Request(url, { method: 'POST', headers, body: jpeg }), 502);
    assert.equal(info.get('x-probe-block'), 'unsafe-webp');
    assert.equal(info.get('x-probe-stage'), 'validate');
    assert.equal(info.get('x-probe-webp-issue'), issue);
    assert.equal(info.get('x-probe-webp-bytes'), String(bytes.length));
    assert(!/SYNTHETIC-71|TEST-ONLY-71|2024:03:09|JUNK/.test(JSON.stringify([...info])));
    if (bytes === copyright || bytes === allExif) {
      assert.equal(info.get('x-probe-webp-chunks'), 'VP8X,VP8,EXIF');
      assert.equal(info.get('x-probe-webp-frame'), '480x320');
      const signals = info.get('x-probe-webp-signals').split(',');
      assert(signals.includes('exif-read') && signals.includes('copyright'));
      for (const tag of ['gps-match', 'artist', 'date']) assert.equal(signals.includes(tag), bytes === allExif);
    }
  }
  assert.equal(calls, bad.length);

  // The opt-in experiment must preserve the exact compressed frame and block
  // unexpected metadata, even when a valid frame could be extracted.
  const copyRequest = bytes => {
    output = () => ({ response: () => new Response(bytes, { headers: { 'Content-Type': 'image/webp' } }) });
    return new Request(url, { method: 'POST', headers: { ...headers, 'X-Probe-Copy': 'vp8' }, body: jpeg });
  };
  const direct = await worker.fetch(copyRequest(webp), env);
  assert.equal(direct.headers.get('x-probe-copy'), 'direct');
  assert(webp.equals(Buffer.from(await direct.arrayBuffer())));
  for (const length of [null, jpeg.length]) {
    const req = copyRequest(webp);
    if (length) req.headers.set('Content-Length', String(length));
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(jpeg.subarray(0, 17));
        controller.enqueue(jpeg.subarray(17));
        controller.close();
      },
    });
    const res = await worker.fetch(new Request(req, { body, duplex: 'half' }), env);
    assert.equal(res.status, 200);
    assert(jpeg.equals(Buffer.from(await new Response(inputStream).arrayBuffer())));
    assert(webp.equals(Buffer.from(await res.arrayBuffer())));
  }

  const frameSize = copyright.readUInt32LE(34);
  const end = 38 + frameSize + frameSize % 2;
  assert.equal(copyright.toString('latin1', end, end + 4), 'EXIF');
  // Test EXIF both with the JPEG prefix used by sharp and with bare TIFF.
  const bare = Buffer.concat([copyright.subarray(0, end + 8), copyright.subarray(end + 14)]);
  bare.writeUInt32LE(bare.length - 8, 4);
  bare.writeUInt32LE(copyright.readUInt32LE(end + 4) - 6, end + 4);
  for (const source of [copyright, bare]) {
    const res = await worker.fetch(copyRequest(source), env);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('x-probe-transforms'), '1');
    assert.equal(res.headers.get('x-probe-copy'), 'vp8');
    assert.equal(res.headers.get('x-probe-webp-issue'), 'metadata');
    assert.equal(res.headers.get('x-probe-webp-bytes'), String(source.length));
    const bytes = Buffer.from(await res.arrayBuffer());
    assert(bytes.subarray(12).equals(source.subarray(30, end)));
    const { pixels } = await inspectCopy(bytes, 480, 320);
    assert(pixels.equals(await sharp(source).raw().toBuffer()));
  }
  const extra = Buffer.concat([bare, Buffer.from('XMP \0\0\0\0')]);
  extra.writeUInt32LE(extra.length - 8, 4);
  const malformed = [extra, ...markedFrames(bare, 38 + frameSize)];
  for (const offset of [20, 24, 38, end + 8]) {
    const damaged = Buffer.from(bare);
    damaged[offset] ^= 1;
    malformed.push(damaged);
  }
  const leakedMarker = Buffer.from(bare);
  leakedMarker.write('TEST-ONLY-71', 52);
  const wrongScale = Buffer.from(bare);
  wrongScale.writeUIntLE(478, 24, 3); // canvas and frame agree, but the requested size is wrong
  wrongScale.writeUInt16LE(479, 44);
  const hidden = Buffer.concat([bare, Buffer.from('c2Pa')]);
  hidden.writeUInt32LE(hidden.length - 8, 4);
  hidden.writeUInt32LE(bare.readUInt32LE(end + 4) + 4, end + 4);
  malformed.push(leakedMarker, wrongScale, hidden);
  const blockedCopies = [...bad.map(([bytes]) => bytes).filter(bytes => bytes !== copyright), ...malformed];
  for (const bytes of blockedCopies) await denied(copyRequest(bytes), 502);
  assert.equal(calls, bad.length + 5 + blockedCopies.length);
  return { rejectedOutputs: bad.length, copyFrameUnchanged: true, rejectedCopies: blockedCopies.length,
    failedTransformsBlocked: 3, optionsMatched: true,
    authAndLimitCalls: 0, streamCancelled: true };
}

export async function checkOrientation({ small, rotated }, request) {
  await inspectCopy(await request('view', small), 240, 160);
  const { pixels } = await inspectCopy(await request('thumb', rotated), 320, 480);
  await checkCorners(rotated, pixels);
  return { small: [240, 160], orientation6: [320, 480], cornersMatched: 4 };
}

export async function checkCorners(rotated, pixels) {
  // Compare all four corners against a clockwise turn of the stored pixels.
  const expected = await sharp(rotated).rotate(90).resize(320, 480).raw().toBuffer();
  for (const y of [20, 459]) {
    for (const x of [20, 299]) {
      const offset = (y * 320 + x) * 3;
      for (let c = offset; c < offset + 3; c++) assert(Math.abs(pixels[c] - expected[c]) < 20);
    }
  }
}
