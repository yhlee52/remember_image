import { DurableObject } from 'cloudflare:workers';

// Build a fresh WebP from the single opaque video frame. No EXIF, XMP,
// color profile, original RIFF header or padding crosses the boundary.
export function cleanWebP(buffer, edge) {
  const bytes = new Uint8Array(buffer);
  const data = new DataView(buffer);
  const word = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 20 || word(0) !== 'RIFF' || word(8) !== 'WEBP' ||
      data.getUint32(4, true) !== bytes.length - 8) throw Error('riff');
  let frame;
  const seen = new Set();
  for (let i = 12; i < bytes.length;) {
    const name = word(i);
    if (seen.has(name) || !['VP8X', 'VP8 ', 'EXIF', 'XMP ', 'ICCP'].includes(name)) throw Error('layout');
    seen.add(name);
    const size = data.getUint32(i + 4, true);
    const start = i + 8;
    i = start + size + size % 2;
    if (i > bytes.length) throw Error('size');
    if (name === 'VP8X' && (start !== 20 || size !== 10 || (bytes[start] & ~0x2c))) throw Error('flags');
    if (name !== 'VP8 ') continue;
    const tag = data.getUint32(start, true) & 0xffffff;
    const fits = at => data.getUint16(at, true) > 0 && data.getUint16(at, true) <= edge;
    if (size <= 10 || (tag & 0x11) !== 0x10 || (tag >>> 5) + 10 >= size ||
        bytes[start + 3] !== 0x9d || data.getUint16(start + 4) !== 0x012a ||
        !fits(start + 6) || !fits(start + 8)) throw Error('frame');
    frame = bytes.subarray(start, start + size);
  }
  if (!frame) throw Error('missing');
  const copy = new Uint8Array(20 + frame.length + frame.length % 2);
  copy.set(new TextEncoder().encode('RIFF    WEBPVP8 '));
  const header = new DataView(copy.buffer);
  header.setUint32(4, copy.length - 8, true);
  header.setUint32(16, frame.length, true);
  copy.set(frame, 20);
  return copy;
}

// Cameras may append padding, an HDR gain map or a motion clip. Locate the
// primary image's EOI, skipping length-delimited metadata (including embedded
// thumbnails), escaped entropy bytes, restart markers and progressive scans.
function jpegEnd(src) {
  let pos = 2, scan = false, sawScan = false;
  while (pos < src.length) {
    if (scan) pos = src.indexOf(0xff, pos);
    if (pos < 0 || src[pos] !== 0xff) return 0;
    while (src[pos] === 0xff) pos++;
    const marker = src[pos++];
    if (scan && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) continue;
    if (marker === 0xd9) return sawScan ? pos : 0;
    if (marker === 0 || marker === 0xd8 || pos + 2 > src.length) return 0;
    if (marker === 1) continue;
    const size = src[pos] * 256 + src[pos+1];
    if (size < 2 || pos + size > src.length) return 0;
    pos += size;
    scan = marker === 0xda;
    sawScan ||= scan;
  }
  return 0;
}

export async function convert(env, original) {
    const src = new Uint8Array(original);
    const jpeg = src[0] === 255 && src[1] === 216 && src[2] === 255;
    const heic = /^ftyp(heic|heix|mif1)$/.test(String.fromCharCode(...src.subarray(4, 12)));
    if (!jpeg && !heic) return { error: 'format' };
    let pixels = src;
    if (jpeg) {
      const end = jpegEnd(src);
      if (!end) return { error: 'incomplete-jpeg' };
      pixels = src.subarray(0, end);
    } else if (env.HEIC) {
      const preview = await env.HEIC.fetch('https://decoder.invalid/', { method: 'POST', body: src });
      if (!preview.ok) return { error: 'heic' };
      pixels = new Uint8Array(await preview.arrayBuffer());
    }
    const make = async edge => {
      const stream = new ReadableStream({ start(c) { c.enqueue(pixels); c.close(); } });
      const result = await env.IMAGES.input(stream)
        .transform({ width: edge, height: edge, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 82, anim: false });
      const response = result.response();
      if (!response.ok || response.headers.get('content-type') !== 'image/webp') throw Error('conversion');
      return cleanWebP(await response.arrayBuffer(), edge);
    };
    try {
      return { format: jpeg ? 'jpg' : 'heic', view: await make(2048), thumb: await make(480) };
    } catch (error) {
      if (error?.code === 9422) return { error: 'quota' };
      return { error: heic ? 'heic' : 'conversion' };
    }
}

export class Converter extends DurableObject {
  async copies(original) {
    return convert(this.env, original);
  }
}
