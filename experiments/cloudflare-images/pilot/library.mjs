import { validDate, validPin } from './metadata.mjs';
import { jsonBody } from './album.mjs';
import { identity, authorizeChange,visibleLibrary } from './access.mjs';
import { roster } from './guests.mjs';

const maxCapacity = 4_800_000_000;
const defaults = { nickname: '운영자', capacity: maxCapacity, maximum: 30, fileLimit: 20, warnings: [70,85,95], spaceVersion:1 };
const quota = value => value===null ? null : integer(value,0,maxCapacity);
function noRoom(reason) {
  throw new Response(null,{status:507,headers:{'X-Photo-Error':reason}});
}
const day = 86400000;
const fields = ['hidden','region','exact'];
const fail = (code = 400) => { throw new Response(null, { status: code }); };
function text(value, max = 80, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) fail();
  return value.trim();
}
function oneOf(value, choices) {
  if (!choices.includes(value)) fail();
  return value;
}
function integer(n, min, max) {
  if (!Number.isInteger(n) || n < min || n > max) fail();
  return n;
}
function detail(album, auto, scope) {
  return { album, auto, date: null, pin: 'auto', place: '', region: '', caption: '', scope, published: 0, deleted: 0 };
}

// Extra tables leave the original photos/files schema and IDs intact. Each
// edit includes the version that the operator actually saw on that device.
export class Library {
  constructor(store) {
    this.store = store;
    this.sql = store.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(kind,id)
    ) WITHOUT ROWID`);
    const prefs=this.get('prefs','owner');
    if (!prefs) this.put('prefs','owner',defaults);
    else if (!prefs.spaceVersion) this.put('prefs','owner',{...prefs, spaceVersion:1,
      capacity:prefs.capacity===1_000_000_000 ? maxCapacity : prefs.capacity});
  }
  get(kind,id) {
    if (typeof id !== 'string') return;
    const r = this.sql.exec('SELECT version,data FROM records WHERE kind=? AND id=?',kind,id).toArray()[0];
    return r && { ...JSON.parse(r.data), id, version: r.version };
  }
  all(kind) {
    return this.sql.exec('SELECT id,version,data FROM records WHERE kind=?',kind).toArray()
      .map(r => ({ ...JSON.parse(r.data), id:r.id, version:r.version }));
  }
  require(kind,id,version) {
    const item = this.get(kind,id);
    if (!item) fail(404);
    if (version !== undefined && item.version !== version) fail(409);
    return item;
  }
  put(kind,id,data) {
    const { version, id: unused, ...value } = data;
    this.sql.exec(`INSERT INTO records VALUES (?,?,1,?)
      ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data, version=records.version+1`,kind,id,JSON.stringify(value));
  }
  remove(kind,id) {
    this.sql.exec('DELETE FROM records WHERE kind=? AND id=?',kind,id);
  }
  settings() { return this.require('prefs','owner'); }
  // Null means the project shares only the remainder after fixed allocations.
  // Account for archived albums and trash too. Moving between projects changes
  // the join below, never the physical file or the size of the whole library.
  space(capacity=this.settings().capacity) {
    const usage=this.sql.exec(`SELECT json_extract(a.data,'$.project') AS project,SUM(p.bytes) AS total
      FROM photos p JOIN records d ON d.kind='photo' AND d.id=p.id
      JOIN records a ON a.kind='album' AND a.id=json_extract(d.data,'$.album')
      GROUP BY project`).toArray();
    const amounts=new Map(usage.map(row=>[row.project,row.total]));
    const rows={};
    let allocated=0, sharedUsed=0;
    for (const p of this.all('project')) {
      const used=amounts.get(p.id)||0;
      const reserved=this.store.reservedFor===p.id ? this.store.reserved||0 : 0;
      const limit=p.quota??null;
      rows[p.id]={used,reserved,limit};
      if (limit===null) sharedUsed+=used+reserved;
      else allocated+=limit;
    }
    const pool=capacity-allocated;
    for (const r of Object.values(rows)) {
      r.left=r.limit===null ? pool-sharedUsed : r.limit-r.used-r.reserved;
    }
    return {maxCapacity,allocated,pool,sharedUsed,rows};
  }
  checkSpace(capacity,upload=false) {
    const space=this.space(capacity);
    if (space.pool<0) noRoom('over-allocated');
    if (space.sharedUsed>space.pool) noRoom(upload?'shared-full':'shared-in-use');
    if (Object.values(space.rows).some(r=>r.left<0)) noRoom(upload?'project-full':'project-in-use');
  }
  activeAlbum(id) {
    const album = this.require('album',id);
    const project = this.require('project',album.project);
    if (project.archived || album.archived) fail(409);
    return project;
  }
  attach(id, album, auto, user) {
    const project = this.activeAlbum(album);
    this.put('photo', id, {...detail(album,auto,project.scope),author:identity(this,user)});
  }
  overview(user) {
    const prefs = this.settings();
    const {used, photos} = this.store.list();
    const byId = new Map(this.all('photo').map(d => [d.id,d]));
    const reserved = this.store.reserved || 0;
    return visibleLibrary(this,user,{
      ...(!user?roster(this):{}),
      prefs, used, reserved, space:this.space(prefs.capacity), secondFactor: !!this.get('security','factor'),
      projects: this.all('project'), albums: this.all('album'),
      members: this.all('member'), roles: this.all('role'),
      photos: photos.map(p => ({ ...byId.get(p.id), ...p })).filter(p => p.album),
      warning: prefs.warnings.filter(n => (used+reserved)*100 >= n*prefs.capacity).at(-1) || 0,
    });
  }
  clearCover(photo, id) {
    const a = this.require('album',photo.album);
    if (a.cover === id) this.put('album',a.id,{ ...a, cover:'' });
  }
  move(id, from, to) {
    const d = this.require('photo',id);
    if (d.deleted && d.deleted + 30 * day <= Date.now()) fail(410);
    const updated = this.sql.exec('UPDATE photos SET state=? WHERE id=? AND state=?',to,id,from).rowsWritten;
    if (updated) {
      this.clearCover(d,id);
      this.put('photo',id,{ ...d, published:0, deleted:to === 'trash' ? Date.now() : 0 });
    }
    return updated;
  }
  purge(id) {
    if (this.store.status(id)?.state !== 'trash') fail(409);
    this.sql.exec('DELETE FROM files WHERE photo=?',id);
    this.sql.exec("DELETE FROM photos WHERE id=? AND state='trash'",id);
    this.remove('photo',id);
  }
  nextExpiry() {
    return this.sql.exec(`SELECT MIN(json_extract(data,'$.deleted')) AS oldest FROM records
      WHERE kind='photo' AND json_extract(data,'$.deleted')>0`).one().oldest;
  }
  expire() {
    const due = this.sql.exec(`SELECT id FROM records WHERE kind='photo'
      AND json_extract(data,'$.deleted') BETWEEN 1 AND ? LIMIT 5`,Date.now()-30*day).toArray();
    for (const {id} of due) this.store.atomic(() => this.purge(id));
  }
  editPhoto(cmd) {
    const d = this.require('photo',cmd.id,cmd.version);
    if (this.store.status(d.id)?.state !== 'visible') fail(409);
    this.activeAlbum(d.album);
    if (cmd.action === 'unpublish') {
      this.clearCover(d,d.id);
      this.put('photo',d.id,{ ...d,published:0 });
      return;
    }
    if (cmd.action==='correct') {
      if (!d.published || typeof cmd.date!=='string' || !validDate(cmd.date)) fail();
      const next={...d,date:cmd.date};
      if(d.scope==='exact') {
        if (cmd.pin!==null && !validPin(cmd.pin)) fail();
        next.pin=cmd.pin;
        next.place=text(cmd.place,120);
      }
      this.put('photo',d.id,next);
      return;
    }
    const { date, pin } = cmd;
    if (date !== null && (typeof date !== 'string' || !validDate(date))) fail();
    if (pin !== 'auto' && pin !== null && !validPin(pin)) fail();
    const scope = oneOf(cmd.scope,fields);
    const album = cmd.album ?? d.album;
    this.activeAlbum(album);
    if (album !== d.album) {
      this.clearCover(d,d.id);
      d.published = 0;
    }
    this.put('photo',d.id,{ ...d,album,date,pin,scope,place:text(cmd.place,120),
      region:text(cmd.region,80),caption:text(cmd.caption,1000) });
    if (album!==d.album) this.checkSpace(undefined,true);
  }
  publish(cmd) {
    const a = this.require('album',cmd.id,cmd.version);
    this.activeAlbum(a.id);
    if (!Array.isArray(cmd.photos) || !cmd.photos.length || cmd.photos.length > 1000) fail();
    const selected = new Set();
    const now = Date.now();
    for (const item of cmd.photos) {
      const d = this.require('photo',item.id,integer(item.version,1,Number.MAX_SAFE_INTEGER));
      if (d.album !== a.id || d.published || this.store.status(d.id)?.state !== 'visible') fail(409);
      selected.add(d.id);
      this.put('photo',d.id,{ ...d, published:now });
    }
    if (!a.published && !selected.has(cmd.cover)) fail();
    this.put('album',a.id,{ ...a, published:a.published || now,cover:a.published ? a.cover : cmd.cover });
  }
  command(c,user) {
    if (!c || typeof c !== 'object') fail();
    authorizeChange(this,user,c);
    const { action, id, version } = c;
    if (id && !Number.isInteger(version)) fail(409);
    if (['photo','correct','unpublish'].includes(action)) return this.editPhoto(c);
    if (action === 'publish') return this.publish(c);
    if (action === 'purge') {
      this.require('photo',id,version);
      if (c.confirm !== id) fail();
      return this.purge(id);
    }
    if (action === 'quotas') {
      if (!Array.isArray(c.changes) || !c.changes.length) fail();
      for (const change of c.changes) {
        if (!change || !Number.isInteger(change.version)) fail();
        const project=this.require('project',change.id,change.version);
        this.put('project',project.id,{...project,quota:quota(change.quota)});
      }
      return this.checkSpace();
    }
    if (action === 'prefs') {
      const old = this.require('prefs','owner',version);
      if (!Array.isArray(c.warnings) || c.warnings.length !== 3) fail();
      const warnings = c.warnings.map(n => integer(n,1,100));
      if (!(warnings[0] < warnings[1] && warnings[1] < warnings[2])) fail();
      const capacity=integer(c.capacity,1_000_000,maxCapacity);
      this.checkSpace(capacity);
      this.put('prefs','owner',{ ...old, nickname:text(c.nickname,30,true), warnings,capacity,
        maximum:integer(c.maximum,1,30), fileLimit:integer(c.fileLimit,1,20) });
      return;
    }
    if (action === 'backup') {
      this.put('prefs','owner',{ ...this.settings(), backup:Date.now() });
      return;
    }
    if (action === 'member') {
      if (id) this.require('member',id,version);
      const key = id || crypto.randomUUID();
      const name = text(c.name,30,true), email = text(c.email,160).toLowerCase();
      if (id && this.get('account',id) && this.require('member',id).email!==email) fail(409);
      if (id && this.require('member',id).email!==email) this.cancelInvites(id);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail();
      if (this.all('member').some(m => m.id !== key && ((email && m.email===email) || m.name===name))) fail(409);
      this.put('member',key,{name,email});
      return key;
    }
    if (action === 'forget') {
      this.require('member',id,version);
      this.cancelInvites(id);
      this.remove('account',id);
      this.sql.exec("DELETE FROM records WHERE kind='guestSession' AND json_extract(data,'$.member')=?",id);
      for (const role of this.all('role')) if (role.member === id) this.remove('role',role.id);
      this.remove('member',id);
      return;
    }
    if (action === 'role') {
      this.require('member',c.member);
      this.require('project',c.project);
      const key = c.project + '/' + c.member;
      const old = this.get('role',key);
      if ((old?.version ?? 0) !== version) fail(409);
      if (old?.role!==c.role) this.cancelInvites(c.member,c.project);
      if (c.role === 'none') this.remove('role',key);
      else this.put('role',key,{project:c.project,member:c.member,role:oneOf(c.role,['admin','editor','viewer']),granted:!!old?.granted});
      return;
    }
    if (action === 'project' || action === 'album') {
      const item = id ? this.require(action,id,version) : { created:Date.now(), archived:false };
      item.title = text(c.title,80,action === 'project') || '제목 없는 추억';
      item.description = text(c.description,1000);
      if (action === 'project') {
        item.scope = oneOf(c.scope,fields);
        if (c.quota!==undefined) item.quota=quota(c.quota);
      }
      else {
        if(!id) item.author=identity(this,user);
        item.project ||= this.require('project',c.project).id;
        if (this.require('project',item.project).archived) fail(409);
        item.published ||= 0;
        item.cover = c.cover ?? item.cover ?? '';
        if (item.cover) {
          const d = this.require('photo',item.cover);
          if (d.album !== item.id || (item.published && !d.published) || this.store.status(d.id)?.state !== 'visible') fail(409);
        }
      }
      const key = id || crypto.randomUUID();
      this.put(action,key,item);
      if (action==='project' && c.quota!==undefined) this.checkSpace();
      return key;
    }
    if (action === 'archive') {
      const kind = oneOf(c.kind,['project','album']);
      const item = this.require(kind,id,version);
      if (kind==='project') this.cancelInvites(null,id);
      this.put(kind,id,{ ...item, archived: !item.archived });
      return;
    }
    fail();
  }
  cancelInvites(member,project) {
    for (const i of this.all('invite')) {
      if ((!member||i.member===member) && (!project||i.project===project)) this.remove('invite',i.id);
    }
  }
  async fetch(req,user) {
    if (req.method === 'GET') {
      return Response.json(this.overview(user));
    }
    const payload = await jsonBody(req,110000);
    if (payload?.action==='purge') {
      authorizeChange(this,user,payload);
      await this.store.schedule(true);
    }
    const id = this.store.atomic(() => this.command(payload,user));
    return Response.json({id});
  }
}
