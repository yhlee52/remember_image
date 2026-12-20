const fail = status => { throw new Response(null, { status }); };
export async function digest(bytes) {
  const out = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(out, b => b.toString(16).padStart(2, '0')).join('');
}

async function readBytes(req,limit) {
  if (!req.body) fail(400);
  const header = req.headers.get('content-length');
  if (header !== null) {
    const size = Number(header);
    if (!Number.isSafeInteger(size) || size < 1 || size > limit) fail(413);
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength !== size) fail(400);
    return bytes;
  }
  // A browser can stream a file without Content-Length. Bound it while reading.
  const buffer = new Uint8Array(limit);
  let offset = 0;
  for await (const chunk of req.body) {
    if (offset + chunk.length > limit) fail(413);
    buffer.set(chunk, offset);
    offset += chunk.length;
  }
  if (!offset) fail(400);
  return buffer.buffer.slice(0, offset);
}

export async function jsonBody(req,limit) {
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(400);
  const body = await readBytes(req,limit);
  try { return JSON.parse(new TextDecoder().decode(body)); }
  catch { fail(400); }
}

async function upload(req, store,user) {
  const key = req.headers.get('x-upload-id');
  if (!/^[a-f0-9-]{36}$/.test(key ?? '')) fail(400);
  const album = req.headers.get('X-Album');
  if (store.reserve && !album) fail(400);
  store.uploadAccess?.(album,user);
  const original = await readBytes(req,20_000_000);
  const sha = await digest(original);
  const old = await store.find(key);
  if (old) {
    store.fileAccess?.(old.id,'retry',user);
    if (old.digest !== sha || old.state !== 'visible' || (old.album && old.album !== album)) fail(409);
    return Response.json({ id: old.id });
  }
  store.reserve?.(album, original.byteLength,user);
  const id = crypto.randomUUID();
  const copies = await store.convert(id, original);
  if (copies.error) return new Response(null, {
    status: 422, headers: { 'X-Photo-Error': copies.error },
  });
  const { view, thumb, format } = copies;
  const bytes = original.byteLength + view.length + thumb.length;
  const status = await store.save({ id, key, sha, bytes, format, original, view, thumb, album,user });
  if (status !== 201) fail(status);
  return Response.json({ id }, { status });
}

export async function albumRequest(req, store,user) {
  const path = new URL(req.url).pathname.replace(/^\/api\/guest\//,'/api/');
  const post = req.method === 'POST';
  if (path === '/api/photos') {
    if (post) return upload(req, store,user);
    if (user) fail(403);
    if (store.library) {
      const {photos,used,warning,prefs}=store.library.overview();
      return Response.json({photos,used,warning,capacity:prefs.capacity});
    }
    const { photos, used } = await store.list();
    const capacity = store.capacity;
    const warning = [95, 85, 70].find(n => used * 100 >= capacity * n) ?? 0;
    return Response.json({ photos, used, capacity, warning });
  }
  const match = /^\/api\/photos\/([a-f0-9-]{36})\/(thumb|view|original|trash|restore)$/.exec(path);
  if (!match) fail(404);
  const [, id, kind] = match;
  store.fileAccess?.(id,kind,user);
  if (post && (kind === 'trash' || kind === 'restore')) {
    const trash = kind === 'trash';
    if (!await store.move(id, trash ? 'visible' : 'trash', trash ? 'trash' : 'visible')) fail(404);
    return Response.json({});
  }
  if (post || !['thumb', 'view', 'original'].includes(kind)) fail(405);
  const row = await store.status(id);
  if (!row || (row.state === 'trash' && kind !== 'thumb')) fail(404);
  const body = await store.read(id, kind);
  store.fileAccess?.(id,kind,user);
  if (!body) fail(404);
  return new Response(body, { headers: kind === 'original' ? {
    'content-type': 'application/octet-stream',
    'content-disposition': `attachment; filename="photo-${id}.${row.format}"`,
  } : { 'content-type': 'image/webp' } });
}

export async function handle(fn) {
  let result;
  try { result = await fn(); }
  catch (error) {
    result = error instanceof Response ? error :
      new Response(null, { status: /SQLITE_FULL|database or disk is full/i.test(error?.message) ? 507 : 503 });
  }
  const response = new Response(result.body, result);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  response.headers.set('Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  return response;
}

export function entry(authorized, serve) {
  return {
    fetch(req, env) {
      return handle(async () => {
        const url = new URL(req.url);
        const post = req.method === 'POST';
        if (!post && req.method !== 'GET') fail(405);
        if (!url.pathname.startsWith('/api/')) return post ? fail(405) : env.ASSETS.fetch(req);
        if (!await authorized(req, env, url)) fail(401);
        if (post && req.headers.get('origin') !== url.origin) fail(403);
        return serve(req, env);
      });
    },
  };
}
