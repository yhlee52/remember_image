import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makePhoto} from '../fixture.mjs';
import {start} from './local.mjs';
import {guestAuth} from './guests.mjs';
import {createHash} from 'node:crypto';
import sharp from 'sharp';

const origin='https://album.test';
const credentials={email:'invitee@example.test',password:'only-for-local-test-123'};
async function withSite(run) {
  const {mf,token}=await start(undefined,0,crypto.randomUUID().replaceAll('-','')+'x'.repeat(11));
  const call=(path,body,session,headers={})=>mf.dispatchFetch(origin+'/api/'+(session==null?'':'guest/')+path,{
    method:body===undefined?'GET':'POST',
    body:body===undefined||typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body),
    headers:{origin,...(session==null?{authorization:'Bearer '+token}:{cookie:session}),'Content-Type':'application/json',...headers}
  });
  const json=async(path,body,session,status=200)=>{
    const res=await call(path,body,session);
    assert.equal(res.status,status,path+' '+(body?.action||'')+' returned '+res.status);
    return res.ok?res.json():{};
  };
  const read=session=>json('library',undefined,session);
  const change=async(body,session,status)=>(await json('library',body,session,status)).id;
  const group=(title)=>change({action:'project',title,description:'',scope:'hidden'});
  const folder=(project,session,status)=>change({action:'album',title:'Album',project,description:''},session,status);
  const upload=async(album,session,status=201)=>{
    // Access is checked before the body is read. A large body still in flight
    // can cause a local socket reset to hide the expected 403/404 response.
    const jpeg=status===201 ? await makePhoto() :
      await sharp({create:{width:48,height:32,channels:3,background:'#15796b'}}).jpeg().toBuffer();
    const res=await call('photos',jpeg,session,{'x-album':album,'x-upload-id':crypto.randomUUID()});
    assert.equal(res.status,status);
    return res.ok?(await res.json()).id:undefined;
  };
  const publish=(id,photo,session,version=1)=>change({action:'publish',id,version,cover:photo,photos:[{id:photo,version:1}]},session);
  const invite=(project,role='viewer',member)=>json('invites',{action:'issue',project,role,member,name:'Invitee'});
  const join=(link,status,who=credentials)=>json('auth',{action:'join',token:link.token,...who},'',status);
  const approve=(link,code,status)=>json('invites',{action:'approve',id:link.id,code},null,status);
  const login=async(who=credentials)=>{
    const result=await call('auth',{action:'login',...who},'');
    assert.equal(result.status,200);
    const cookie=result.headers.get('set-cookie');
    assert.match(cookie,/Secure; HttpOnly; SameSite=Strict/);
    return cookie.split(';')[0];
  };
  try {await run({call,json,read,change,group,folder,upload,publish,invite,join,approve,login,mf});}
  finally {await mf.dispose();}
}

test('만료된 초대로는 신청할 수 없다',async()=>{
  const token='t'.repeat(43);
  const invite={secret:createHash('sha256').update(token).digest('hex'),expires:Date.now()-1};
  const req=new Request(origin+'/api/guest/auth',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...credentials,action:'join',token})});
  await assert.rejects(guestAuth(req,{all:kind=>kind==='invite'?[invite]:[]}),e=>e.status===410);
});

test('기존 명단에 추가된 역할은 초대 승인을 거쳐야 한다',()=>withSite(async s=>{
  const a=await s.group('First'),b=await s.group('Private');
  const member=await s.change({action:'member',name:'Previously listed',email:credentials.email});
  await s.change({action:'role',member,project:b,role:'admin',version:0});
  const link=await s.invite(a,'editor',member);
  await s.join(link,400,{...credentials,email:'other@example.test'});
  const cross=await s.call('auth',{...credentials,action:'join',token:link.token},'',{origin:'https://other.invalid'});
  assert.equal(cross.status,403);
  const attempts=await Promise.all([1,2].map(()=>s.call('auth',{action:'join',token:link.token,...credentials},'')));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,410]);
  await s.approve(link,(await attempts.find(r=>r.ok).json()).code);
  const session=await s.login();
  assert.deepEqual((await s.read(session)).projects.map(p=>p.id),[a]);
  await s.folder(b,session,404);
  const next=await s.invite(b,'admin',member);
  await s.change({action:'archive',kind:'project',id:b,version:1});
  await s.join(next,410);
  await s.change({action:'archive',kind:'project',id:b,version:2});
  assert.deepEqual((await s.read(session)).projects.map(p=>p.id),[a]);
  const raw=await s.mf.dispatchFetch(origin+'/api/library',{headers:{cookie:session}});
  assert.equal(raw.status,401);
  const operator=await s.mf.dispatchFetch(origin+'/api/invites',{method:'POST',headers:{cookie:session,origin}});
  assert.equal(operator.status,401);
}));

test('초대 수락과 승인 구분, 일회용 링크, 취소와 재발급, 프로젝트별 접근 회수',()=>withSite(async s=>{
  const a=await s.group('A'),b=await s.group('B');
  const first=await s.invite(a);
  const link=await s.invite(a,'viewer',first.member);
  await s.join(first,410);
  const {code}=await s.join(link);
  await s.join(link,410);
  await s.json('auth',{action:'login',...credentials},'',401);
  await s.approve(link,'incorrect',400);
  const pending=JSON.stringify(await s.read());
  assert.ok(!pending.includes(credentials.password) && !pending.includes(link.token) && !pending.includes('"credential"'));
  await s.approve(link,code);
  await s.approve(link,code,404);
  const sid=await s.login();
  assert.deepEqual((await s.read(sid)).projects.map(p=>p.id),[a]);
  const second=await s.invite(b,'editor',link.member);
  await s.join(second,401,{...credentials,password:'wrong-password-0123'});
  const request=await s.join(second);
  assert.equal((await s.read(sid)).projects.length,1);
  await s.json('invites',{action:'cancel',id:second.id});
  await s.approve(second,request.code,404);
  const accepted=await s.invite(b,'editor',link.member);
  await s.approve(accepted,(await s.join(accepted)).code);
  assert.equal((await s.read(sid)).projects.length,2);
  const role=(await s.read()).roles.find(r=>r.project===a);
  await s.change({action:'role',member:link.member,version:role.version,project:a,role:'none'});
  assert.deepEqual((await s.read(sid)).projects.map(p=>p.id),[b]);
  await s.json('auth',{action:'logout'},sid);
  await s.json('library',undefined,sid,401);
  const again=await s.login();
  const m=(await s.read()).members[0];
  await s.change({action:'forget',id:m.id,version:m.version});
  await s.json('library',undefined,again,401);
}));

test('앨범, 사진 주소, 원본 위치와 초안 격리 및 편집자 공동 등록',()=>withSite(async s=>{
  const a=await s.group('Family'),b=await s.group('Hidden');
  const album=await s.folder(a),other=await s.folder(b),blank=await s.folder(a);
  const shared=await s.upload(album),draft=await s.upload(album),secret=await s.upload(other);
  await s.publish(album,shared);
  await s.publish(other,secret);
  const link=await s.invite(a);
  await s.approve(link,(await s.join(link)).code);
  const sid=await s.login();
  const view=await s.read(sid);
  assert.equal(view.albums.length,1);
  assert.deepEqual(view.photos.map(p=>p.id),[shared]);
  for(const hidden of [credentials.email,b,draft,secret,blank,'"auto"','"digest"','"invites"','"quota"']) {
    assert.equal(JSON.stringify(view).includes(hidden),false);
  }
  assert.equal(view.photos[0].pin,null);
  assert.equal((await s.call('photos/'+shared+'/view',undefined,sid)).status,200);
  assert.equal((await s.call('photos/'+shared+'/original',undefined,sid)).status,403);
  for(const photo of [draft,secret]) {
    for(const kind of ['view','thumb','original']) assert.equal((await s.call('photos/'+photo+'/'+kind,undefined,sid)).status,404);
  }
  assert.equal((await s.call('photos',undefined,sid)).status,403);
  await s.json('invites',{action:'issue',project:a},sid,404);
  await s.change({action:'prefs'},sid,403);
  await s.change({action:'role',project:a,member:link.member,role:'admin'},sid,403);
  await s.folder(a,sid,403);
  await s.upload(album,sid,403);
  const changeRole=async role=>{
    const r=(await s.read()).roles[0];
    await s.change({action:'role',project:a,member:link.member,version:r.version,role});
  };
  await changeRole('editor');
  await s.upload(other,sid,404);
  await s.upload(blank,sid,404);
  const own=await s.folder(a,sid);
  const photo=await s.upload(own,sid);
  assert.equal((await s.read()).photos.some(p=>p.id===photo),false);
  assert.equal((await s.call('photos/'+photo+'/thumb')).status,404);
  assert.equal((await s.call('photos/'+photo+'/original',undefined,sid)).status,200);
  await s.publish(own,photo,sid);
  const op=(await s.read()).photos.find(p=>p.id===photo);
  assert.equal(op.pin,null);
  assert.equal(op.auto,undefined);
  assert.equal((await s.call('photos/'+photo+'/original')).status,403);
  await s.change({action:'correct',id:shared,version:2,date:'2024-12',scope:'exact',caption:'other'},sid);
  const updated=(await s.read()).photos.find(p=>p.id===shared);
  assert.equal(updated.scope,'hidden');
  assert.equal(updated.caption,'');
  assert.equal(updated.date,'2024-12');
  const added=await s.upload(album,sid);
  await s.publish(album,added,sid,2);
  await changeRole('viewer');
  await s.upload(album,sid,403);
  assert.equal((await s.call('photos/'+added+'/original',undefined,sid)).status,403);
  await changeRole('none');
  assert.equal((await s.read(sid)).projects.length,0);
  assert.equal((await s.call('photos/'+added+'/view',undefined,sid)).status,404);
}));
