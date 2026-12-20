import { Secret, TOTP } from 'otpauth';
import { digest, jsonBody } from './album.mjs';

const hash = key => digest(new TextEncoder().encode(key));
const random = () => crypto.randomUUID().replaceAll('-','') + crypto.randomUUID().replaceAll('-','');
const error = code => new Response(null,{status:code});

// The edge has already checked the operator key. This optional second factor
// protects every API, including raw images. No secrets are in library exports.
export async function guard(req,library) {
  const {pathname}=new URL(req.url);
  const security=pathname==='/api/security';
  const sid=await hash(req.headers.get('x-session')||'');
  const now=Date.now();
  let payload;
  if (security) {
    if (req.method!=='POST') return error(400);
    payload=await jsonBody(req,1500).catch(()=>null);
    if(!payload?.action) return error(400);
  }
  const code=String(payload?.code||'').trim();
  const recovery=code.length===64 ? await hash(code) : '';
  const session=security?random():'';
  const sessionId=security?await hash(session):'';
  const action=payload?.action;
  const config=library.get('security','factor');
  const tab=library.get('session',sid);
  const active=tab && tab.expires>now && now-tab.last<900000;
  if (!security) {
    if (!config) return;
    if (!active) return error(428);
    if (now-tab.last>60000) library.put('session',sid,{...tab,last:now});
    return;
  }
  if (action==='logout') {
    library.remove('session',sid);
    return Response.json({});
  }
  if (!config && action==='prepare') {
    const seed=new Secret({size:20}).base32;
    const backup=random();
    const key=await hash(backup);
    if(library.get('security','factor')) return error(409);
    library.put('security','pending',{seed,recovery:key,expires:now+600000});
    return Response.json({seed,backup});
  }
  if (config && !['verify','disable'].includes(action)) return error(409);
  if (!config && action!=='enable') return error(409);
  const settings=config||library.get('security','pending');
  if (!settings || settings.expires<=now) return error(410);
  if (settings.blocked>now) return error(429);
  const delta=/^\d{6}$/.test(code) ? new TOTP({secret:settings.seed}).validate({token:code,window:1,timestamp:now}) : null;
  const step=Math.floor(now/30000)+(delta||0);
  const recovered=config && recovery && recovery===settings.recovery;
  if (!recovered && (delta===null || step<=(settings.lastStep||0))) {
    const attempts=(settings.attempts||0)+1;
    library.put('security',config?'factor':'pending',{...settings,attempts:attempts%5,blocked:attempts>=5?now+60000:0});
    return error(403);
  }
  return library.store.atomic(()=>{
    library.remove('security','pending');
    if(recovered||action==='disable'){
      library.remove('security','factor');
      library.sql.exec("DELETE FROM records WHERE kind='session'");
      return Response.json({disabled:true});
    }
    library.put('security','factor',{seed:settings.seed,recovery:settings.recovery,lastStep:step});
    library.sql.exec("DELETE FROM records WHERE kind='session' AND json_extract(data,'$.expires')<=?",now);
    library.put('session',sessionId,{last:now,expires:now+8*3600000});
    return Response.json({session});
  });
}
