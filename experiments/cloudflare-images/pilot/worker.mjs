import { albumRequest, entry } from './album.mjs';
export { Converter } from './image.mjs';

// Keep the existing PC album and its D1/R2 data separate from the hosted one.
function localStore(env) {
  const capacity = 8_000_000_000;
  const sql = (query, ...args) => env.DB.prepare(query).bind(...args);
  const find = key => sql('SELECT id,digest,state FROM photos WHERE request=?', key).first();
  return {
    capacity, find,
    convert: (id, original) => env.CONVERTER.getByName(id).copies(original),
    async save({ id, key, sha, bytes, format, original, view, thumb }) {
      const result = await sql(`INSERT INTO photos
        SELECT ?,?,?,?,?,?,'saving' WHERE (SELECT COALESCE(SUM(bytes),0) FROM photos) + ? <= ?
        ON CONFLICT(request) DO NOTHING`, id, key, sha, Date.now(), bytes, format, bytes, capacity).run();
      if (!result.meta.changes) return await find(key) ? 409 : 507;
      const keys = [id + '/original', id + '/view', id + '/thumb'];
      try {
        await env.PHOTOS.put(keys[1], view);
        await env.PHOTOS.put(keys[2], thumb);
        await env.PHOTOS.put(keys[0], original, { sha256: sha });
      } catch {
        await env.PHOTOS.delete(keys);
        await sql("DELETE FROM photos WHERE id=? AND state='saving'", id).run();
        return 503;
      }
      await sql("UPDATE photos SET state='visible' WHERE id=? AND state='saving'", id).run();
      return 201;
    },
    async list() {
      const [list, totals] = await env.DB.batch([
        env.DB.prepare("SELECT id,created,state,format FROM photos WHERE state<>'saving' ORDER BY created DESC"),
        env.DB.prepare('SELECT COALESCE(SUM(bytes),0) AS used FROM photos'),
      ]);
      return { photos: list.results, used: totals.results[0].used };
    },
    async move(id, from, to) {
      return (await sql('UPDATE photos SET state=? WHERE id=? AND state=?', to, id, from).run()).meta.changes;
    },
    status: id => sql("SELECT format,state FROM photos WHERE id=? AND state<>'saving'", id).first(),
    read: async (id, kind) => (await env.PHOTOS.get(id + '/' + kind))?.body,
  };
}

const local = entry(
  (req, env) => req.headers.get('authorization') === 'Bearer ' + env.PILOT_TOKEN,
  (req, env) => albumRequest(req, localStore(env)),
);
export default {
  fetch(req, env) {
    if (new URL(req.url).hostname !== '127.0.0.1' || !env.PILOT_TOKEN) return new Response(null, { status: 403 });
    return local.fetch(req, env);
  },
};
