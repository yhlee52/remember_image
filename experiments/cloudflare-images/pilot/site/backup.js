import { api, loadScript, notify, saveFile, send } from './common.js';

async function library() {
  const zip=await loadScript('/vendor/zip.js','zip');
  zip.configure({useWebWorkers:false,useCompressionStream:true});
  return zip;
}
async function digest(blob) {
  const hash=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function exportBackup(data) {
  const z=await library();
  const dest=new z.BlobWriter('application/zip'), writer=new z.ZipWriter(dest,{level:0});
  const roles=data.roles.map(({member,project,role})=>({member,project,role}));
  const manifest={version:1,projects:data.projects,albums:data.albums,members:data.members,roles,photos:[]};
  const rows=data.photos.filter(p=>p.state==='visible' && p.mine);
  for (const [i,p] of rows.entries()) {
    notify(`원본 백업 중 · ${i+1} / ${rows.length}${'장'}`);
    const blob=await (await api('photos/'+p.id+'/original')).blob();
    if (await digest(blob)!==p.digest) throw Error('원본 대조에 실패했습니다. 백업을 중단합니다.');
    const file='originals/'+p.id+'.'+p.format;
    await writer.add(file,new z.BlobReader(blob));
    manifest.photos.push({...p,file});
  }
  await writer.add('memory-map.json',new z.TextReader(JSON.stringify(manifest)));
  saveFile(await writer.close(),'Memory-Map-'+new Date().toISOString().slice(0,10)+'.zip');
}
export async function restoreBackup(file,db,progress) {
  const z=await library();
  const reader=new z.ZipReader(new z.BlobReader(file));
  try {
    const entries=new Map((await reader.getEntries()).map(e=>[e.filename,e]));
    const index=entries.get('memory-map.json');
    if (!index || index.uncompressedSize>10_000_000 || index.compressionMethod!==0) throw Error('Memory Map 백업이 아닙니다.');
    const contents=JSON.parse(await index.getData(new z.TextWriter(),{checkSignature:true}));
    const {projects,albums,photos,members,roles}=contents;
    if (contents.version!==1 || ![projects,albums,photos,members,roles].every(Array.isArray)) throw Error('백업 버전을 확인하세요.');
    const ids=rows=>new Set(rows.map(r=>r.id));
    const groups=ids(projects),folders=ids(albums);
    if (projects.length!==groups.size || albums.length!==folders.size || photos.length!==ids(photos).size ||
        albums.some(a=>!groups.has(a.project)) || photos.some(p=>!folders.has(p.album))) throw Error('사진과 앨범의 연결을 확인할 수 없습니다.');
    if (photos.reduce((n,p)=>n+p.bytes,0)>db.space.pool-db.space.sharedUsed) {
      throw Error('복원용 공용 공간이 부족합니다. 관리 · 백업에서 전용 배정량을 조정하세요.');
    }
    const read=async p=>{
      const entry=entries.get(p.file);
      if (!entry || entry.compressionMethod!==0 || entry.uncompressedSize>db.prefs.fileLimit*1e6) throw Error('백업 형식이나 파일 크기 한도를 확인하세요.');
      const blob=await entry.getData(new z.BlobWriter(),{checkSignature:true});
      if (await digest(blob)!==p.digest) throw Error('백업 원본 대조에 실패했습니다.');
      return blob;
    };
    // Validate all files before adding anything. Never overwrite live records,
    // reinstate external access, or publish from a restored archive.
    for (const [i,p] of photos.entries()) { progress(`원본 확인 중 · ${i+1} / ${photos.length}장`); await read(p); }
    const projectMap=new Map(),albumMap=new Map(),photoMap=new Map(),memberMap=new Map();
    for (const p of projects) {
      const r=await send({action:'project',title:('복원 · '+p.title).slice(0,80),description:p.description,scope:'hidden'});
      projectMap.set(p.id,r.id);
    }
    for (const a of albums) {
      const r=await send({action:'album',project:projectMap.get(a.project),title:a.title,description:a.description});
      albumMap.set(a.id,r.id);
    }
    for (const [i,p] of photos.entries()) {
      progress(`복원 중 · ${i+1} / ${photos.length}장`);
      const album=albumMap.get(p.album);
      const {id}=await (await api('photos',{body:await read(p),headers:{'X-Album':album,'X-Upload-Id':crypto.randomUUID()}})).json();
      await send({action:'photo',id,version:1,album,date:p.date,pin:p.pin,place:p.place,region:p.region,caption:p.caption,scope:'hidden'});
      photoMap.set(p.id,id);
    }
    for(const a of albums) if(photoMap.has(a.cover)) {
      await send({action:'album',id:albumMap.get(a.id),version:1,title:a.title,description:a.description,cover:photoMap.get(a.cover)});
    }
    for (const m of members) {
      const match=db.members.find(r=>r.name===m.name && r.email===m.email);
      if (match) memberMap.set(m.id,match.id);
      else if (!db.members.some(r=>r.name===m.name || (r.email&&r.email===m.email))) {
        memberMap.set(m.id,(await send({action:'member',name:m.name,email:m.email})).id);
      }
    }
    for (const role of roles) if (memberMap.has(role.member)&&projectMap.has(role.project)) {
      await send({action:'role',member:memberMap.get(role.member),project:projectMap.get(role.project),role:role.role,version:0});
    }
  } finally {await reader.close();}
}
