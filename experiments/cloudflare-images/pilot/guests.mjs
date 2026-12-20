import { createHash,randomBytes,randomInt,scryptSync,timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { jsonBody } from './album.mjs';
import { deny } from './access.mjs';

const week=7*86400000;
const cookie='__Host-mm-member';
const token=()=>randomBytes(32).toString('base64url');
const hash=value=>createHash('sha256').update(value).digest('hex');
const passwordKey=(password,salt)=>scryptSync(password,salt,32,{N:16384,r:8,p:5});
const validToken=value=>typeof value==='string' && /^[\w-]{43}$/.test(value);
const memberByMail=(lib,email)=>lib.all('member').find(m=>m.email===email);
function problem(code,status=400) {
  throw new Response(null,{status,headers:{'X-Photo-Error':code}});
}
function limit(lib,key) {
  const now=Date.now();
  // Only use a constant key or an existing account/invitation as the bucket.
  const last=lib.get('attempt',key);
  if (last && last.until>now && last.count>=5) deny(429);
  return ()=>lib.put('attempt',key,last && last.until>now?
    {...last,count:last.count+1}:{until:now+60000,count:1});
}
function clean(lib) {
  for (const kind of ['guestSession','invite','attempt']) {
    lib.sql.exec("DELETE FROM records WHERE kind=? AND COALESCE(json_extract(data,'$.expires'),json_extract(data,'$.until'))<=?",kind,Date.now());
  }
}
function publicInvites(lib) {
  return lib.all('invite').filter(i=>i.expires>Date.now()).map(i=>({
    id:i.id,project:i.project,member:i.member,role:i.role,expires:i.expires,
    pending:!!i.request,email:i.request?.email||'',
  }));
}
export function roster(lib) {
  return {invites:publicInvites(lib),accounts:lib.all('account').map(a=>a.id)};
}

export async function invitations(req,lib) {
  if(req.method!=='POST') deny(405);
  const cmd=await jsonBody(req,3000);
  return lib.store.atomic(()=>{
    clean(lib);
    if(cmd?.action==='issue') {
      const project=lib.require('project',cmd.project);
      if(project.archived || !['admin','editor','viewer'].includes(cmd.role)) deny(400);
      const member=cmd.member?lib.require('member',cmd.member).id:
        lib.command({action:'member',name:cmd.name,email:cmd.email||''});
      const key=project.id+'/'+member;
      const prior=lib.get('role',key);
      if(prior?.granted) deny(409);
      lib.cancelInvites(member,project.id);
      lib.put('role',key,{member,project:project.id,role:cmd.role,granted:false});
      const secret=token(),id=crypto.randomUUID(),expires=Date.now()+week;
      lib.put('invite',id,{member,project:project.id,role:cmd.role,expires,secret:hash(secret)});
      return Response.json({token:secret,expires,id,member});
    }
    const invite=lib.require('invite',cmd?.id);
    if(cmd.action==='cancel') {
      lib.remove('invite',invite.id);
      return Response.json({});
    }
    const r=invite.request;
    if(cmd.action!=='approve' || !r || invite.expires<=Date.now()) deny(409);
    if(typeof cmd.code!=='string' || hash(cmd.code)!==r.check) problem('approval-code');
    const m=lib.require('member',invite.member);
    const key=invite.project+'/'+m.id;
    const role=lib.require('role',key);
    if(role.role!==invite.role || role.granted || lib.require('project',invite.project).archived) deny(409);
    const account=lib.get('account',m.id);
    const other=memberByMail(lib,r.email);
    if ((other && other.id!==m.id) || (m.email && m.email!==r.email)) deny(409);
    if (account) {
      if(account.uid!==r.uid) deny(409);
    } else {
      if (!r.credential) deny(409);
      lib.put('account',m.id,{...r.credential,uid:crypto.randomUUID()});
      lib.put('member',m.id,{...m,email:r.email});
      // Any pending registration for this same profile needs a fresh sign-in.
      for(const other of lib.all('invite')) {
        if(other.member===m.id && other.request) lib.remove('invite',other.id);
      }
    }
    lib.put('role',key,{...role,granted:true});
    lib.remove('invite',invite.id);
    return Response.json({});
  });
}

function sessionId(req) {
  const value=(req.headers.get('cookie')||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1);
  return validToken(value)?hash(value):null;
}
export function guestUser(req,lib) {
  const sid=sessionId(req);
  const session=sid && lib.get('guestSession',sid);
  if(!session || session.expires<=Date.now() || !lib.get('account',session.member)) return null;
  return {member:session.member,sid};
}
function sessionResponse(secret='') {
  return Response.json({ok:true},{headers:{'Set-Cookie':
    cookie+'='+secret+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+(secret?week/1000:0)}});
}
function verify(lib,m,password) {
  const account=m && lib.get('account',m.id);
  const bucket=account?m.id:'unknown';
  const failed=limit(lib,bucket);
  const computed=passwordKey(password,account?.salt||'unregistered');
  if(!account || !timingSafeEqual(computed,Buffer.from(account.check,'hex'))) {
    failed();
    return null;
  }
  lib.remove('attempt',bucket);
  return account;
}

export async function guestAuth(req,lib) {
  if(req.method!=='POST') deny(405);
  const c=await jsonBody(req,2500);
  if(c?.action==='logout') {
    const sid=sessionId(req);
    if(sid) lib.remove('guestSession',sid);
    return sessionResponse();
  }
  if(!['join','login'].includes(c?.action) || typeof c.password!=='string' || c.password.length<12 ||
    c.password.length>128 || typeof c.email!=='string' || c.email.length>160) deny(400);
  const email=c.email.trim().toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) deny(400);
  const existing=memberByMail(lib,email);
  if(c.action==='login') {
    if(!verify(lib,existing,c.password)) problem('sign-in',401);
    clean(lib);
    const secret=token();
    const old=sessionId(req);
    if(old) lib.remove('guestSession',old);
    lib.put('guestSession',hash(secret),{member:existing.id,expires:Date.now()+week});
    return sessionResponse(secret);
  }
  if(!validToken(c.token)) problem('expired',410);
  const digest=hash(c.token);
  const invite=lib.all('invite').find(i=>i.secret===digest);
  if (!invite || invite.request || invite.expires<=Date.now()) problem('expired',410);
  const m=lib.require('member',invite.member);
  const role=lib.get('role',invite.project+'/'+m.id);
  if(!role || role.granted || role.role!==invite.role || lib.require('project',invite.project).archived) deny(409);
  const failed=limit(lib,invite.id);
  if((m.email && m.email!==email) || (existing && existing.id!==m.id)) {
    failed(); problem('invite-account');
  }
  const code=String(randomInt(100000,1000000));
  const request={email,check:hash(code)};
  if(lib.get('account',m.id)) {
    const account=verify(lib,m,c.password);
    if(!account) problem('sign-in',401);
    request.uid=account.uid;
  } else {
    const salt=token();
    request.credential={salt,check:passwordKey(c.password,salt).toString('hex')};
  }
  // No await between the final validity check and consuming the link.
  lib.put('invite',invite.id,{...invite,secret:null,request});
  return Response.json({code});
}
