// Operator and member APIs use the same object checks. A roster entry alone
// never grants access. Legacy photos and albums belong to the operator.
export const OWNER='owner';
export function deny(status=403) { throw new Response(null,{status}); }
export const author=item=>item.author||OWNER;
export function identity(lib,user) {
  if (!user) return OWNER;
  const s=lib.get('guestSession',user.sid);
  if (!s || s.member!==user.member || s.expires<=Date.now() || !lib.get('account',s.member)) deny(401);
  return s.member;
}
export function projectRole(lib,user,project) {
  const id=identity(lib,user);
  if (!user) return 'admin';
  const role=lib.get('role',project+'/'+id);
  const p=lib.get('project',project);
  if (!p || p.archived || !role?.granted) deny(404);
  return role.role;
}
export function albumAccess(lib,user,id,write=false) {
  const a=lib.require('album',id);
  const role=projectRole(lib,user,a.project);
  if ((user && a.archived) || (!a.published && author(a)!==identity(lib,user))) deny(404);
  if (write && role==='viewer') deny();
  return {a,role};
}
export function fileAccess(lib,user,id,kind) {
  const p=lib.require('photo',id);
  const {a,role}=albumAccess(lib,user,p.album);
  const mine=author(p)===identity(lib,user);
  if (!mine && (!p.published || !a.published || p.deleted)) deny(404);
  if (!mine && !['thumb','view'].includes(kind)) deny();
  if (kind==='original' && role==='viewer') deny();
  return {p,a,role,mine};
}
export function canEditAlbum(lib,user,id) {
  const {a,role}=albumAccess(lib,user,id,true);
  if (author(a)!==identity(lib,user) && role!=='admin') deny();
  return a;
}
export function authorizeChange(lib,user,c) {
  const id=identity(lib,user);
  if (!c || typeof c!=='object') deny(400);
  switch(c.action) {
    case 'album': {
      if (!c.id) {
        lib.require('project',c.project);
        if (projectRole(lib,user,c.project)==='viewer') deny();
      } else {
        canEditAlbum(lib,user,c.id);
        if (c.cover) fileAccess(lib,user,c.cover,'thumb');
      }
      break;
    }
    case 'publish':
      albumAccess(lib,user,c.id,true);
      if (!Array.isArray(c.photos)) deny(400);
      for(const entry of c.photos) {
        if (!entry || author(lib.require('photo',entry.id))!==id) deny();
      }
      break;
    case 'photo':
    case 'correct':
    case 'unpublish': {
      const {mine,role,a}=fileAccess(lib,user,c.id,'view');
      if(c.action==='unpublish') {
        if (!mine && role!=='admin') deny();
        break;
      }
      if (role==='viewer') deny();
      if(c.action==='correct') break;
      if (!mine) deny();
      if (c.album && c.album!==a.id) {
        const next=albumAccess(lib,user,c.album,true);
        if (user && next.a.project!==a.project) deny();
      }
      break;
    }
    case 'archive':
      if (c.kind==='album') {
        if (user) deny();
        canEditAlbum(lib,user,c.id);
      } else if (user) deny();
      break;
    case 'purge':
      fileAccess(lib,user,c.id,'trash');
      break;
    default:
      if(user) deny();
  }
}
function publicPhoto(p) {
  const exact=p.scope==='exact';
  return {
    id:p.id,album:p.album,version:p.version,created:p.created,state:p.state,published:p.published,
    date:p.date??p.auto?.date??'',pin:exact?(p.pin==='auto'?p.auto?.pin:p.pin):null,
    place:exact?p.place:p.scope==='region'?p.region:'',scope:p.scope,caption:p.caption,format:'webp',
  };
}

export function visibleLibrary(lib,user,data) {
  const id=identity(lib,user);
  const roles=new Map(data.roles.filter(r=>r.member===id && r.granted).map(r=>[r.project,r.role]));
  const projects=data.projects.filter(p=>!user || (!p.archived && roles.has(p.id)))
    .map(p=>user?{id:p.id,title:p.title,description:p.description,scope:p.scope,role:roles.get(p.id)}:p);
  const allowed=new Set(projects.map(p=>p.id));
  const albums=data.albums.filter(a=>allowed.has(a.project) && (!user || !a.archived) && (a.published||author(a)===id))
    .map(a=>{
      const item={...a,mine:author(a)===id};
      if (user) delete item.author;
      return item;
    });
  const folders=new Map(albums.map(a=>[a.id,a]));
  const names=new Map(data.members.map(m=>[m.id,m.name]));
  names.set(OWNER,data.prefs.nickname);
  const photos=[];
  for (const p of data.photos) {
    const a=folders.get(p.album), mine=author(p)===id;
    if (!a || (!mine && (!a.published || !p.published || p.deleted || p.state!=='visible'))) continue;
    const row=mine?{...p}:publicPhoto(p);
    if (user && roles.get(a.project)==='viewer') delete row.digest;
    row.mine=mine;
    row.by=names.get(author(p))||'이전 멤버';
    photos.push(row);
  }
  if (!user) return {...data,projects,albums,photos};
  const {maximum,fileLimit}=data.prefs;
  return {
    guest:true,projects,albums,photos,roles:[],members:[],
    prefs:{maximum,fileLimit,nickname:names.get(id)},space:{rows:{}},
  };
}
