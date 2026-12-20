import exifr from 'exifr';

interface Env {
  PROBE_TOKEN?: string;
  PROBE_HASHES: string;
  IMAGES: ImagesBinding;
}

const limit = 20_000_000;
const targets = new Map([
  ['/probe/view', { edge: 2048, quality: 82 }],
  ['/probe/thumb', { edge: 480, quality: 82 }],
  ['/probe/download', { edge: 3024, quality: 95 }],
]);

function reply(status: number, calls = 0, image?: ArrayBuffer, reason?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Probe-Transforms': String(calls),
  });
  if (image) headers.set('Content-Type', 'image/webp');
  if (reason) headers.set('X-Probe-Block', reason);
  return new Response(image ?? null, { status, headers });
}

// Never forward a provider's message or body. workerd also wraps upstream
// HTTP failures in a generic Images error (9523), so keep the status separate.
function transformFailure(stage: string, error: unknown) {
  const message = error instanceof Error ? error.message : '';
  const code = (error as ImagesError | undefined)?.code;
  const status = message.match(/^Unexpected error response ([45]\d\d):/)?.[1];
  const calls = stage === 'input' || stage === 'transform' ? 0 : 1;
  const response = reply(code === 9412 ? 422 : 502, calls, undefined, code === 9422 ? 'quota' : 'transform');
  const headers = response.headers;
  headers.set('X-Probe-Stage', stage);
  if (typeof code === 'number' && Number.isInteger(code) && code >= 9000 && code < 10000) {
    headers.set('X-Probe-Images-Code', String(code));
  }
  if (status) headers.set('X-Probe-Upstream', status);
  const categories: [RegExp, string][] = [
    [/not enabled|not activated|subscription|not entitled/i, 'activation'],
    [/access denied|unauthorized|forbidden|authentication|permission/i, 'access'],
    [/exceeded.*limit|too large|too big/i, 'limit'],
    [/invalid (?:image|input)|unsupported format|decode/i, 'image'],
    [/quality|output format|invalid (?:parameter|option|transform)/i, 'options'],
    [/timed? out|timeout/i, 'timeout'],
    [/network|disconnected|connection|fetch failed|socket/i, 'network'],
    [/stream|content-length|body (?:used|consumed)/i, 'stream'],
    [/binding .*not found|is not a function/i, 'binding'],
  ];
  const category = categories.find(([pattern]) => pattern.test(message))?.[1];
  headers.set('X-Probe-Category', category ?? (error instanceof TypeError ? 'type' : 'unknown'));
  return response;
}

async function readSource(request: Request, heic: boolean) {
  const length = request.headers.get('Content-Length');
  if (length !== null && !/^\d+$/.test(length)) return reply(400);
  if (Number(length) > limit) return reply(413);
  if (request.headers.get('Content-Type') !== (heic ? 'image/heic' : 'image/jpeg')) return reply(415);
  if (!request.body) return reply(400);

  const reader = request.body.getReader();
  const buffer = new Uint8Array(length === null ? limit : Number(length));
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > buffer.length) {
      await reader.cancel().catch(() => {});
      return reply(size + value.length > limit ? 413 : 400);
    }
    buffer.set(value, size);
    size += value.length;
  }
  if (length !== null && size !== buffer.length) return reply(400);
  return buffer.subarray(0, size);
}

// A JPEG decoder can accept truncated scans or ignore a second appended JPEG.
// Only accept the exact synthetic inputs generated for this run, even in R.
async function inspectSource(bytes: Uint8Array, hashes: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  let metadata = bytes;
  if (hashes.startsWith('heic:')) {
    // Only the exact HEVC sample decoded by make-heic.py. Its final EXIF
    // segment was compared byte for byte with the source before startup.
    const [, expected, length] = hashes.split(':');
    const size = Number(length);
    const start = bytes.length - size;
    if (expected !== hex || !Number.isInteger(size) || size < 14 || size > 65536 || start < 12 ||
        String.fromCharCode(...bytes.subarray(4, 12)) !== 'ftypheic' ||
        String.fromCharCode(...bytes.subarray(start, start + 6)) !== 'Exif\0\0') return;
    metadata = bytes.slice(start + 6);
  } else if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff ||
      bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9 || !hashes.split(',').includes(hex)) return;

  const tags = await exifr.parse(metadata, { translateValues: false, reviveValues: false });
  if (tags?.DateTimeOriginal !== '2024:03:09 14:07:05' ||
      tags.latitude !== 1.5 || tags.longitude !== 2.25 ||
      tags.Artist !== 'SYNTHETIC-71' || tags.Copyright !== 'TEST-ONLY-71') return;
  const width: number = tags.ExifImageWidth;
  const height: number = tags.ExifImageHeight;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return;
  if (tags.Orientation === 1) return { width, height };
  if (tags.Orientation === 6) return { width: height, height: width };
}

// The binding's EXIF-bearing output is always blocked. The separate copy
// experiment accepts only the synthetic copyright and basic image geometry.
async function inspectExif(payload: Uint8Array, signals: Set<string>) {
  try {
    if (payload.length > 65536) throw new Error();
    const prefix = String.fromCharCode(...payload.subarray(0, 6));
    const tiff = prefix === 'Exif\0\0' ? payload.subarray(6) : payload;
    const order = String.fromCharCode(...tiff.subarray(0, 4));
    if (order !== 'II*\0' && order !== 'MM\0*') throw new Error();
    const tags = await exifr.parse(tiff.slice(), { translateValues: false, reviveValues: false });
    if (!tags || !Object.keys(tags).length) throw new Error();
    signals.add('exif-read');
    if (tags.latitude === 1.5 && tags.longitude === 2.25) signals.add('gps-match');
    return tags.Copyright === 'TEST-ONLY-71' && (tags.Orientation ?? 1) === 1 &&
      Object.keys(tags).every(key => ['Copyright', 'Orientation', 'XResolution', 'YResolution',
        'ResolutionUnit', 'ExifImageWidth', 'ExifImageHeight'].includes(key));
  } catch {
    signals.add('exif-unreadable');
    return false;
  }
}

// Reuse the encoded VP8 chunk verbatim. Only the RIFF size changes in the
// 12-byte file header. Never copy the extended header or any EXIF bytes.
function copyFrame(buffer: ArrayBuffer, start: number, end: number) {
  const copy = new Uint8Array(12 + end - start);
  copy.set(new Uint8Array(buffer, 0, 12));
  copy.set(new Uint8Array(buffer, start, end - start), 12);
  new DataView(copy.buffer).setUint32(4, copy.length - 8, true);
  return copy.buffer;
}

// Only one opaque VP8 key frame can pass. Describe other layouts without
// returning the body, arbitrary FourCCs, or any original metadata values.
async function checkWebP(buffer: ArrayBuffer, width: number, height: number, edge: number,
    makeCopy = false): Promise<Response> {
  const data = new DataView(buffer);
  const chunks: string[] = [];
  const signals = new Set<string>();
  let dimensions = '';
  let canvas = '', vp8Start = 0, vp8End = 0, knownExif = false;
  function describe(response: Response, issue: string) {
    response.headers.set('X-Probe-WebP-Issue', issue);
    response.headers.set('X-Probe-WebP-Bytes', String(buffer.byteLength));
    response.headers.set('X-Probe-WebP-Chunks', chunks.join(','));
    response.headers.set('X-Probe-WebP-Signals', [...signals].join(','));
    if (dimensions) response.headers.set('X-Probe-WebP-Frame', dimensions);
    return response;
  }
  function reject(issue: string) {
    const response = reply(502, 1, undefined, 'unsafe-webp');
    response.headers.set('X-Probe-Stage', 'validate');
    return describe(response, issue);
  }
  if (buffer.byteLength < 12 || data.getUint32(0) !== 0x52494646 ||
      data.getUint32(8) !== 0x57454250) return reject('signature');
  if (data.getUint32(4, true) !== buffer.byteLength - 8) return reject('riff-size');

  const allowedNames = ['VP8 ', 'VP8L', 'VP8X', 'ICCP', 'ALPH', 'ANIM', 'ANMF',
    'EXIF', 'XMP ', 'IPTC', 'C2PA', 'JUMB'];
  for (let pos = 12; pos < buffer.byteLength;) {
    if (chunks.length >= 16) return reject('chunk-count');
    if (pos + 8 > buffer.byteLength) return reject('chunk-size');
    const name = String.fromCharCode(...new Uint8Array(buffer, pos, 4));
    chunks.push(allowedNames.includes(name) ? name.trimEnd() : 'other');
    const size = data.getUint32(pos + 4, true);
    const start = pos + 8;
    pos = start + size + size % 2;
    if (pos > buffer.byteLength) return reject('chunk-size');
    if (size % 2 && data.getUint8(pos - 1) !== 0) return reject('padding');
    if (name === 'EXIF') knownExif = await inspectExif(new Uint8Array(buffer, start, size), signals);
    // Only the EXIF feature bit may be set. The two 24-bit lengths are stored minus one.
    if (name === 'VP8X' && size === 10 && data.getUint32(start, true) === 8) {
      const length = (offset: number) => 1 + data.getUint16(offset, true) + 65536 * data.getUint8(offset + 2);
      canvas = length(start + 4) + 'x' + length(start + 7);
    }
    if (name === 'VP8 ' && size >= 10 && data.getUint8(start + 3) === 0x9d &&
        data.getUint16(start + 4) === 0x012a) {
      vp8Start = start - 8;
      vp8End = pos;
      dimensions = data.getUint16(start + 6, true) + 'x' + data.getUint16(start + 8, true);
    }
  }
  const text = new TextDecoder('latin1').decode(buffer);
  if (/SYNTHETIC-71/i.test(text)) signals.add('artist');
  if (/TEST-ONLY-71/i.test(text)) signals.add('copyright');
  if (/2024:03:09 14:07:05/.test(text)) signals.add('date');
  const otherMetadata = /<x:xmpmeta|http:\/\/ns\.adobe\.com\/xap\/|Photoshop 3\.0|c2pa/i.test(text);
  if (otherMetadata || /Exif\x00\x00/i.test(text)) signals.add('metadata-signature');
  if (makeCopy && chunks.join(',') === 'VP8X,VP8,EXIF' && dimensions && canvas === dimensions &&
      knownExif && !otherMetadata && signals.has('copyright') && !signals.has('artist') && !signals.has('date')) {
    // The new file must pass the original strict path. No retry or second transform.
    const checked = await checkWebP(copyFrame(buffer, vp8Start, vp8End), width, height, edge);
    if (checked.ok) {
      checked.headers.set('X-Probe-Copy', 'vp8');
      return describe(checked, 'metadata');
    }
  }
  if (chunks.some(name => ['EXIF', 'XMP', 'IPTC', 'C2PA', 'JUMB'].includes(name))) return reject('metadata');
  if (chunks.length !== 1 || chunks[0] !== 'VP8') return reject('layout');
  if (signals.size) return reject('marker');
  if (!dimensions) return reject('frame');
  const size = data.getUint32(16, true);
  const frame = data.getUint32(20, true) & 0xffffff;
  if ((frame & 0x11) !== 0x10 || (frame >>> 5) + 10 >= size) return reject('frame');
  const scale = Math.min(1, edge / Math.max(width, height));
  const fits = (actual: number, input: number) =>
    actual > 0 && actual <= Math.min(edge, input) && Math.abs(actual - input * scale) < 1;
  if (!fits(data.getUint16(26, true), width) || !fits(data.getUint16(28, true), height)) return reject('dimensions');
  const response = reply(200, 1, buffer);
  if (makeCopy) response.headers.set('X-Probe-Copy', 'direct');
  return response;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.PROBE_TOKEN?.trim() ||
        request.headers.get('Authorization') !== 'Bearer ' + env.PROBE_TOKEN) return reply(401);
    const target = targets.get(new URL(request.url).pathname);
    if (!target) return reply(404);
    if (request.method !== 'POST') return reply(405);

    let bytes, source;
    try {
      bytes = await readSource(request, env.PROBE_HASHES.startsWith('heic:'));
      if (bytes instanceof Response) return bytes;
      source = await inspectSource(bytes, env.PROBE_HASHES);
      if (!source) return reply(422);
    } catch {
      return reply(422);
    }

    const { edge, quality } = target;
    let stage = 'input';
    try {
      const input = env.IMAGES.input(new Response(bytes).body!);
      stage = 'transform';
      const resized = input.transform({ width: edge, height: edge, fit: 'scale-down' });
      stage = 'output';
      const result = await resized.output({ format: 'image/webp', quality });
      stage = 'response';
      const response = result.response();
      if (response.status !== 200 || response.headers.get('Content-Type') !== 'image/webp') {
        return reply(502, 1, undefined, 'format');
      }
      stage = 'read';
      const image = await response.arrayBuffer();
      stage = 'validate';
      return await checkWebP(image, source.width, source.height, edge, request.headers.get('X-Probe-Copy') === 'vp8');
    } catch (error) {
      return transformFailure(stage, error);
    }
  },
};
