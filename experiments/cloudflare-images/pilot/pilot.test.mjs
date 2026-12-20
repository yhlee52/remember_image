import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { makePhoto } from '../fixture.mjs';
import { start } from './local.mjs';
import { TOTP } from 'otpauth';
import { jsonBody } from './album.mjs';
import { selectStore } from './files.mjs';

test('4,800MB 배정은 900MB 이하 저장소로 분산된다',()=>{
  const totals=new Map();
  // Use sizes only. No large test files are created.
  for(let n=0;n<240;n++) {
    const slot=selectStore(totals,20_000_000);
    totals.set(slot,(totals.get(slot)||0)+20_000_000);
  }
  assert.equal(totals.size,6);
  assert.equal([...totals.values()].reduce((a,b)=>a+b),4_800_000_000);
  assert.ok([...totals.values()].every(n=>n<=900_000_000));
  assert.equal(selectStore(new Map([[1,899_999_999]]),2),2);
  assert.equal(selectStore(new Map([[1,899_999_999]]),1),1);
});

test('전용 공간과 공용 잔여분 · 동시 재배정, 사본 합산, 프로젝트 이동과 보관',async()=>{
  const key=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const {mf}=await start(undefined,0,key);
  const origin='https://album.test';
  const request=(path,body,headers={})=>mf.dispatchFetch(origin+'/api/'+path,{
    method:body===undefined?'GET':'POST',body,headers:{origin,authorization:'Bearer '+key,...headers},
  });
  const state=async()=> (await request('library')).json();
  const change=async (cmd,status=200,reason)=>{
    const r=await request('library',JSON.stringify(cmd),{'Content-Type':'application/json'});
    assert.equal(r.status,status);
    if (reason) assert.equal(r.headers.get('X-Photo-Error'),reason);
    if (r.ok) return (await r.json()).id;
  };
  const project=(title,quota)=>change({action:'project',title,description:'',scope:'hidden',quota});
  const folder=project=>change({action:'album',project,title:'',description:''});
  const assign=(id,version,quota)=>({id,version,quota});
  const MB=1_000_000;
  try {
    const jpeg=await makePhoto();
    const upload=album=>request('photos',jpeg,{'X-Album':album,'X-Upload-Id':crypto.randomUUID()});
    const a=await project('가족',2000*MB), b=await project('여행',1000*MB), c=await project('친구',null);
    const first=await folder(a),second=await folder(b),third=await folder(c);
    assert.equal((await state()).space.pool,1800*MB);
    await change({action:'quotas',changes:[assign(a,1,3900*MB)]},507,'over-allocated');
    await change({action:'quotas',changes:[assign(a,1,0),assign(b,2,0)]},409);
    assert.equal((await state()).space.rows[a].limit,2000*MB);
    // Original fits, adding thumbnails no longer fits.
    await change({action:'quotas',changes:[assign(a,1,jpeg.length),assign(b,1,1000*MB)]});
    const blocked=await upload(first);
    assert.equal(blocked.status,507);
    assert.equal(blocked.headers.get('X-Photo-Error'),'project-full');
    assert.equal((await state()).reserved,0);
    const saved=await upload(second);
    assert.equal(saved.status,201);
    const {id}=await saved.json();
    const before=await state();
    assert.equal(before.space.rows[b].used,before.used);
    assert.ok(before.used>jpeg.length);
    const move={action:'photo',id,version:1,album:first,date:null,pin:'auto',place:'',caption:'',region:'',scope:'hidden'};
    await change(move,507,'project-full');
    assert.equal((await state()).photos[0].album,second);
    await change({action:'quotas',changes:[assign(a,2,3800*MB),assign(b,2,1000*MB)]});
    assert.equal((await upload(third)).headers.get('X-Photo-Error'),'shared-full');
    await change(move);
    assert.equal((await state()).space.rows[a].used,before.used);
    await change({action:'quotas',changes:[assign(a,3,4000*MB),assign(b,3,800*MB)]});
    assert.equal((await state()).space.pool,0);
    assert.equal((await request('photos/'+id+'/trash','')).status,200);
    await change({action:'quotas',changes:[assign(a,4,0)]},507,'project-in-use');
    await change({action:'archive',kind:'project',id:a,version:4});
    assert.equal((await state()).space.rows[a].used,before.used);
    await change({action:'quotas',changes:[assign(b,4,null)]});
    assert.equal((await upload(third)).status,201);
    await change({action:'quotas',changes:[assign(b,5,800*MB)]},507,'shared-in-use');
    const end=await state();
    assert.equal(end.space.sharedUsed,end.space.rows[c].used);
    assert.equal(end.used,end.space.rows[a].used+end.space.sharedUsed);
    assert.equal(end.space.rows[b].limit,null);
    assert.equal((await request('files/'+id+'/original')).status,404);
  } finally {await mf.dispose();}
});

test('길이 헤더가 없는 프로젝트 요청도 읽는 동안 크기 제한을 적용한다',async()=>{
  const request=()=>new Request('https://album.test/api/library',{
    method:'POST', headers:{'content-type':'application/json; charset=utf-8'},
    body:new Blob(['{"title":"여행"}']).stream(), duplex:'half',
  });
  assert.equal(request().headers.get('content-length'),null);
  assert.deepEqual(await jsonBody(request(),64),{title:'여행'});
  await assert.rejects(jsonBody(request(),8),error=>error.status===413);
});

test('운영자 2단계 인증을 켜면 목록과 파일에 적용되고 복구 코드는 한 번만 유효하다',async()=>{
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const { mf } = await start(undefined,0,key);
  const call = (path,session='',payload=null)=>{
    const body = payload?JSON.stringify(payload):undefined;
    return mf.dispatchFetch('https://album.test/api/'+path,{body,method:body?'POST':'GET',headers:{
      authorization:'Bearer '+key,origin:'https://album.test','x-session':session,
      ...(body?{'content-type':'application/json','content-length':String(Buffer.byteLength(body))}:{}),
    }});
  };
  try {
    const {seed,backup}=await (await call('security','',{action:'prepare'})).json();
    const code=new TOTP({secret:seed}).generate();
    const {session}=await (await call('security','',{action:'enable',code})).json();
    assert.ok(session);
    assert.equal((await call('library')).status,428);
    assert.equal((await call('photos/123/original')).status,428);
    assert.equal((await call('security','',{action:'verify',code})).status,403);
    const state=await (await call('library',session)).text();
    assert.ok(!state.includes(seed)&&!state.includes(backup));
    assert.equal(JSON.parse(state).secondFactor,true);
    await call('security',session,{action:'logout'});
    assert.equal((await call('library',session)).status,428);
    assert.equal((await call('security','',{action:'verify',code:backup})).status,200);
    assert.equal((await call('security','',{action:'verify',code:backup})).status,409);
    assert.equal((await call('library')).status,200);
  } finally { await mf.dispose(); }
});

test('도메인용 앨범 · 인증, JPG 부가 데이터, 분할 저장과 복원', async () => {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const directory = await mkdtemp(join(tmpdir(), 'memory-map-cloud-test-'));
  let app,album;
  const endpoint = 'https://album.test/api/photos';
  const library = payload => {
    const body=payload ? JSON.stringify(payload) : undefined;
    return app.mf.dispatchFetch('https://album.test/api/library',{
      method:body?'POST':'GET', body, headers:{
        origin:'https://album.test', authorization:'Bearer '+key,'content-type':'application/json',
        ...(body?{'content-length':String(Buffer.byteLength(body))}:{}),
      }
    });
  };
  const save=async payload=>{
    const result=await library(payload);
    assert.equal(result.status,200);
    return (await result.json()).id;
  };
  const call = (suffix = '', body, token = key, host = 'album.test') =>
    app.mf.dispatchFetch(endpoint.replace('album.test', host) + suffix, {
      method: body ? 'POST' : 'GET', body, headers: {
        origin: 'https://album.test', authorization: 'Bearer ' + token, 'x-upload-id': crypto.randomUUID(),
        ...(album?{'x-album':album}:{}),
      },
    });
  try {
    app = await start(directory, 0, key);
    assert.equal((await call('', null, 'x'.repeat(43))).status, 401);
    assert.equal((await call('', null, key, 'different.test')).status, 401);
    const before = await call();
    assert.equal(before.status, 200);
    assert.equal((await before.json()).capacity, 4_800_000_000);
    const initial=await (await library()).json();
    for (const list of ['projects','albums','members','photos']) assert.equal(initial[list].length,0);
    const project=await save({action:'project',title:'가족',description:'',scope:'hidden'});
    const other=await save({action:'project',title:'친구',description:'',scope:'region'});
    const member=await save({action:'member',name:'친구1',email:''});
    await save({action:'role',project:other,member,version:0,role:'editor'});
    const original = await makePhoto();
    assert.equal((await call('',original)).status,400);
    album=await save({action:'album',title:'여행',description:'',project});
    const otherAlbum=await save({action:'album',title:'소풍',description:'',project:other});
    const broken = await call('', original.subarray(0,-2));
    assert.equal(broken.status, 422);
    assert.equal(broken.headers.get('x-photo-error'), 'incomplete-jpeg');
    const jpeg = Buffer.concat([original, Buffer.alloc(128)]);
    const saved = await call('', jpeg);
    assert.equal(saved.status, 201);
    const {id} = await saved.json();
    const path = '/' + id + '/';
    const db=await (await library()).json();
    assert.equal(db.roles.length,1);
    assert.equal(db.roles[0].project,other);
    assert.equal(db.photos[0].album,album);
    assert.equal(db.photos[0].scope,'hidden');
    assert.deepEqual(db.photos[0].auto.pin,[1.5,2.25]);
    assert.equal(db.photos[0].auto.date,'2024-03-09T14:07:05');
    const edit={action:'photo',id,version:1,album,date:'2022-02',place:'제주',region:'제주도',pin:null,scope:'region',caption:'여행'};
    assert.equal((await library({...edit,date:'2022-02-29'})).status,400);
    await save(edit);
    assert.equal((await library(edit)).status,409);
    const batch={action:'publish',id:album,version:1,photos:[{id,version:2}],cover:id};
    assert.equal((await library({...batch,id:otherAlbum})).status,409);
    assert.equal((await library({...batch,cover:''})).status,400);
    await save(batch);
    const published=await (await library()).json();
    assert.ok(published.photos[0].published);
    assert.equal(published.albums.find(a=>a.id===album).cover,id);
    assert.equal((await call(path + 'thumb', null, '')).status, 401);
    assert.equal((await call(path + 'trash', 'x')).status, 200);
    assert.equal((await call(path + 'original')).status, 404);
    await app.mf.dispose();
    app = undefined;
    app = await start(directory, 0, key);
    assert.equal((await call(path + 'restore', 'x')).status, 200);
    const restored=await (await library()).json();
    assert.equal(restored.photos[0].date,'2022-02');
    assert.equal(restored.photos[0].published,0);
    assert.equal(restored.photos[0].pin,null);
    assert.deepEqual(restored.photos[0].auto.pin,[1.5,2.25]);
    assert.equal(restored.albums.find(a=>a.id===album).cover,'');
    for (const format of ['png','webp']) {
      const input=await sharp({create:{width:320,height:200,channels:4,background:'#80704077'}})[format]().toBuffer();
      const added=await call('',input);
      assert.equal(added.status,201);
      const preview=await call('/'+(await added.json()).id+'/view');
      const s=sharp(await preview.arrayBuffer());
      assert.equal((await s.metadata()).hasAlpha,true);
      await s.raw().toBuffer();
    }
    const copy = await call(path + 'view');
    assert.equal((await sharp(await copy.arrayBuffer()).metadata()).width, 2048);
    assert.deepEqual(Buffer.from(await (await call(path + 'original')).arrayBuffer()), jpeg);
  } finally {
    await app?.mf.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
});

test('개인 저장 한도 · 경고 경계, 재시도, 휴지통과 용량 반환', async () => {
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const {mf} = await start(undefined,0,key);
  const origin='https://album.test';
  const request = (path,body,extra={}) => mf.dispatchFetch(origin+'/api/'+path,{
    method:body===undefined?'GET':'POST',body,headers:{origin,authorization:'Bearer '+key,...extra},
  });
  const load = async () => (await request('library')).json();
  const save = async data => {
    const response = await request('library',JSON.stringify(data),{'Content-Type':'application/json'});
    assert.equal(response.status,200);
    return (await response.json()).id;
  };
  try {
    const project=await save({action:'project',title:'한도 검사',description:'',scope:'hidden'});
    const album=await save({action:'album',project,title:'',description:''});
    const headers={'X-Album':album,'X-Upload-Id':crypto.randomUUID()};
    const jpeg=await makePhoto();
    const result=await request('photos',jpeg,headers);
    assert.equal(result.status,201);
    const {id}=await result.json();
    assert.equal((await request('photos',jpeg,headers)).status,200);
    const {used,photos}=await load();
    assert.equal(photos.length,1);
    assert.ok(used>1_000_000);
    for (const [percent,expected] of [[69,0],[70,70],[84,70],[85,85],[94,85],[95,95],[100,95]]) {
      const {prefs}=await load();
      await save({...prefs,action:'prefs',capacity:Math.floor(used*100/percent)});
      assert.equal((await load()).warning,expected);
    }
    assert.equal((await request('photos/'+id+'/trash','')).status,200);
    const trash=await load();
    assert.equal(trash.used,used);
    assert.equal(trash.photos[0].state,'trash');
    const full=await request('photos',jpeg,{...headers,'X-Upload-Id':crypto.randomUUID()});
    assert.equal(full.status,507);
    assert.equal((await load()).reserved,0);
    await save({action:'purge',id,version:trash.photos[0].version,confirm:id});
    const empty=await load();
    assert.equal(empty.used,0);
    assert.equal(empty.warning,0);
    assert.equal(empty.photos.length,0);
    assert.equal((await request('photos/'+id+'/thumb')).status,404);
  } finally { await mf.dispose(); }
});

test('운영자 앨범 · 비공개 접근, 등록, 원본 대조, 재시작, 휴지통과 복원', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memory-map-pilot-'));
  let pilot;
  const request = async (suffix = '', { body, key, token = pilot.token, origin = pilot.url.origin } = {}) => {
    const headers = { origin };
    if (token) headers.authorization = 'Bearer ' + token;
    if (key) headers['x-upload-id'] = key;
    return fetch(new URL('/api/photos' + suffix, pilot.url), {
      method: body !== undefined ? 'POST' : 'GET', headers, body,
    });
  };
  try {
    pilot = await start(directory);
    const previous = pilot.token;
    assert.equal((await fetch(pilot.url)).status, 200);
    assert.equal((await request('', { token: '' })).status, 401);
    const body = await makePhoto(), key = crypto.randomUUID();
    assert.equal((await request('', { key, body, origin: 'https://other.invalid' })).status, 403);
    assert.equal((await request('', { key, body: Buffer.from('invalid') })).status, 422);
    const added = await request('', { body, key });
    assert.equal(added.status, 201);
    const { id } = await added.json();
    assert.equal((await (await request('', { body, key })).json()).id, id);
    const listing = await (await request()).json();
    assert.equal(listing.photos.length, 1);
    assert.ok(listing.used > body.length);
    const path = '/' + id + '/';
    for (const [kind, width] of [['thumb', 480], ['view', 2048]]) {
      const response = await request(path + kind);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const copy = sharp(await response.arrayBuffer());
      const info = await copy.metadata();
      assert.equal(info.width, width);
      assert.equal(info.format, 'webp');
      assert.ok(!info.exif && !info.xmp && !info.iptc);
      await copy.raw().toBuffer();
    }
    await pilot.mf.dispose();
    pilot = undefined;
    pilot = await start(directory);
    assert.equal((await request(path + 'thumb', { token: previous })).status, 401);
    assert.equal((await request(path + 'original', { token: '' })).status, 401);
    assert.deepEqual(Buffer.from(await (await request(path + 'original')).arrayBuffer()), body);
    assert.equal((await request(path + 'trash', { body: '' })).status, 200);
    assert.equal((await request(path + 'view')).status, 404);
    assert.equal((await request(path + 'original')).status, 404);
    const trashed = await (await request()).json();
    assert.equal(trashed.photos[0].state, 'trash');
    assert.equal(trashed.used, listing.used);
    assert.equal((await request(path + 'restore', { body: '' })).status, 200);
    assert.deepEqual(Buffer.from(await (await request(path + 'original')).arrayBuffer()), body);
  } finally {
    await pilot?.mf.dispose();
    await rm(directory, { recursive: true, force: true, maxRetries: 4 });
  }
});
