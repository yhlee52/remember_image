import { DurableObject } from 'cloudflare:workers';
import { albumRequest, digest, entry, handle } from './album.mjs';
import { convert } from './image.mjs';
import { Library } from './library.mjs';
import { metadata } from './metadata.mjs';
import { guard } from './security.mjs';
import { fileRequest,readChunks,selectStore } from './files.mjs';
import { fileAccess,albumAccess } from './access.mjs';
import { invitations,guestAuth,guestUser } from './guests.mjs';

// A new, private workspace. Never take the object name from the browser.
const workspace = 'personal-projects-v1';
export class Album extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.catalog = ctx.id.equals(env.ALBUM.idFromName(workspace));
    if (!this.catalog) return;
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
    // A route without a matching photo is an interrupted upload or a pending
    // deletion. The alarm retries its idempotent removal even after a restart.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS routes (
      photo TEXT PRIMARY KEY, slot INTEGER NOT NULL, bytes INTEGER NOT NULL
    )`);
    this.library = new Library(this);
  }

  atomic(fn) { return this.ctx.storage.transactionSync(fn); }
  get capacity() { return this.library.settings().capacity; }
  uploadAccess(album,user) {
    albumAccess(this.library,user,album,true);
    this.library.activeAlbum(album);
  }
  fileAccess(id,kind,user) { fileAccess(this.library,user,id,kind); }
  reserve(album,size,user) {
    this.uploadAccess(album,user);
    const project=this.library.activeAlbum(album);
    const prefs = this.library.settings();
    if (size > prefs.fileLimit * 1_000_000) throw new Response(null,{status:413});
    this.reservedFor=project.id;
    this.reserved = size;
    this.library.checkSpace(prefs.capacity,true);
  }
  store(slot) { return this.env.ALBUM.getByName(workspace+'-files-'+slot); }
  async schedule(cleanup=false) {
    const oldest = this.library.nextExpiry();
    const next=oldest ? Math.max(Date.now()+1000,oldest+30*86400000) : Infinity;
    const when=cleanup?Math.min(next,Date.now()+60000):next;
    if (!Number.isFinite(when)) return;
    const current=await this.ctx.storage.getAlarm();
    if (!current || current>when) await this.ctx.storage.setAlarm(when);
  }
  orphans() {
    return this.sql.exec(`SELECT r.photo,r.slot FROM routes r LEFT JOIN photos p ON p.id=r.photo
      WHERE p.id IS NULL LIMIT 6`).toArray();
  }
  async alarm() {
    if (!this.catalog) return;
    this.library.expire();
    try {
      for(const {photo,slot} of this.orphans()) {
        if (photo===this.saving) continue;
        const res=await this.store(slot).fetch('https://files.internal/'+photo,{method:'DELETE'});
        if (res.ok) this.sql.exec('DELETE FROM routes WHERE photo=?',photo);
      }
    } finally { await this.schedule(this.orphans().length>0); }
  }
  async fetch(req) {
    if (!this.catalog) return handle(()=>fileRequest(this.ctx,req));
    let path = new URL(req.url).pathname;
    let user;
    if (path.startsWith('/api/guest/')) {
      if (path==='/api/guest/auth') return handle(()=>guestAuth(req,this.library));
      user=guestUser(req,this.library);
      if (!user) return new Response(null,{status:401});
      path=path.replace('/api/guest/','/api/');
    } else {
      const denied = await guard(req,this.library);
      if (denied) return denied;
      if (path==='/api/invites') return handle(()=>invitations(req,this.library));
    }
    if (path === '/api/library') return handle(() => this.library.fetch(req,user));
    const upload = req.method === 'POST' && path === '/api/photos';
    if (upload && this.uploading) return new Response(null, { status: 409 });
    if (upload) this.uploading = true;
    try { return await handle(() => albumRequest(req, this,user)); }
    finally { if (upload) {
      this.uploading = false;
      this.reserved = 0;
      this.reservedFor = this.saving = null;
    } }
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
  async save({ id, key, sha, bytes, format, original, view, thumb, album,user }) {
    const auto = await metadata(original);
    this.uploadAccess(album,user);
    this.reserved=bytes;
    this.library.checkSpace(this.capacity,true);
    const sizes=new Map(this.sql.exec('SELECT slot,SUM(bytes) AS total FROM routes GROUP BY slot')
      .toArray().map(r=>[r.slot,r.total]));
    const slot=selectStore(sizes,bytes);
    this.saving=id;
    await this.schedule(true);
    this.sql.exec('INSERT INTO routes VALUES (?,?,?)',id,slot,bytes);
    const files=[original,view,thumb];
    const response=await this.store(slot).fetch('https://files.internal/'+id,{
      method:'PUT',headers:{'X-File-Sizes':files.map(f=>f.byteLength).join(',')},body:new Blob(files),
    });
    if (!response.ok) return response.status===507?507:503;
    if (original.byteLength > this.library.settings().fileLimit * 1_000_000) return 413;
    this.library.checkSpace(this.capacity,true);
    this.atomic(() => {
      this.uploadAccess(album,user);
      this.library.attach(id,album,auto,user);
      this.sql.exec("INSERT INTO photos VALUES (?,?,?,?,?,?,'visible')", id, key, sha, Date.now(), bytes, format);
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
  async read(id, kind) {
    const route=this.sql.exec('SELECT slot FROM routes WHERE photo=?',id).toArray()[0];
    if (!route) return readChunks(this.sql,id,kind);
    const res=await this.store(route.slot).fetch('https://files.internal/'+id+'/'+kind);
    if (!res.ok) throw new Response(null,{status:503});
    return res.body;
  }
}

export default entry(
  async (req, env, url) => {
    if (url.protocol !== 'https:' || url.hostname !== env.ALBUM_HOST || !env.OPERATOR_HASH) return false;
    if (url.pathname.startsWith('/api/guest/')) return true;
    const key = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '')?.[1];
    return !!key && await digest(new TextEncoder().encode(key)) === env.OPERATOR_HASH;
  },
  (req, env) => {
    const forwarded = new Request(req);
    forwarded.headers.delete('authorization');
    return env.ALBUM.getByName(workspace).fetch(forwarded);
  },
);
