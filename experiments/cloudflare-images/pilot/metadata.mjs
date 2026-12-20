import exifr from 'exifr';

export function validDate(s) {
  if (!s) return s === '';
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?)?)?$/.exec(s);
  if (!m || +m[1] < 1) return false;
  const y = +m[1], month = +(m[2] ?? 1), day = +(m[3] ?? 1);
  const leap = y%4 === 0 && (y%100 !== 0 || y%400 === 0);
  return month >= 1 && month <= 12 && day >= 1 &&
    day <= [31,leap?29:28,31,30,31,30,31,31,30,31,30,31][month-1] &&
    +(m[4] ?? 0) < 24 && +(m[5] ?? 0) < 60 && +(m[6] ?? 0) < 60;
}
export function validPin(pin) {
  return Array.isArray(pin) && pin.length === 2 && pin.every(Number.isFinite) &&
    Math.abs(pin[0]) <= 90 && Math.abs(pin[1]) <= 180;
}

export async function metadata(original) {
  const auto = { date: '', pin: null };
  try {
    const tags = await exifr.parse(new Uint8Array(original), {
      gps: true, exif: true, translateValues: false, reviveValues: false,
      pick: ['DateTimeOriginal','CreateDate','GPSLatitude','GPSLatitudeRef','GPSLongitude','GPSLongitudeRef'],
    });
    const match = /^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/.exec(tags?.DateTimeOriginal || tags?.CreateDate || '');
    if (match) {
      const date = `${match[1]}-${match[2]}-${match[3]}T${match[4]}`;
      if (validDate(date)) auto.date = date;
    }
    const point = [tags?.latitude,tags?.longitude];
    if (validPin(point)) auto.pin = point;
  } catch {
    // The original is still useful. Never infer a date or location.
    auto.unreadable = true;
  }
  return auto;
}
