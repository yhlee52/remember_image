import { DurableObject } from 'cloudflare:workers';

// Build a fresh WebP from one frame and its optional alpha plane. No EXIF, XMP,
// color profile, original RIFF header or padding crosses the boundary.
export function cleanWebP(buffer, edge) {
  const bytes = new Uint8Array(buffer);
  const data = new DataView(buffer);
  const word = at => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 20 || word(0) !== 'RIFF' || word(8) !== 'WEBP' ||
      data.getUint32(4, true) !== bytes.length - 8) throw Error('riff');
  let frame, alpha, hasAlpha = false;
  const seen = new Set();
  for (let i = 12; i < bytes.length;) {
    const name = word(i);
    if (seen.has(name) || !['VP8X', 'VP8 ', 'ALPH', 'EXIF', 'XMP ', 'ICCP'].includes(name)) throw Error('layout');
    seen.add(name);
    const size = data.getUint32(i + 4, true);
    const start = i + 8;
    i = start + size + size % 2;
    if (i > bytes.length) throw Error('size');
    if (name === 'VP8X') {
      if (start !== 20 || size !== 10 || (bytes[start] & ~0x3c)) throw Error('flags');
      hasAlpha = !!(bytes[start] & 0x10);
    }
    if (name === 'ALPH') {
      if (!hasAlpha || frame || !size) throw Error('alpha');
      alpha = bytes.subarray(start,start+size);
    }
    if (name !== 'VP8 ') continue;
    const tag = data.getUint32(start, true) & 0xffffff;
    const fits = at => data.getUint16(at, true) > 0 && data.getUint16(at, true) <= edge;
    if (size <= 10 || (tag & 0x11) !== 0x10 || (tag >>> 5) + 10 >= size ||
        bytes[start + 3] !== 0x9d || data.getUint16(start + 4) !== 0x012a ||
        !fits(start + 6) || !fits(start + 8)) throw Error('frame');
    frame = bytes.subarray(start, start + size);
  }
  if (!frame || hasAlpha !== !!alpha) throw Error('missing');
  const offset = alpha ? 30 + 8 + alpha.length + alpha.length%2 : 12;
  const copy = new Uint8Array(offset + 8 + frame.length + frame.length % 2);
  const header = new DataView(copy.buffer);
  const encode = s => new TextEncoder().encode(s);
  copy.set(encode('RIFF    WEBP'));
  if (alpha) {
    copy.set(encode('VP8X'),12);
    header.setUint32(16,10,true);
    copy[20] = 0x10;
    header.setUint16(24,frame[6]+256*frame[7]-1,true);
    header.setUint16(27,frame[8]+256*frame[9]-1,true);
    copy.set(encode('ALPH'),30);
    header.setUint32(34,alpha.length,true);
    copy.set(alpha,38);
  }
  header.setUint32(4, copy.length - 8, true);
  copy.set(encode('VP8 '),offset);
  header.setUint32(offset+4,frame.length,true);
  copy.set(frame, offset+8);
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

function staticFormat(src) {
  const d = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const word = i => String.fromCharCode(...src.subarray(i,i+4));
  const png = src.length >= 33 && d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a;
  const webp = src.length >= 20 && word(0) === 'RIFF' && word(8) === 'WEBP' && d.getUint32(4,true) === src.length - 8;
  if (!png && !webp) return '';
  let image = false;
  for (let i = png ? 8 : 12; i < src.length;) {
    if (i + 8 > src.length) return '';
    const type = word(i + (png ? 4 : 0));
    const n = d.getUint32(i + (png ? 0 : 4), webp);
    if (['acTL','fcTL','fdAT','ANIM','ANMF'].includes(type) || (type === 'VP8X' && (src[i+8] & 2))) return 'animated';
    if (png ? type === 'IDAT' : ['VP8 ','VP8L'].includes(type)) image = true;
    i += png ? n + 12 : n + 8 + n%2;
    if (i > src.length) return '';
    if (png && type === 'IEND') return image ? 'png' : '';
  }
  return webp && image ? 'webp' : '';
}

export async function convert(env, original) {
    const src = new Uint8Array(original);
    const jpeg = src[0] === 255 && src[1] === 216 && src[2] === 255;
    const heic = /^ftyp(heic|heix|mif1)$/.test(String.fromCharCode(...src.subarray(4, 12)));
    const format = jpeg ? 'jpg' : heic ? 'heic' : staticFormat(src);
    if (!format || format === 'animated') return { error: format || 'format' };
    let pixels = src;
    if (jpeg) {
      const end = jpegEnd(src);
      if (!end) return { error: 'incomplete-jpeg' };
      pixels = src.subarray(0, end);
    } else if (heic && env.HEIC) {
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
      return { format, view: await make(2048), thumb: await make(480) };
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
