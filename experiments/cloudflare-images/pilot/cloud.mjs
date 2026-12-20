import { DurableObject } from 'cloudflare:workers';
import { albumRequest, digest, entry, handle } from './album.mjs';
import { convert } from './image.mjs';

// A single operator owns a single album. Keep the upload and both renditions in
// one SQLite transaction. Split large files below the per-row size ceiling.
export class Album extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.capacity = 1_000_000_000;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, digest TEXT NOT NULL,
      created INTEGER NOT NULL, bytes INTEGER NOT NULL, format TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('visible','trash'))
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS files (
      photo TEXT NOT NULL REFERENCES photos(id), kind TEXT NOT NULL, part INTEGER NOT NULL,
      data BLOB NOT NULL, PRIMARY KEY (photo,kind,part)
    ) WITHOUT ROWID`);
  }

  async fetch(req) {
    const upload = req.method === 'POST' && new URL(req.url).pathname === '/api/photos';
    if (upload && this.uploading) return new Response(null, { status: 409 });
    if (upload) this.uploading = true;
    try { return await handle(() => albumRequest(req, this)); }
    finally { if (upload) this.uploading = false; }
  }

  convert(_id, original) { return convert(this.env, original); }
  find(key) {
    return this.sql.exec('SELECT id,digest,state FROM photos WHERE request=?', key).toArray()[0];
  }
  used() {
    return this.sql.exec('SELECT COALESCE(SUM(bytes),0) AS total FROM photos').one().total;
  }
  save({ id, key, sha, bytes, format, original, view, thumb }) {
    if (this.used() + bytes > this.capacity) return 507;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("INSERT INTO photos VALUES (?,?,?,?,?,?,'visible')", id, key, sha, Date.now(), bytes, format);
      for (const [kind, data] of [['original', new Uint8Array(original)], ['view', view], ['thumb', thumb]]) {
        const size = 1_000_000;
        for (let i = 0; i < data.length; i += size) {
          this.sql.exec('INSERT INTO files VALUES (?,?,?,?)', id, kind, i / size, data.slice(i, i+size).buffer);
        }
      }
    });
    return 201;
  }
  list() {
    return {
      photos: this.sql.exec('SELECT id,created,state,format FROM photos ORDER BY created DESC').toArray(),
      used: this.used(),
    };
  }
  move(id, from, to) {
    return this.sql.exec('UPDATE photos SET state=? WHERE id=? AND state=?', to, id, from).rowsWritten;
  }
  status(id) {
    return this.sql.exec('SELECT format,state FROM photos WHERE id=?', id).toArray()[0];
  }
  read(id, kind) {
    const parts = this.sql.exec('SELECT data FROM files WHERE photo=? AND kind=? ORDER BY part', id, kind);
    const buffers = Array.from(parts, row => row.data);
    return buffers.length ? new Blob(buffers) : null;
  }
}

export default entry(
  async (req, env, url) => {
    if (url.protocol !== 'https:' || url.hostname !== env.ALBUM_HOST || !env.OPERATOR_HASH) return false;
    const key = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '')?.[1];
    return !!key && await digest(new TextEncoder().encode(key)) === env.OPERATOR_HASH;
  },
  (req, env) => {
    const forwarded = new Request(req);
    forwarded.headers.delete('authorization');
    return env.ALBUM.getByName('owner').fetch(forwarded);
  },
);
