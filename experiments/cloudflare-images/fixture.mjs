import sharp from 'sharp';
// One synthetic JPEG. No files, camera or location services are read.
export async function makePhoto() {
  const width = 3024,
    height = 2016;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0, k = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const shade = (x * 97 + y * 17 + ((x * y) % 487)) % 37;
      pixels[k++] = 35 + Math.floor(x / 25) + shade;
      pixels[k++] = 78 + Math.floor(y / 22) + shade;
      pixels[k++] = 110 + (((x >> 7) + (y >> 7)) % 2) * 38 + shade;
    }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .withExif({
      IFD0: { Artist: 'SYNTHETIC-71', Copyright: 'TEST-ONLY-71' },
      IFD2: { DateTimeOriginal: '2024:03:09 14:07:05' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '1/1 30/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '2/1 15/1 0/1',
      },
    })
    .jpeg({ quality: 90 })
    .toBuffer();
}

export function exactSize(jpeg, total) {
  const offset = jpeg.indexOf(Buffer.from([0xff, 0xda]));
  if (offset < 2) throw new Error('Missing SOS');
  let left = total - jpeg.length;
  if (left < 4) throw new Error('Fixture needs space for a segment');
  const extra = [];
  while (left) {
    const size = Math.min(left, 65537);
    const n = left > size && left - size < 4 ? size - 4 : size;
    const segment = Buffer.alloc(n);
    segment.writeUInt16BE(0xffef, 0);
    segment.writeUInt16BE(n - 2, 2);
    extra.push(segment);
    left -= n;
  }
  return Buffer.concat([jpeg.subarray(0, offset), ...extra, jpeg.subarray(offset)]);
}
