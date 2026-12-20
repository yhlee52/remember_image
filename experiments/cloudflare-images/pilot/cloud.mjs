import { DurableObject } from 'cloudflare:workers';
import { albumRequest, digest, entry, handle } from './album.mjs';
import { convert } from './image.mjs';
import { Library } from './library.mjs';
import { metadata } from './metadata.mjs';
import { guard } from './security.mjs';

// A new, private workspace. Never take the object name from the browser.
const workspace = 'personal-projects-v1';
export class Album extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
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
    this.library = new Library(this);
  }

  atomic(fn) { return this.ctx.storage.transactionSync(fn); }
  get capacity() { return this.library.settings().capacity; }
  reserve(album,size) {
    this.library.activeAlbum(album);
    const prefs = this.library.settings();
    if (size > prefs.fileLimit * 1_000_000) throw new Response(null,{status:413});
    if (size + this.used() > prefs.capacity) throw new Response(null,{status:507});
    this.reserved = size;
  }
  async schedule() {
    const oldest = this.library.nextExpiry();
    if (oldest) await this.ctx.storage.setAlarm(Math.max(Date.now()+1000, oldest+30*86400000));
  }
  async alarm() {
    this.library.expire();
    await this.schedule();
  }
  async fetch(req) {
    const denied = await guard(req,this.library);
    if (denied) return denied;
    const path = new URL(req.url).pathname;
    if (path === '/api/library') return handle(() => this.library.fetch(req));
    const upload = req.method === 'POST' && path === '/api/photos';
    if (upload && this.uploading) return new Response(null, { status: 409 });
    if (upload) this.uploading = true;
    try { return await handle(() => albumRequest(req, this)); }
    finally { if (upload) { this.uploading = false; this.reserved = 0; } }
  }

  convert(_id, original) { return convert(this.env, original); }
  find(key) {
    const r = this.sql.exec('SELECT id,digest,state FROM photos WHERE request=?', key).toArray()[0];
    if (r) r.album = this.library.require('photo',r.id).album;
    return r;
  }
  used() {
    return this.sql.exec('SELECT COALESCE(SUM(bytes),0) AS total FROM photos').one().total;
  }
  async save({ id, key, sha, bytes, format, original, view, thumb, album }) {
    const auto = await metadata(original);
    if (original.byteLength > this.library.settings().fileLimit * 1_000_000) return 413;
    if (this.used() + bytes > this.capacity) return 507;
    this.ctx.storage.transactionSync(() => {
      this.library.attach(id,album,auto);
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
      photos: this.sql.exec('SELECT id,created,state,format,bytes,digest FROM photos ORDER BY created DESC').toArray(),
      used: this.used(),
    };
  }
  async move(id, from, to) {
    const result = this.atomic(() => this.library.move(id,from,to));
    if (result && to === 'trash') await this.schedule();
    return result;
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
    return env.ALBUM.getByName(workspace).fetch(forwarded);
  },
);
