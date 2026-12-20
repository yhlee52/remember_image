export { Converter } from './image.mjs';

const capacity = 8_000_000_000;
const fail = status => { throw new Response(null, { status }); };

async function upload(req, env) {
  const key = req.headers.get('x-upload-id');
  if (!/^[a-f0-9-]{36}$/.test(key ?? '')) fail(400);
  const size = Number(req.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size < 1 || size > 20_000_000) fail(413);
  const original = await req.arrayBuffer();
  if (original.byteLength !== size) fail(400);
  const hash = await crypto.subtle.digest('SHA-256', original);
  const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  const old = await env.DB.prepare('SELECT id,digest,state FROM photos WHERE request=?').bind(key).first();
  if (old) {
    if (old.digest !== digest || old.state !== 'visible') fail(409);
    return Response.json({ id: old.id });
  }

  const id = crypto.randomUUID();
  let copies;
  try {
    copies = await env.CONVERTER.getByName(id).copies(original);
  } catch {
    fail(422);
  }
  if (!copies) fail(422);
  const { view, thumb, format } = copies;
  // Include the original, both copies, trash and pending writes in one reservation.
  const bytes = size + view.length + thumb.length;
  const result = await env.DB.prepare(`INSERT INTO photos
    SELECT ?,?,?,?,?,?,'saving' WHERE (SELECT COALESCE(SUM(bytes),0) FROM photos) + ? <= ?
    ON CONFLICT(request) DO NOTHING`)
    .bind(id, key, digest, Date.now(), bytes, format, bytes, capacity).run();
  if (!result.meta.changes) {
    if (await env.DB.prepare('SELECT id FROM photos WHERE request=?').bind(key).first()) fail(409);
    fail(507);
  }
  const keys = [id + '/original', id + '/view', id + '/thumb'];
  try {
    await env.PHOTOS.put(keys[1], view);
    await env.PHOTOS.put(keys[2], thumb);
    await env.PHOTOS.put(keys[0], original, { sha256: digest });
  } catch {
    await env.PHOTOS.delete(keys);
    await env.DB.prepare("DELETE FROM photos WHERE id=? AND state='saving'").bind(id).run();
    fail(503);
  }
  await env.DB.prepare("UPDATE photos SET state='visible' WHERE id=? AND state='saving'").bind(id).run();
  return Response.json({ id }, { status: 201 });
}

async function route(req, env) {
  const url = new URL(req.url);
  if (url.hostname !== '127.0.0.1' || !env.PILOT_TOKEN) fail(403);
  const post = req.method === 'POST';
  if (!post && req.method !== 'GET') fail(405);
  const path = url.pathname;
  if (!path.startsWith('/api/')) return post ? fail(405) : env.ASSETS.fetch(req);
  if (req.headers.get('authorization') !== 'Bearer ' + env.PILOT_TOKEN) fail(401);
  if (post && req.headers.get('origin') !== url.origin) fail(403);

  if (path === '/api/photos') {
    if (post) return upload(req, env);
    const [list, totals] = await env.DB.batch([
      env.DB.prepare("SELECT id,created,state,format FROM photos WHERE state<>'saving' ORDER BY created DESC"),
      env.DB.prepare('SELECT COALESCE(SUM(bytes),0) AS used FROM photos'),
    ]);
    const { used } = totals.results[0];
    const warning = [95, 85, 70].find(n => used * 100 >= capacity * n) ?? 0;
    return Response.json({ photos: list.results, used, capacity, warning });
  }
  const match = /^\/api\/photos\/([a-f0-9-]{36})\/(thumb|view|original|trash|restore)$/.exec(path);
  if (!match) fail(404);
  const [, id, kind] = match;
  if (post && (kind === 'trash' || kind === 'restore')) {
    const trash = kind === 'trash';
    const result = await env.DB.prepare('UPDATE photos SET state=? WHERE id=? AND state=?')
      .bind(trash ? 'trash' : 'visible', id, trash ? 'visible' : 'trash').run();
    if (!result.meta.changes) fail(404);
    return Response.json({});
  }
  if (post || !['thumb', 'view', 'original'].includes(kind)) fail(405);
  const row = await env.DB.prepare("SELECT format,state FROM photos WHERE id=? AND state<>'saving'").bind(id).first();
  if (!row || (row.state === 'trash' && kind !== 'thumb')) fail(404);
  const file = await env.PHOTOS.get(id + '/' + kind);
  if (!file) fail(404);
  return new Response(file.body, { headers: kind === 'original' ? {
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; filename="photo-${id}.${row.format}"`,
  } : { 'content-type': 'image/webp' } });
}

export default {
  async fetch(req, env) {
    let result;
    try { result = await route(req, env); }
    catch (error) { result = error instanceof Response ? error : new Response(null, { status: 503 }); }
    const response = new Response(result.body, result);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    response.headers.set('Content-Security-Policy',
      "default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    return response;
  },
};
