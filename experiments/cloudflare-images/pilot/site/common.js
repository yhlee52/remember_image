export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
export const bytes = n => n >= 1e9 ? (n/1e9).toLocaleString('ko-KR',{maximumFractionDigits:2}) + ' GB'
  : n >= 1e6 ? (n/1e6).toFixed(1)+' MB' : n ? Math.ceil(n/1000)+' KB' : '0 MB';
export const dateOf = p => p.date ?? p.auto?.date ?? '';
export const pinOf = p => p.pin === 'auto' ? p.auto?.pin : p.pin;
export const titleOf = s => s ? s.slice(0,10).replace(/^(\d{4})(?:-(\d{2}))?(?:-(\d\d))?$/,(_,a,b,c)=>
  a+'년'+(b?' '+Number(b)+'월':'')+(c?' '+Number(c)+'일':'')) : '촬영일 미상';
export const scopes = { hidden:'위치 숨김', region:'지역만', exact:'정확한 위치' };
export const roles = { admin:'관리자', editor:'편집자', viewer:'열람자' };
export const option = (v,t,current) => `<option value="${esc(v)}" ${String(current)===String(v)?'selected':''}>${esc(t)}</option>`;
export const options = (dict,value) => Object.entries(dict).map(([k,t])=>option(k,t,value)).join('');
export const byId = (list,id) => list.find(r=>r.id===id);
export function sortByDate(a,b,order='desc') {
  const sign = order === 'asc' ? 1 : -1;
  if (order === 'added') return (b.published||b.created)-(a.published||a.created);
  const parts = p => dateOf(p).split(/[-T:]/);
  const x = parts(a), y = parts(b);
  for (let i=0;i<6;i++) {
    if (x[i] && y[i] && x[i] !== y[i]) return sign*(+x[i]-y[i]);
    if (!!x[i] !== !!y[i]) return x[i] ? -1 : 1;
  }
  return b.created-a.created || a.id.localeCompare(b.id);
}
const icons = {
  plus:'M12 5v14M5 12h14', close:'M6 6l12 12M6 18 18 6', back:'M20 12H4m7-7-7 7 7 7',
  album:'M3 6h18v15H3zM6 3h12M3 17l5-5 5 5 3-3 5 5M15 10h.1',
  pin:'M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0M9.5 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0',
  history:'M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2',
  map:'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16',
  users:'M15 21v-2a6 6 0 0 0-12 0v2m2-14a4 4 0 1 0 8 0 4 4 0 1 0-8 0M17 4a4 4 0 0 1 0 7m1 3q4 2 4 6',
  trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  edit:'M14 5 3 16v5h5L21 8l-5-5-2 2 5 5', lock:'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 5v2',
  info:'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0m9 0v5m0-10v.2',
  search:'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 6 6',
  save:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4', upload:'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  folder:'M3 5h7l2 3h9v12H3z', gear:'M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M9 4v4h4V4zM14 10v4h4v-4zM6 16v4h4v-4z',
  check:'M4 12l5 5L20 6', stack:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
};
export const icon = k => k ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[k]}"/></svg>` : '';
export const btn = (act,t,k='',cls='',id='') => `<button type="button" data-act="${act}" data-id="${esc(id)}" class="${cls}">${icon(k)}${esc(t)}</button>`;
export const tool = (act,k,t,id='') => `<button type="button" class="plain small" aria-label="${esc(t)}" title="${esc(t)}" data-act="${act}" data-id="${esc(id)}">${icon(k)}</button>`;
export const picture = p => `<img data-photo="${p.id}" alt="${esc(p.caption||p.place||titleOf(dateOf(p)))}">`;
const messages = {
  400:'입력값과 사진 형식을 확인해 주세요.',401:'접속키를 확인해 주세요.',403:'이 작업에 필요한 권한이 없습니다. 새로고침해 주세요.',
  'approval-code':'지인에게 받은 6자리 확인번호를 다시 확인하세요.',
  'sign-in':'승인 여부와 이메일, 비밀번호를 확인하세요.',
  'expired':'사용했거나 만료된 초대입니다. 초대한 분에게 새 링크를 요청하세요.',
  'invite-account':'초대에 등록된 주소를 확인하세요. 기존 회원은 같은 멤버 이름으로 초대를 받아야 합니다.',
  404:'대상이 사라졌습니다. 새로고침해 주세요.',409:'다른 변경과 겹쳤습니다. 새로고침 후 다시 시도하세요.',
  410:'복원 기한이 지났습니다.',413:'한 장의 파일 크기 한도를 초과했습니다.',
  422:'사진을 읽을 수 없습니다.',507:'저장 공간이 부족합니다. 휴지통도 용량에 포함됩니다.',
  428:'인증 앱의 6자리 코드나 복구 코드를 입력하세요.',429:'인증 시도가 많습니다. 1분 후 다시 시도하세요.',
  'over-allocated':'전용 공간 합계가 전체 한도를 초과합니다. 배정량을 줄여 주세요.',
  'project-full':'이 프로젝트에 배정한 공간이 부족합니다. 관리 · 백업에서 배정량을 늘려 주세요.',
  'shared-full':'공용 잔여 공간이 부족합니다. 관리 · 백업에서 배정량을 조정해 주세요.',
  'project-in-use':'프로젝트 사용량보다 적게 배정할 수 없습니다. 휴지통과 저장 중인 파일도 포함됩니다.',
  'shared-in-use':'공용 공간에 저장된 사진이 있습니다. 전용 배정량을 줄이거나 전체 한도를 늘려 주세요.',
  format:'지원하지 않는 형식입니다.',animated:'움직이는 사진은 정지 이미지로 저장해 주세요.',
  'incomplete-jpeg':'JPG의 끝을 읽을 수 없습니다. 원본 파일을 확인하세요.',
  quota:'이미지 변환 한도에 도달했습니다.',heic:'이 HEIC는 변환할 수 없습니다. JPEG로 내보내세요.',
  conversion:'미리보기를 만들 수 없습니다. 다른 사본으로 시도하세요.',
};
let key = sessionStorage.getItem('pilot');
export function setKey(value) { key=value; }
let guest=false;
export function guestMode(value) { guest=value; }
export async function api(route, {json, body, signal, headers={}}={}) {
  if (json) {
    headers['Content-Type']='application/json';
    body=JSON.stringify(json);
  }
  const auth=route==='guest/auth';
  const owner=!auth&&!guest;
  const res=await fetch('/api/'+(guest&&!auth?'guest/':'')+route,{ method:body===undefined?'GET':'POST',body,signal,
    headers:owner?{ ...headers, Authorization:'Bearer '+key, 'X-Session':sessionStorage.getItem('session')||'' }:headers,
    cache:'no-store',redirect:'error' });
  if (!res.ok) {
    if (res.status===428) {
      sessionStorage.removeItem('session');
      if (!$('shell').hidden) location.reload();
      else $('otp-label').hidden=false;
    }
    if (res.status===401 && !auth) {
      if(guest) localStorage.removeItem('member');
      else sessionStorage.removeItem('pilot');
      if (!$('shell').hidden) location.reload();
      if(guest) throw Error('멤버 로그인이 만료되었습니다. 다시 로그인하세요.');
    }
    if(route==='security' && res.status===403) throw Error('인증 코드가 만료되었거나 일치하지 않습니다. 새 코드를 입력하세요.');
    const code=res.headers.get('X-Photo-Error') || res.status;
    throw Error((messages[code]||'요청에 실패했습니다. 연결을 확인하고 다시 시도하세요.')+' ('+code+')');
  }
  return res;
}
export async function security(action,code='') {
  const data=await (await api('security',{json:{action,code}})).json();
  if(data.session) sessionStorage.setItem('session',data.session);
  if(data.disabled) sessionStorage.removeItem('session');
  return data;
}
export const send = async json => (await api('library',{json})).json();
export async function load() {
  const d=await (await api('library')).json();
  if (!guest) sessionStorage.setItem('pilot',key);
  return d;
}
let timer;
export function notify(message) {
  const n=$('notice'), parent=document.querySelector('#sheet[open]') || document.querySelector('#viewer[open]') || document.body;
  if (parent!==document.body) {
    let note=parent.querySelector('.inline-note');
    if (!note) { note=document.createElement('div');note.className='inline-note';note.setAttribute('role','status');parent.append(note); }
    note.textContent=message;
    return;
  }
  clearTimeout(timer);
  n.textContent=message;n.hidden=false;timer=setTimeout(()=>n.hidden=true,4800);
}
export const report = e => { if (e.name!=='AbortError') notify(e instanceof TypeError?'연결을 확인한 뒤 다시 시도하세요.':e.message); };
export function saveFile(blob, name) {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),45000);
}
const urls=new Map();
export function release(root) {
  for (const [img,url] of urls) if (root.contains(img)||!img.isConnected) {
    URL.revokeObjectURL(url);urls.delete(img);
  }
}
export async function source(img, id, kind='thumb', signal) {
  const file=await (await api('photos/'+id+'/'+kind,{signal})).blob();
  if (!img.isConnected || signal?.aborted) return;
  release(img);
  img.src=URL.createObjectURL(file);urls.set(img,img.src);
}
const observer=new IntersectionObserver(entries=>{
  for (const {isIntersecting,target} of entries) if (isIntersecting) {
    observer.unobserve(target);
    if (target.isConnected) source(target,target.dataset.photo).catch(report);
  }
},{rootMargin:'220px'});
export function mount(el,html) {
  for (const img of el.querySelectorAll('[data-photo]')) observer.unobserve(img);
  release(el);el.innerHTML=html;
  for (const img of el.querySelectorAll('[data-photo]')) observer.observe(img);
}
export function loadScript(path,globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((ok,no)=>{
    const script=document.createElement('script');
    script.src=path;script.onload=()=>ok(window[globalName]);script.onerror=()=>no(Error('구성 요소를 불러오지 못했습니다. 다시 시도하세요.'));
    document.head.append(script);
  });
}
