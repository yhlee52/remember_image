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

async function readJpeg(request: Request) {
  const length = request.headers.get('Content-Length');
  if (length !== null && !/^\d+$/.test(length)) return reply(400);
  if (Number(length) > limit) return reply(413);
  if (request.headers.get('Content-Type') !== 'image/jpeg') return reply(415);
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
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff ||
      bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  if (!hashes.split(',').includes(hex)) return;

  const tags = await exifr.parse(bytes, { translateValues: false, reviveValues: false });
  if (tags?.DateTimeOriginal !== '2024:03:09 14:07:05' ||
      tags.latitude !== 1.5 || tags.longitude !== 2.25 ||
      tags.Artist !== 'SYNTHETIC-71' || tags.Copyright !== 'TEST-ONLY-71') return;
  const width: number = tags.ExifImageWidth;
  const height: number = tags.ExifImageHeight;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return;
  if (tags.Orientation === 1) return { width, height };
  if (tags.Orientation === 6) return { width: height, height: width };
}

// Allow just one lossy, opaque VP8 key frame. Reject extended containers,
// ancillary chunks, trailing data, invalid padding and unexpected dimensions.
function safeWebP(buffer: ArrayBuffer, width: number, height: number, edge: number) {
  if (buffer.byteLength < 30) return false;
  const data = new DataView(buffer);
  const size = data.getUint32(16, true);
  if (data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57454250 ||
      data.getUint32(12) !== 0x56503820 || data.getUint32(4, true) !== buffer.byteLength - 8 ||
      size < 10 || 20 + size + (size % 2) !== buffer.byteLength ||
      (size % 2 && data.getUint8(20 + size) !== 0)) return false;
  const frame = data.getUint32(20, true) & 0xffffff;
  if ((frame & 0x11) !== 0x10 || (frame >>> 5) + 10 >= size ||
      data.getUint8(23) !== 0x9d || data.getUint16(24) !== 0x012a) return false;
  const scale = Math.min(1, edge / Math.max(width, height));
  const fits = (actual: number, input: number) =>
    actual > 0 && actual <= Math.min(edge, input) && Math.abs(actual - input * scale) < 1;
  if (!fits(data.getUint16(26, true), width) || !fits(data.getUint16(28, true), height)) return false;
  return !/SYNTHETIC-71|TEST-ONLY-71|2024:03:09 14:07:05|Exif\x00\x00|<x:xmpmeta|Photoshop 3\.0|c2pa/i
    .test(new TextDecoder('latin1').decode(buffer));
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
      bytes = await readJpeg(request);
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
      if (!safeWebP(image, source.width, source.height, edge)) return reply(502, 1, undefined, 'unsafe-webp');
      return reply(200, 1, image);
    } catch (error) {
      return transformFailure(stage, error);
    }
  },
};
