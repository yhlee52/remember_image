import { $,esc,btn,tool,icon,option,options,picture,byId,dateOf,pinOf,titleOf,sortByDate,
  bytes,scopes,roles,api,send,load,setKey,guestMode,security,notify,report,source,mount,release,saveFile } from './common.js';
import { mapFrame,mapView,pinEditor } from './map.js';
import { exportBackup,restoreBackup } from './backup.js';

let db, project, album, shown=[], stopMap, editor, dirty=false, busy=false, retry=[], zoom=1, controller;
let viewing=[],at=0, mapPrivate=true, previewId='';
const fresh = id => ({ id, album:'', tab:'albums', year:'', order:'desc', q:'' });
let page=fresh(localStorage.getItem('project')||'');
const sheet=$('sheet'), viewer=$('viewer'), main=$('main');
const current = () => db.projects.filter(p=>!p.archived);
const albumFor = p => byId(db.albums,p.album);
const photo = id => byId(db.photos,id);
const projectFor = a => byId(db.projects,a.project);
const live = p => p.state==='visible';
const available = p => live(p) && !albumFor(p).archived && !projectFor(albumFor(p)).archived;
const photosOf = a => db.photos.filter(p=>p.album===a.id && live(p));
const sort = (a,b)=>sortByDate(a,b,page.order);
const roleOf = (id,group=project.id)=>db.roles.find(r=>r.project===group && r.member===id);
const canAdd=()=>!previewId && project && project.role!=='viewer';
const canManage=a=>canAdd() && (!db.guest||a.mine||project.role==='admin');
const stamp = d => new Date(d).toLocaleString('ko-KR',{dateStyle:'medium',timeStyle:'short'});
const MB=1_000_000;
const asMB=n=>(n/MB).toLocaleString('ko-KR',{maximumFractionDigits:2})+' MB';
const occupied=r=>r.used+r.reserved;
const room=r=>r.limit===null?'공용 잔여 '+bytes(r.left):'전용 '+bytes(r.limit)+' 중 '+bytes(r.left)+' 남음';
function spaceWarning(r) {
  const shared=r.limit===null;
  const capacity=shared?db.space.pool:r.limit;
  const used=shared?db.space.sharedUsed:occupied(r);
  const level=db.prefs.warnings.filter(n=>used*100>=n*capacity).at(-1);
  if (r.left<=0) return shared?'공용 공간을 모두 사용했습니다.':'프로젝트 배정량을 모두 사용했습니다.';
  if (level) return (shared?'공용 공간을 ':'프로젝트 배정량을 ')+level+'% 이상 사용했습니다.';
  return db.warning?'전체 저장 공간을 '+db.warning+'% 이상 사용했습니다.':'';
}
const tabs = {albums:['앨범','album'],history:['시간 기록','history'],map:['지도','map'],members:['멤버','users']};
const nameOf = id => byId(db.members,id)?.name || '멤버';
const badge = (s,cls='')=>`<span class="badge ${cls}">${esc(s)}</span>`;
const action = (name,t,id='')=>btn(name,t,'','quiet',id);
const title = (t,desc='')=>`<div><h1>${esc(t)}</h1>${desc?`<p>${esc(desc)}</p>`:''}</div>`;
const blank = (t,p,extra='')=>`<div class="blank"><img src="/vendor/landscape.svg" alt="" width="187" height="118">
  <h2>${esc(t)}</h2><p>${esc(p)}</p>${extra}</div>`;
const projectAlbums = () => db.albums.filter(a=>a.project===project.id&&!a.archived);
const match = (s,q) => s.toLowerCase().replace(/\s/g,'').includes(q.toLowerCase().replace(/\s/g,''));
const navBtn = (key,label,glyph,active) => btn(key,label,glyph,'nav'+(active?' active':''));
const stay = () => history.replaceState({page,scroll:scrollY},'');
function go(changes, push=true) {
  if (busy) return;
  if (push) stay();
  page={...page,...changes};
  if (push) history.pushState({page,scroll:0},'');
  render();
  if (push) window.scrollTo(0,0);
}
function selectProject(id) { previewId=''; go(fresh(id)); }
function setTab(tab) { go({tab,year:'',q:'',album:tab==='members'?'':page.album}); }
function openAlbum(id) { go({album:id,tab:'albums',year:'',q:''}); }
function roleView(p) {
  if (!previewId) return p;
  return { ...p, auto:{}, date:dateOf(p), pin:p.scope==='exact'?pinOf(p):null,
    place:p.scope==='exact'?p.place:p.scope==='region'?p.region:'',region:'' };
}

function side() {
  const used=db.used+db.reserved;
  const menu=current().map((p,i)=>`<button class="group ${p.id===project.id?'active':''}" data-act="group" data-id="${p.id}">
    <span class="letter c${i%5}">${esc(Array.from(p.title)[0])}</span><span>${esc(p.title)}</span></button>`).join('');
  $('identity').textContent=Array.from(db.prefs.nickname)[0];
  $('identity').title=db.prefs.nickname+' · 내 정보';
  if (db.guest) {
    mount($('sidebar'),`<div class="side-heading"><h3>참여 프로젝트</h3></div><nav>${menu}</nav>
      <div class="mobile-select"><select aria-label="프로젝트 선택" id="project-select">
      ${current().map(p=>option(p.id,p.title,project.id)).join('')}</select></div>
      <div class="secondary">${navBtn('trash','휴지통','trash',page.tab==='trash')}</div>`);
    return;
  }
  mount($('sidebar'),`<div class="side-heading"><h3>프로젝트</h3>${tool('new-project','plus','프로젝트 만들기')}</div>
    <nav>${menu}</nav>${btn('new-project','새 프로젝트','plus','dashed')}
    <div class="mobile-select"><select aria-label="프로젝트 선택" id="project-select">
    ${current().map(p=>option(p.id,p.title,project.id)).join('')}</select>${tool('new-project','plus','프로젝트 만들기')}</div>
    <div class="secondary">
    ${navBtn('trash','휴지통','trash',page.tab==='trash')}
    ${navBtn('admin','관리 · 백업','gear',page.tab==='admin')}</div>
    <div class="meter"><div class="line"><strong>저장 공간</strong><small>${Math.floor(used/db.prefs.capacity*100)}%</small></div>
    <progress id="storage" max="${db.prefs.capacity}" value="${used}"></progress>
    <small id="usage">${bytes(used)} / ${bytes(db.prefs.capacity)}</small></div>`);
}
function filterBar(groups,rows) {
  const years=new Set();
  for (const p of rows) years.add(dateOf(p)?.slice(0,4)||'?');
  const list=Array.from(years).sort((a,b)=>a==='?'?1:b==='?'?-1:b.localeCompare(a));
  if (page.year && !years.has(page.year)) page.year='';
  return `<div class="filters"><span>${groups?'앨범 '+groups.length+'개 · ':''}사진 ${rows.length}장</span>
    <select aria-label="연도" id="year">${option('','전체 연도',page.year)}${list.map(y=>option(y,y==='?'?'날짜 미상':y+'년',page.year)).join('')}</select>
    <select aria-label="정렬" id="order">${options({desc:'최신순',asc:'오래된순',added:'최근 추가순'},page.order)}</select></div>`;
}
function grid(rows,cls='') {
  return `<div class="grid ${cls}">${rows.map(p=>`<button class="tile" data-act="photo" data-id="${p.id}">
    ${picture(p)}${!p.published?badge('초안'):''}${pinOf(p)?icon('pin'):''}</button>`).join('')}</div>`;
}
function timeline(rows) {
  if (page.order==='added') return grid(rows);
  const days=new Map();
  for (const p of rows) {
    const date=dateOf(p).slice(0,10);
    if (!days.has(date)) days.set(date,[]);
    days.get(date).push(p);
  }
  return (days.size>1?`<div class="date-links">${[...days].map(([d,ps],i)=>`<a href="#day-${i}">${titleOf(d)} · ${ps.length}</a>`).join('')}</div>`:'')+
    [...days].map(([d,ps],i)=>`<section id="day-${i}" class="day"><h3>${titleOf(d)} <small>${ps.length}장</small></h3>${grid(ps)}</section>`).join('');
}

function cards(groups,rows) {
  const cards=groups.map(a=>{
    const ps=rows.filter(p=>p.album===a.id).sort((a,b)=>sortByDate(a,b,'asc'));
    const dated=ps.filter(p=>dateOf(p)), start=dateOf(dated[0]||{}), end=dateOf(dated.at(-1)||{});
    const cover=byId(ps,a.cover)||(!a.published?ps[0]:null);
    const html=`<button class="card" data-act="album" data-id="${a.id}">
      <span class="cover">${cover?picture(cover):icon('album')}
        ${!a.published?badge('비공개 초안'):ps.some(p=>!p.published)?badge('새 초안'):''}
        <b>${ps.length}장</b></span>
      <span class="card-info"><strong>${esc(a.title)}</strong>
      <small>${titleOf(start)}${end && end.slice(0,10)!==start.slice(0,10)?' – '+titleOf(end):''}</small>
      ${a.description?`<span>${esc(a.description)}</span>`:''}</span></button>`;
    return {id:a.id,date:start,created:a.created,published:ps.reduce((t,p)=>Math.max(t,p.published||(!a.published?p.created:0)),a.published||0),html};
  }).sort(sort);
  const sections=new Map();
  for (const card of cards) {
    const year=page.order==='added'?'최근 추가':card.date?card.date.slice(0,4)+'년':'날짜 미상';
    if (!sections.has(year)) sections.set(year,[]);
    sections.get(year).push(card.html);
  }
  return [...sections].map(([year,list])=>`<section><h3>${year}</h3><div class="cards">${list.join('')}</div></section>`).join('');
}
function render() {
  stopMap?.();stopMap=null;
  if(db.guest && ['admin','members'].includes(page.tab)) page.tab='albums';
  $('identity').hidden=!!db.guest;
  $('logout').title=db.guest?'멤버 로그아웃':'이 탭 잠그기';
  $('logout').setAttribute('aria-label',$('logout').title);
  project=byId(current(),page.id)||current()[0];
  $('shell').classList.toggle('onboard',!project);
  $('sidebar').hidden=!project;
  $('search').closest('label').hidden=!project;
  if (!project) {
    album=null;previewId='';shown=[];
    if(db.guest) return mount(main,blank('참여 중인 프로젝트가 없습니다','초대한 분에게 승인 상태를 확인한 뒤 새로고침해 주세요.',action('refresh','새로고침')));
    $('identity').textContent=Array.from(db.prefs.nickname)[0];
    if (page.tab==='admin') return mount(main,adminPage());
    if (page.tab==='trash') return mount(main,trashPage());
    mount(main,`<section class="welcome">
      <img src="/vendor/landscape.svg" alt="" width="242" height="153">
      <h1>${db.projects.length?'새 프로젝트를 만들어 보세요':'첫 프로젝트를 만들어 보세요'}</h1>
      <p>가족, 친구, 여행처럼 함께 기록하고 싶은 주제로 시작하세요.<br>프로젝트마다 앨범과 멤버를 따로 관리할 수 있습니다.</p>
      ${btn('new-project','새 프로젝트 만들기','plus','primary')}
      ${btn('admin',db.projects.length?'보관한 프로젝트 다시 열기':'백업에서 복원하기','history','plain')}
    </section>`);
    return;
  }
  if (page.id!==project.id) page=fresh(project.id);
  localStorage.setItem('project',project.id);
  album=byId(projectAlbums(),page.album);
  if (!album) page.album='';
  if (previewId && !roleOf(previewId)) previewId='';
  $('search').value=page.q;
  side();
  if (page.tab==='admin' || page.tab==='trash') {
    mount(main,page.tab==='admin'?adminPage():trashPage());return;
  }
  const preview=!!previewId;
  let groups=projectAlbums().filter(a=>!preview||a.published);
  let rows=db.photos.filter(p=>available(p)&&albumFor(p).project===project.id&&(!preview||p.published)).map(roleView);
  const q=page.q.trim();
  if (album && !q) rows=rows.filter(p=>p.album===album.id);
  const inAlbum=album&&!q;
  const heading=inAlbum?album:project;
  const budget=db.space.rows[project.id], warning=budget?spaceWarning(budget):'';
  const prefix=`${!preview&&warning?`<div class="warn line"><span>${warning} 휴지통도 포함됩니다.</span>${action('quotas','용량 배정')}</div>`:''}
    ${preview?`<div class="notice line"><span>${esc(nameOf(previewId))} · ${roles[roleOf(previewId).role]}에게 보이는 범위</span>${action('preview-off','미리보기 닫기')}</div>`:''}
    ${inAlbum?btn('up',project.title,'back','plain crumb'):''}
    <div class="headline"><div class="title-block"><div class="title-row"><h1>${esc(heading.title)}</h1>
      ${!preview&&(inAlbum?canManage(album):!db.guest)?tool(inAlbum?'edit-album':'edit-project','edit',inAlbum?'앨범 편집':'프로젝트 편집',heading.id):''}</div>
      ${heading.description?`<p>${esc(heading.description)}</p>`:''}
      ${db.guest?`<small>${esc(db.prefs.nickname)} · ${roles[project.role]}</small>`:
        !preview&&!inAlbum?`<small>${bytes(occupied(budget))} 사용 · ${room(budget)}</small>`:''}</div>
      <div class="actions">${!canAdd()?'':(!inAlbum?btn('new-album','새 앨범','plus'):'')+btn('upload','사진 추가','upload','primary')}</div></div>
    <div class="tabs">${Object.entries(tabs).filter(([k])=>k!=='members'||(!inAlbum&&!preview&&!db.guest))
       .map(([key,[t,k]])=>btn('tab',inAlbum&&key==='albums'?'사진':t,k,'plain'+(!q&&page.tab===key?' active':''),key)).join('')}</div>`;
  if (!q && page.tab==='members' && !preview) { mount(main,prefix+peoplePage()); return; }
  if (q) {
    shown=rows.filter(p=>match([p.place,p.region,p.caption,albumFor(p).title].join(' '),q)).sort(sort);
    const matches=groups.filter(a=>match(a.title+' '+a.description,q));
    mount(main,prefix+`<div class="line"><h2>‘${esc(q)}’ 검색 결과</h2>${action('clear','검색 닫기')}</div>
      <h3>앨범 ${matches.length}개</h3>${cards(matches,rows)}<h3>사진 ${shown.length}장</h3>${grid(shown)}
      ${!shown.length&&!matches.length?'<p>이 프로젝트에서 일치하는 기록을 찾지 못했습니다.</p>':''}`);
    return;
  }
  const albumList = !inAlbum && page.tab==='albums';
  let html=prefix+filterBar(albumList?groups:null,rows);
  const filtered=rows.filter(p=>!page.year||(dateOf(p).slice(0,4)||'?')===page.year).sort(sort);
  shown=filtered;
  if (page.tab==='map') {
    const points=filtered.filter(p=>pinOf(p)&&(preview||mapPrivate||(p.published&&p.scope==='exact')));
    html+=`<div class="line"><h3>지도에 표시된 사진 ${points.length}장</h3>
      ${preview?'':`<label class="check"><input type="checkbox" id="private-pins" ${mapPrivate?'checked':''}>내 비공개 위치 포함</label>`}</div>
      <div class="map-area">${mapFrame('map')}<div id="locations"></div></div>`;
    mount(main,html);
    const el=$('map');
    mapView(el,$('locations'),points,new Set(groups.map(a=>a.cover)),openViewer).then(fn=>{
      if (el.isConnected) stopMap=fn; else fn?.();
    }).catch(report);
    return;
  }
  if (albumList) {
    if (page.year) groups=groups.filter(a=>filtered.some(p=>p.album===a.id));
    html+=groups.length?cards(groups,rows):blank('아직 앨범이 없습니다',canAdd()?'사진을 담을 앨범을 만들어 보세요.':'공유된 앨범이 여기에 표시됩니다.',canAdd()?btn('new-album','새 앨범','plus','primary'):'');
  } else {
    if (album && canAdd()) {
      const drafts=rows.filter(p=>!p.published);
      if (drafts.length) html+=`<div class="notice line"><span>초안 ${drafts.length}장 · 나만 볼 수 있습니다</span>${btn('publish','프로젝트에 담기','check')}</div>`;
    }
    html+=filtered.length?timeline(filtered):blank('아직 사진이 없습니다','촬영 날짜와 장소는 사진을 추가하면 자동으로 읽어 옵니다.',canAdd()?btn('upload','사진 선택','plus','primary'):'');
  }
  mount(main,html);
}

function peoplePage() {
  const rows=db.members.map(m=>{
    const r=roleOf(m.id);
    const invite=db.invites.find(i=>i.project===project.id&&i.member===m.id);
    const status=r?.granted?'참여 중':invite?.pending?'승인 대기':invite?'초대 중':'미참여';
    const controls=r?.granted?action('revoke','접근 회수',m.id):
      invite?.pending?btn('approve','승인하기','','primary',invite.id)+action('cancel-invite','거절',invite.id):
      action('invite',invite?'재발급':'초대하기',m.id)+(invite?action('cancel-invite','취소',invite.id):'');
    return `<article class="person ${invite?.pending?'pending':''}"><div><b>${esc(m.name)}</b> ${badge(status)}
      <small>${esc(invite?.email||m.email||'')}</small>${invite?`<small>${stamp(invite.expires)} 만료</small>`:''}</div>
      <select aria-label="${esc(m.name)}의 역할" data-role="${m.id}">${options({none:'미배정',...roles},r?.role||'none')}</select>
      <div class="actions">${controls}${r?action('preview','공개 범위 보기',m.id):''}${tool('edit-member','edit','멤버 편집',m.id)}</div></article>`;
  });
  return `<section><div class="line"><h2>참여 중 ${1+db.roles.filter(r=>r.project===project.id&&r.granted).length}명</h2>
    <div class="actions">${action('refresh','새로고침')}${action('new-member','명단에 추가')}${btn('invite','지인 초대','plus','primary')}</div></div>
    <p class="invite-help">초대 링크를 한 사람에게만 보내세요. 지인이 신청한 뒤 새로고침하고 전달받은 확인번호로 승인하세요.</p>
    <article class="person"><b>${esc(db.prefs.nickname)} (나)</b>${badge('운영자 · 관리자')}</article>
    ${rows.join('')}<small>기존 지인은 명단 옆 초대하기를 누르세요. 접근 회수는 이 프로젝트에만 적용됩니다. 다시 참여하려면 새 초대가 필요합니다.</small></section>`;
}

async function invitation(data) {
  const result=await (await api('invites',{json:data})).json();
  db=await load();
  render();
  return result;
}
function issueLink(member) {
  const person=member?byId(db.members,member):null;
  const role=person?roleOf(member)?.role:null;
  modal('지인 초대',`<strong>${esc(project.title)}</strong>`+
    (person?`<p>${esc(person.name)} · ${esc(person.email||'이메일 미등록')}</p>`:
      field('지인의 이름 또는 닉네임','name','','required autocomplete="off"')+
      field('지정할 이메일 (선택)','email','','type="email" autocomplete="off"')+
      '<small>이메일을 입력하면 해당 주소로만 신청할 수 있습니다. 다른 프로젝트의 기존 멤버는 명단 옆에서 초대하세요.</small>')+
    `<label>이 프로젝트의 역할<select name="role">${options(roles,role||'viewer')}</select></label>
    <small>열람자는 공유 사진을 보고 감상용 파일을 저장합니다. 편집자는 사진을 올리고 날짜와 공개된 위치를 고칠 수 있습니다. 관리자는 공유 앨범과 표지도 관리합니다. 초대와 승인, 용량 설정은 운영자만 가능합니다.</small>
    <p>승인 뒤에는 이전에 프로젝트에 담은 사진도 보입니다. 재발급하면 이전 링크가 만료됩니다.</p>`,
    async v=>{
      const result=await invitation({action:'issue',project:project.id,member:member||undefined,...v});
      const link=location.origin+'/#invite='+result.token;
      modal('초대 링크가 준비됐습니다',`<p>${esc(person?.name||v.name)} · ${roles[v.role]} · 1회용</p>
        <label>초대 링크<textarea id="invite-link" rows="3" readonly>${esc(link)}</textarea></label>
        ${btn('copy-link','링크 복사','save','primary')}
        <small>${stamp(result.expires)}까지 유효합니다. 닫으면 링크를 다시 볼 수 없습니다.</small>
        <p>카톡이나 문자로 지인에게 직접 보내세요. 지인이 신청을 마치면 확인번호 6자리를 받아 멤버 화면에서 승인하세요.</p>`,
        ()=>true,'완료');
    },'초대 링크 만들기');
}
function approveInvite(id) {
  const i=byId(db.invites,id);
  modal('프로젝트 참여 승인',`<p>${esc(project.title)} · ${roles[i.role]}</p>
    <strong>${esc(nameOf(i.member))} · ${esc(i.email)}</strong>
    <small>이메일은 본인이 입력한 로그인 ID입니다. 알고 있는 연락처로 직접 확인한 지인만 승인하세요.</small>`+
    field('지인이 보내 준 확인번호 6자리','code','','inputmode="numeric" pattern="[0-9]{6}" required autocomplete="off"'),
    async v=>{await invitation({action:'approve',id,code:v.code});},'참여 승인');
}

function adminPage() {
  const p=db.prefs;
  const space=db.space;
  const archived=[...db.projects,...db.albums].filter(a=>a.archived);
  return `<div class="headline">${title('관리 · 백업','운영자 전용 서비스')}${btn('up','프로젝트로','back')}</div>
    <div class="admin-grid">
    <section class="box"><div class="line"><h2>내 정보</h2>${action('settings','설정 변경')}</div>
    <strong>${esc(p.nickname)}</strong><p>프로젝트 ${db.projects.length}개 · 앨범 ${db.albums.length}개 · 사진 ${db.photos.length}장</p>
    <p>등록한 멤버 ${db.members.length}명 · 승인 대기 ${db.invites.filter(i=>i.pending).length}건</p>
    ${action('security',db.secondFactor?'2단계 인증 해제':'2단계 인증 설정')}${btn('lock','이 탭 잠그기','lock')}</section>
    <section class="box"><div class="line"><h2>저장 공간</h2>${action('settings','한도 변경')}</div>
    <strong>${bytes(db.used)} / ${bytes(p.capacity)}</strong>
    <progress max="${p.capacity}" value="${db.used+db.reserved}"></progress>
    <p>저장 중 ${bytes(db.reserved)} · 휴지통 ${bytes(db.photos.filter(p=>!live(p)).reduce((n,p)=>n+p.bytes,0))}</p>
    <p>경고 기준 ${p.warnings.join(' / ')}% · 한 번에 ${p.maximum}장 · 장당 ${p.fileLimit}MB</p>
    <small>월 예상 비용 · 집계 전</small></section>
    <section class="box wide">
      <div class="line"><h2>프로젝트별 저장 공간</h2>${db.projects.length?action('quotas','용량 배정'):action('new-project','새 프로젝트')}</div>
      <div class="budget-summary">
        <div>전용 배정<strong>${asMB(space.allocated)}</strong></div>
        <div>공용 사용<strong>${asMB(space.sharedUsed)}</strong></div>
        <div>공용 잔여<strong>${asMB(space.pool-space.sharedUsed)}</strong></div>
      </div>
      ${db.projects.map(group=>{
        const r=space.rows[group.id];
        return `<div class="budget-row"><div><strong>${esc(group.title)}${group.archived?' · 보관 중':''}</strong>
          <small>${room(r)}</small></div><span>${bytes(occupied(r))} 사용</span></div>`;
      }).join('')}
      <small>배정하지 않은 프로젝트는 공용 공간을 함께 씁니다. 보관한 프로젝트와 휴지통도 용량에 포함됩니다.</small>
    </section>
    <section class="box wide"><h2>백업과 복원</h2>
      <p>최근 백업 파일 생성 · ${p.backup?stamp(p.backup):'기록 없음'}</p>
      <p>운영자가 올린 원본과 앨범·보정값·멤버 명단을 ZIP에 저장합니다. 다른 사람의 사진, 휴지통, 계정과 접속 권한은 제외됩니다. 암호화되지 않은 파일이므로 안전한 곳에 보관하세요.</p>
      <div class="actions">${btn('export','백업 내려받기','save','primary')}${btn('import','백업에서 복원','history')}</div></section>
    <section class="box wide"><h2>보관한 프로젝트와 앨범</h2>
      ${archived.map(a=>`<div class="line"><span>${a.project?'앨범':'프로젝트'} · ${esc(a.title)}</span>${action(a.project?'unarchive-album':'unarchive-project','다시 열기',a.id)}</div>`).join('')||'<p>보관한 항목이 없습니다.</p>'}
      ${btn('trash','휴지통 열기','trash')}</section></div>`;
}
function trashPage() {
  const ps=db.photos.filter(p=>!live(p)).sort((a,b)=>b.deleted-a.deleted);
  return `<div class="headline">${title('휴지통','새로 삭제한 사진은 30일 동안 보관하며 복원하면 개인 초안이 됩니다.')}${btn('up','프로젝트로','back')}</div>
    ${ps.map(p=>`<article class="trash-row">${picture(p)}<div><strong>${esc(projectFor(albumFor(p)).title)} · ${esc(albumFor(p).title)}</strong>
    <small>${titleOf(dateOf(p))} · ${p.deleted?Math.max(0,Math.ceil(30-(Date.now()-p.deleted)/86400000))+'일 남음':'기존 보관분 · 기한 없음'}</small></div>
    <div>${action('restore','복원',p.id)}${btn('purge','영구 삭제','','plain danger',p.id)}</div></article>`).join('') ||
    blank('휴지통이 비어 있습니다','삭제한 사진은 여기서 복원할 수 있습니다.')}`;
}

function closeSheet(force=false) {
  if (!force && (busy || (dirty && !confirm('저장하지 않은 변경을 버릴까요?')))) return false;
  dirty=false;editor?.close();editor=null;sheet.close();mount(sheet,'');return true;
}
function modal(t,html,save,label='저장') {
  if (sheet.open) closeSheet(true);
  mount(sheet,`<div class="line modal-head"><h2 id="sheet-title">${esc(t)}</h2>${tool('close','close','닫기')}</div>
    <form id="edit"><div class="fields">${html}</div><div class="inline-note" role="status"></div>
    <div class="form-foot">${btn('close','취소')}<button class="primary" type="submit">${esc(label)}</button></div></form>`);
  dirty=false;sheet.showModal();
  const form=$('edit');
  form.oninput=()=>{dirty=true;};
  form.onsubmit=async e=>{
    e.preventDefault();
    if (busy) return;
    const values=Object.fromEntries(new FormData(form));
    const submit=form.querySelector('[type="submit"]');
    submit.disabled=true;busy=true;
    try {
      const result=await save(values,form);
      if (result!==false && form.isConnected) closeSheet(true);
    } catch (err) { report(err); }
    finally { submit.disabled=false;busy=false; }
  };
}
const field=(t,k,value='',attrs='')=>`<label>${esc(t)}<input name="${k}" value="${esc(value)}" maxlength="80" ${attrs}></label>`;
const area=(t,k,value='')=>`<label>${esc(t)}<textarea name="${k}" rows="3" maxlength="1000">${esc(value)}</textarea></label>`;
const scopeField = value=>`<label>위치 공개 범위<select name="scope">${options(scopes,value)}</select></label>`;
const revision = item => item?{id:item.id,version:item.version}:{};
const quotaValue=value=>value===''?null:Number(value)*MB;
const quotaHint='빈칸은 공용 공간을 사용합니다. 0을 입력하면 빈 프로젝트에 사진 추가를 막습니다.';
function quotaInput(group,name) {
  const min=group?Math.ceil(occupied(db.space.rows[group.id])/MB):0;
  return `<input type="number" inputmode="numeric" min="0" max="${Math.floor(db.prefs.capacity/MB)}" step="1"
    name="${name}" value="${group?.quota==null?'':group.quota/MB}" placeholder="공용" data-min="${min}">`;
}
function editQuotas() {
  const groups=db.projects;
  modal('프로젝트별 용량 배정',`<p>전체 ${asMB(db.prefs.capacity)}에서 프로젝트마다 전용 공간을 나눠 주세요.</p>
    <small>${quotaHint} 보관 중인 프로젝트도 배정량을 유지합니다.</small>
    ${groups.map(g=>`<label class="budget-row"><span>${esc(g.title)}${g.archived?' · 보관 중':''}
      <small>${bytes(occupied(db.space.rows[g.id]))} 사용</small></span>
      <span class="budget-value">${quotaInput(g,g.id)} MB</span></label>`).join('')}
    <output id="remaining" aria-live="polite"></output>`,async values=>{
      const changes=groups.map(g=>({...revision(g),quota:quotaValue(values[g.id])}))
        .filter((c,i)=>c.quota!==(groups[i].quota??null));
      if(changes.length) await update({action:'quotas',changes});
    },'배정 저장');
  const form=$('edit');
  function refresh() {
    let left=db.prefs.capacity;
    let short=false;
    for(const group of groups) {
      const input=form.elements.namedItem(group.id);
      const fixed=quotaValue(input.value);
      const current=occupied(db.space.rows[group.id]);
      left-=fixed??current;
      const insufficient=fixed!==null && fixed<current;
      input.setCustomValidity(insufficient?'최소 '+input.dataset.min+'MB를 배정하거나 빈칸으로 두세요.':'');
      short ||= insufficient;
    }
    const message=$('remaining');
    message.textContent=short?'사용 중인 용량보다 적게 배정할 수 없습니다.':
      left<0?asMB(-left)+' 초과 · 배정량을 줄여 주세요.':'배정 후 공용 잔여 '+asMB(left);
    message.className=short||left<0?'warn':'notice';
    form.querySelector('[type="submit"]').disabled=short||left<0;
  }
  form.addEventListener('input',refresh);
  refresh();
}
async function update(cmd,after) {
  const result=await send(cmd);
  db=await load();
  after?.(result.id);
  render();return result;
}
function editGroup(isAlbum,item) {
  const kind=isAlbum?'album':'project';
  const candidates=item&&isAlbum?photosOf(item).filter(p=>!item.published||p.published):[];
  modal((isAlbum?'앨범':'프로젝트')+(item?' 편집':' 만들기'),
    field(isAlbum?'앨범 이름':'프로젝트 이름','title',item?.title,isAlbum?'placeholder="제목 없는 추억"':'required placeholder="예를 들어 가족 여행"')+
    area('설명','description',item?.description)+
    (isAlbum?'':`<label>전용 저장 공간 (MB)${quotaInput(item,'quota')}</label>
      <small>${quotaHint} 현재 공용 잔여 ${asMB(db.space.pool-db.space.sharedUsed)}</small>`)+
    (isAlbum?(candidates.length?`<fieldset><legend>대표 사진</legend><div class="candidate">
      ${candidates.map(p=>`<label>${picture(p)}<input type="radio" name="cover" value="${p.id}" ${item.cover===p.id?'checked':''}></label>`).join('')}
      </div></fieldset>`:''):scopeField(item?.scope||'hidden')+'<small>앞으로 추가하는 사진의 기본값입니다. 내 지도에서는 원본 위치를 따로 볼 수 있습니다.</small>')+
    (item&&!db.guest?btn('archive','목록에서 보관','','plain',item.id):''),
    async values=>{
      if(!isAlbum) values.quota=quotaValue(values.quota);
      await update({action:kind,...revision(item),...values,project:project?.id},id=>{
      if (!item) { page=isAlbum?{...fresh(project.id),album:id}:fresh(id); previewId=''; }
    }); },item?'저장':'만들기');
}
function editMember(item) {
  const role=item?roleOf(item.id):null;
  modal(item?'멤버 편집':'멤버 추가',field('이름 또는 닉네임','name',item?.name,'required')+
    field('이메일 (선택)','email',item?.email,db.accounts.includes(item?.id)?'type="email" readonly':'type="email"')+
    `<label>${esc(project.title)}의 역할<select name="role">${options({none:'미배정',...roles},role?.role||'viewer')}</select></label>
    <small>새 멤버는 초대와 승인을 마쳐야 접속할 수 있습니다. 승인된 멤버의 역할 변경은 즉시 적용됩니다.</small>`+
    (item?btn('forget','모든 프로젝트에서 멤버 삭제','','plain danger',item.id):''),
    async values=>{
      const {id}=await send({action:'member',...revision(item),...values});
      await update({action:'role',project:project.id,member:id,role:values.role,version:role?.version||0});
    });
}
function settings() {
  const p=db.prefs;
  modal('내 정보와 저장 한도',field('운영자 닉네임','nickname',p.nickname,'required')+
    field('총 용량 (MB, 최대 '+(db.space.maxCapacity/MB).toLocaleString('ko-KR')+')','capacity',p.capacity/MB,
      'required type="number" min="1" max="'+db.space.maxCapacity/MB+'"')+
    field('한 번에 추가할 수 있는 사진 (장)','maximum',p.maximum,'required type="number" min="1" max="30"')+
    field('한 장의 크기 (MB)','fileLimit',p.fileLimit,'required type="number" min="1" max="20"')+
    '<fieldset><legend>용량 안내 기준 (%)</legend><div class="actions">'+
    p.warnings.map((n,i)=>field((i+1)+'단계','w'+i,n,'required type="number" min="1" max="100"')).join('')+
    '</div></fieldset><small>이미 배정하거나 사용 중인 용량보다 한도를 낮출 수 없습니다.</small>',async v=>{
      if (!(+v.w0<+v.w1&&+v.w1<+v.w2)) throw Error('안내 기준을 작은 값부터 입력하세요.');
      await update({action:'prefs',...revision(p),nickname:v.nickname,capacity:+v.capacity*1e6,
        maximum:+v.maximum,fileLimit:+v.fileLimit,warnings:[+v.w0,+v.w1,+v.w2]});
    });
}
function publish() {
  const drafts=photosOf(album).filter(p=>!p.published);
  modal('프로젝트에 담을 사진 선택',`<p>${esc(project.title)} / ${esc(album.title)}</p>
    <small>선택한 사진은 현재와 앞으로 승인되는 프로젝트 멤버에게 보입니다. 위치와 사진 속 글자, 설명을 확인하세요.</small>
    <label class="check"><input type="checkbox" id="all" checked>모두 선택</label>
    <div class="candidate">${drafts.map(p=>`<label>${picture(p)}<input type="checkbox" name="ids" value="${p.id}" checked>
      <small>${scopes[p.scope]}</small></label>`).join('')}</div>
    ${album.published?'':'<fieldset><legend>대표 사진 한 장</legend><div id="candidate" class="candidate"></div></fieldset>'}
    <strong id="selected"></strong>`,async(v,f)=>{
      const selected=new FormData(f).getAll('ids');
      if (!selected.length) throw Error('사진을 선택하세요.');
      await update({action:'publish', ...revision(album),cover:v.cover,photos:selected.map(id=>revision(photo(id)))});
    },'선택한 사진 담기');
  const form=$('edit');
  function count() {
    const ids=new FormData(form).getAll('ids'), cover=form.elements.cover?.value;
    $('all').checked=ids.length===drafts.length;
    $('selected').textContent=ids.length+'장 · '+Object.entries(scopes).map(([key,t])=>
      t+' '+ids.filter(id=>photo(id).scope===key).length).join(' / ');
    if ($('candidate')) mount($('candidate'),ids.map(id=>`<label>${picture(photo(id))}
      <input type="radio" required name="cover" value="${id}" ${cover===id?'checked':''}></label>`).join(''));
  }
  form.onchange=e=>{
    if (e.target.id==='all') for(const cb of form.querySelectorAll('[name="ids"]')) cb.checked=e.target.checked;
    if (e.target.name!=='cover') count();
  };
  count();
}

function editPhoto(p) {
  const auto=p.auto||{}, initial=dateOf(p);
  const shared=!p.mine;
  let pin=pinOf(p), pinMode=p.pin;
  const albums=db.albums.filter(a=>!a.archived&&!projectFor(a).archived&&(!db.guest||a.project===project.id));
  const places=new Set(db.photos.filter(x=>available(x)&&albumFor(x).project===albumFor(p).project).map(x=>x.place).filter(Boolean));
  modal('사진 정보 편집',`<div class="summary">${picture(p)}<div><b>${esc(albumFor(p).title)}</b><small>원본 촬영일 · ${esc(auto.date?.replace('T',' ')||'미상')}</small>
    <small>${auto.pin?'원본 GPS 있음':'원본 GPS 없음'}</small></div></div>
    <label>앨범<select name="album">${albums.map(a=>option(a.id,projectFor(a).title+' / '+a.title,p.album)).join('')}</select></label>
    <label>촬영 날짜<select name="mode">${options({auto:'원본 값 사용',day:'년 · 월 · 일',month:'년 · 월',year:'연도만',unknown:'미상'},
      p.date===null?'auto':!initial?'unknown':initial.length===4?'year':initial.length===7?'month':'day')}</select></label>
    <div class="pair" id="when"><input aria-label="촬영 날짜" name="day"><input aria-label="촬영 시각" name="time" type="time" step="1" value="${esc(initial.slice(11))}"></div>
    <label>장소 이름<input name="place" maxlength="120" value="${esc(p.place)}" list="places" placeholder="예를 들어 성산일출봉"></label>
    <datalist id="places">${[...places].map(x=>option(x,x)).join('')}</datalist>
    <div class="line"><b>지도 위치</b>${action('pin-map','지도에서 선택')}</div>
    <div class="pair">
      <label>위도<input name="lat" type="number" step="any" min="-90" max="90"></label>
      <label>경도<input name="lon" type="number" step="any" min="-180" max="180"></label>
    </div>
    <div class="actions">${action('pin-clear','핀 삭제')}${action('pin-reset','원본 GPS로 복원')}</div>
    <div id="pin-box" hidden>${mapFrame('pin-map')}</div>
    ${scopeField(p.scope)}
    <div id="region">${field('공개할 지역명','region',p.region,'placeholder="예를 들어 제주도"')}</div>
    <small id="exposed"></small>${area('사진 설명','caption',p.caption)}`,async v=>{
      let date=v.mode==='auto'?null:v.mode==='unknown'?'':v.day+(v.mode==='day'&&v.time?'T'+v.time:'');
      if (initial.includes('T') && date!==null && !date.includes('T') &&
          !confirm('기존 촬영 시각을 지우고 저장할까요?')) return false;
      if (!!v.lat!==!!v.lon) throw Error('위도와 경도를 모두 입력하거나 핀을 삭제하세요.');
      if (v.album!==p.album && !confirm('다른 앨범으로 옮기면 비공개 초안이 됩니다. 옮길까요?')) return false;
      await update(shared?{action:'correct',...revision(p),date,pin:pinMode,place:v.place}:
        {action:'photo', ...revision(p),album:v.album,date,pin:pinMode,
        place:v.place,region:v.region,scope:v.scope,caption:v.caption });
      if (viewer.open) viewer.close();
    });
  const f=$('edit').elements;
  if(shared) {
    f.album.closest('label').hidden=true;
    f.scope.closest('label').hidden=true;
    f.caption.closest('label').hidden=true;
    f.mode.querySelector('[value="auto"]').remove();
    sheet.querySelector('.summary div').textContent='공유된 촬영일과 공개된 정확한 위치만 수정할 수 있습니다.';
    sheet.querySelector('[data-act="pin-reset"]').hidden=true;
    $('exposed').hidden=true;
    if(p.scope!=='exact') {
      f.place.closest('label').hidden=true;
      f.lat.closest('.pair').hidden=true;
      sheet.querySelector('[data-act="pin-map"]').closest('.line').hidden=true;
      sheet.querySelector('[data-act="pin-clear"]').closest('.actions').hidden=true;
    }
  }
  let draft=initial.slice(0,10);
  function changeDate() {
    draft=f.day.value||draft;
    const mode=f.mode.value;
    $('when').hidden=['unknown','auto'].includes(mode);
    f.day.type=mode==='year'?'number':mode==='month'?'month':'date';
    f.day.min=mode==='year'?'1000':'';f.day.max=mode==='year'?'9999':'';
    f.day.required=!$('when').hidden;
    f.day.value=draft.slice(0,mode==='year'?4:mode==='month'?7:10);
    f.time.hidden=mode!=='day';
  }
  function exposed() {
    $('region').hidden=shared||f.scope.value!=='region';
    $('exposed').textContent=f.scope.value==='hidden'?'공개 범위에서 장소와 핀 모두 숨김':
      f.scope.value==='region'?'지역명만 표시 · 지도 제외':pin?'장소와 지도 핀 표시':'장소명만 표시 · 지도 제외';
  }
  function setPin(v) {
    pinMode=v;pin=v==='auto'?auto.pin:v;
    f.lat.value=pin?.[0]??'';f.lon.value=pin?.[1]??'';
    editor?.set(pin);exposed();
  }
  f.mode.onchange=changeDate;changeDate();
  f.scope.onchange=exposed;
  setPin(pinMode);
  f.lat.onchange=f.lon.onchange=()=>{
    pinMode=pin=f.lat.value&&f.lon.value?[+f.lat.value,+f.lon.value]:null;
    editor?.set(pin);exposed();
  };
  sheet.querySelector('[data-act="pin-clear"]').onclick=()=>{setPin(null);dirty=true;};
  sheet.querySelector('[data-act="pin-reset"]').onclick=()=>{setPin('auto');dirty=true;};
  sheet.querySelector('[data-act="pin-map"]').onclick=async()=>{
    if (!$('pin-box').hidden) return;
    $('pin-box').hidden=false;
    try {
      const target=$('pin-map');
      const loaded=await pinEditor(target,p=>{setPin(p);dirty=true;});
      if (target.isConnected) editor=loaded;
      else loaded?.close();
    } catch(e) { report(e); }
  };
}
function openViewer(rows,i) {
  viewing=rows;at=i;
  if (!viewer.open) viewer.showModal();
  drawPhoto();
}
function drawPhoto() {
  const p=viewing[at], a=albumFor(p);
  controller?.abort();controller=new AbortController();
  const info=$('info')?.hidden===false;
  const format=p.format.toUpperCase();
  const nav=viewing.length>1;
  mount(viewer,`<div class="line viewer-head"><div><strong>${esc(a.title)}</strong><small>${at+1} / ${viewing.length} · ${titleOf(dateOf(p))}</small></div>
    ${tool('exit','close','닫기')}</div>
    <div class="screen"><div id="zoom-area"><img id="large" alt="${esc(p.caption||'사진 크게 보기')}"></div>
      ${nav?tool('prev','back','이전 사진')+tool('next','back','다음 사진'):''}
      <div id="info" ${info?'':'hidden'}>
        <div class="line"><h3>사진 정보</h3>${tool('details','close','정보 닫기')}</div>
        <dl><dt>촬영 시각</dt><dd>${esc(dateOf(p).replace('T',' ')||'미상')}</dd>
        <dt>장소</dt><dd>${esc(p.place||'미상')}</dd>
        ${pinOf(p)?`<dt>위치</dt><dd>${pinOf(p).map(n=>n.toFixed(5)).join(', ')} ${action('focus-map','지도 보기')}</dd>`:''}
        <dt>앨범</dt><dd>${esc(a.title)}</dd><dt>작성자</dt><dd>${esc(p.by)}</dd>
        <dt>설명</dt><dd>${esc(p.caption||'없음')}</dd>
        ${previewId?'':`<dt>공개 설정</dt><dd>${p.published?scopes[p.scope]:'비공개 초안'}</dd>
        <dt>등록일</dt><dd>${stamp(p.created)}</dd><dt>형식</dt><dd>${esc(format)}</dd>`}</dl>
        ${previewId?'':`<div class="actions">${canManage(a)?btn('cover','대표 사진 지정','album'):''}
        ${p.published&&(p.mine||!db.guest||project.role==='admin')?action('unpublish',p.mine?'초안으로 되돌리기':'작성자 초안으로 반환'):''}</div>`}</div></div>
    <div class="actions viewer-foot">${btn('details','정보','info')}
      ${previewId?'':(canAdd()?btn('edit-photo','편집','edit'):'')+
        (p.mine&&canAdd()?btn('download','원본 저장','save'):btn('save-view','감상용 저장','save'))+
        (p.mine?tool('remove','trash','휴지통으로'):'')}</div>`);
  viewer.querySelector('[data-act="prev"]')?.toggleAttribute('disabled',at===0);
  viewer.querySelector('[data-act="next"]')?.toggleAttribute('disabled',at===viewing.length-1);
  const img=$('large'), area=$('zoom-area');
  source(img,p.id,'view',controller.signal).catch(report);
  zoom=1;
  function scale(n) {
    zoom=Math.min(4,Math.max(1,n));
    img.style.width=img.style.height=zoom*100+'%';
    area.scrollTo((area.scrollWidth-area.clientWidth)/2,(area.scrollHeight-area.clientHeight)/2);
  }
  img.ondblclick=()=>scale(zoom>1?1:2.4);
  area.onwheel=e=>{e.preventDefault();scale(zoom+(e.deltaY>0?-.35:.35));};
  let x,y,dist=0,oldZoom=1;
  const apart=ts=>Math.hypot(ts[0].clientX-ts[1].clientX,ts[0].clientY-ts[1].clientY);
  area.ontouchstart=e=>{
    x=e.touches[0].clientX;y=e.touches[0].clientY;
    if (e.touches.length===2) { dist=apart(e.touches);oldZoom=zoom; }
  };
  area.ontouchmove=e=>{
    if (dist && e.touches.length===2) { e.preventDefault();scale(oldZoom*apart(e.touches)/dist); }
  };
  area.ontouchend=e=>{
    if (dist) {if(!e.touches.length)dist=0;return;}
    const dx=e.changedTouches[0].clientX-x,dy=e.changedTouches[0].clientY-y;
    if (zoom===1 && Math.abs(dx)>60 && Math.abs(dx)>Math.abs(dy)*1.5) step(dx<0?1:-1);
  };
}
function step(n) {
  if (viewing[at+n]) { at+=n;drawPhoto(); }
}
viewer.onclose=()=>{controller?.abort();mount(viewer,'');};
viewer.onkeydown=e=>{
  if (sheet.open) return;
  if (e.key==='ArrowRight') step(1);
  if (e.key==='ArrowLeft') step(-1);
};
sheet.oncancel=e=>{ e.preventDefault();closeSheet(); };
window.onbeforeunload=e=>{ if (busy||dirty) { e.preventDefault();e.returnValue=''; } };

function chooseUpload(files) {
  if (!canAdd() || !files.length || busy) return;
  const {maximum,fileLimit}=db.prefs;
  if (files.length>maximum) return notify('한 번에 '+maximum+'장까지 추가할 수 있습니다.');
  const invalid=files.filter(file=>!file.size||file.size>fileLimit*1e6);
  const selected=files.filter(file=>!invalid.includes(file));
  if (!selected.length) return notify('사진을 읽을 수 없거나 장당 '+fileLimit+'MB를 초과합니다.');
  const albums=projectAlbums();
  const budget=db.space.rows[project.id];
  if (budget?.left<=0) return notify('남은 공간이 없습니다. 관리 · 백업에서 용량을 조정해 주세요.');
  modal('사진 추가',`<div class="notice">${esc(project.title)} · ${selected.length}장 · ${bytes(selected.reduce((n,f)=>n+f.size,0))}</div>
    <small>${budget?room(budget):'프로젝트 저장 공간 사용'} · 원본과 감상용, 썸네일을 합산합니다.</small>
    ${invalid.length?`<p class="warn">크기를 확인해야 하는 ${invalid.length}장은 제외했습니다.</p>`:''}
    <label>저장할 앨범<select name="target">${albums.map(a=>option(a.id,a.title,album?.id)).join('')}<option value="">+ 새 앨범 만들기</option></select></label>
    <div id="new-title">${field('새 앨범 이름','title','','placeholder="제목 없는 추억"')}</div>
    <small>개인 초안으로 저장합니다. 원본은 그대로 두고 날짜와 위치를 읽습니다.</small>`,async v=>{
      let id=v.target;
      if (!id) id=(await send({action:'album',project:project.id,title:v.title,description:''})).id;
      await upload(selected.map(body=>({body,key:crypto.randomUUID(),album:id})));
    },'초안 저장');
  const target=$('edit').elements.target;
  target.onchange=()=>$('new-title').hidden=!!target.value;
  target.onchange();
}
async function upload(items) {
  retry=[];
  const messages=[];
  for (const [i,item] of items.entries()) {
    notify(`${items.length}장 중 ${i+1}번째 저장 중`);
    try { await api('photos',{body:item.body,headers:{'X-Album':item.album,'X-Upload-Id':item.key}}); }
    catch(e) {retry.push(item);messages.push(`${i+1}번째 · ${e.message}`);}
  }
  db=await load();
  const a=byId(db.albums,items[0].album);
  page={...fresh(a.project),album:a.id};
  render();closeSheet(true);
  if (!retry.length) notify('사진 '+items.length+'장을 저장했습니다.');
  else modal('저장하지 못한 사진 '+retry.length+'장',
    `<p>완료한 사진은 앨범에서 확인할 수 있습니다.</p><p>${esc(messages.join('\n'))}</p>`,
    ()=>upload(retry),'실패한 사진만 재시도');
}

async function act(a,id) {
  if (!db || busy) return;
  const p=viewing[at];
  switch(a) {
    case 'group': return selectProject(id);
    case 'up': case 'clear': return go({...fresh(project?.id||''),album:a==='clear'?page.album:''});
    case 'tab': return setTab(id);
    case 'trash': case 'admin': previewId='';return go({...fresh(project?.id||''),tab:a});
    case 'album': return openAlbum(id);
    case 'new-album': return editGroup(true);
    case 'new-project': return editGroup(false);
    case 'edit-project': return editGroup(false,project);
    case 'edit-album': return editGroup(true,album);
    case 'new-member': return editMember();
    case 'refresh': db=await load();return render();
    case 'invite': return issueLink(id);
    case 'approve': return approveInvite(id);
    case 'copy-link': {
      $('invite-link').select();
      try { await navigator.clipboard.writeText($('invite-link').value);notify('복사했습니다. 지인과의 개인 대화에 붙여 넣으세요.'); }
      catch {notify('선택된 링크를 길게 누르거나 Ctrl+C로 복사하세요.');}
      return;
    }
    case 'cancel-invite':
      if(confirm('이 초대를 취소하고 신청 정보를 지울까요?')) await invitation({action:'cancel',id});
      return;
    case 'revoke':
      if(confirm(nameOf(id)+' 님의 이 프로젝트 접근을 회수할까요? 이미 저장한 사본은 회수할 수 없습니다.'))
        await update({action:'role',project:project.id,member:id,role:'none',version:roleOf(id).version});
      return;
    case 'edit-member': return editMember(byId(db.members,id));
    case 'preview': previewId=id;return go(fresh(project.id));
    case 'preview-off': previewId='';return go({...fresh(project.id),tab:'members'});
    case 'settings': return settings();
    case 'quotas': return editQuotas();
    case 'security': {
      const enabled=db.secondFactor;
      const setup=enabled?null:await security('prepare');
      modal(enabled?'2단계 인증 해제':'인증 앱 연결',
        (enabled?'<p>해제하면 접속키만으로 열 수 있습니다. 인증 앱의 새 코드 또는 일회용 복구 코드를 입력하세요.</p>':
          `<p>인증 앱에서 시간 기준 계정을 추가하고 아래 설정 키를 입력하세요. 설정은 10분 안에 마쳐 주세요.</p>
          <code>${esc(setup.seed)}</code><strong>일회용 복구 코드</strong><code>${esc(setup.backup)}</code>
          <p>휴대폰을 잃어버렸을 때 접속키와 복구 코드를 함께 입력하면 2단계 인증이 해제됩니다.</p>
          <label class="check"><input type="checkbox" required>복구 코드를 안전한 곳에 따로 보관했습니다.</label>`)+
          field('인증 코드','code','','type="password" autocomplete="one-time-code" required'),
        async v=>{
          await security(enabled?'disable':'enable',v.code.trim());
          db=await load();render();
        },enabled?'해제':'인증하고 켜기');
      return;
    }
    case 'archive': {
      if (!confirm('목록에서 보관할까요? 사진은 남고 관리 화면에서 다시 열 수 있습니다.')) return;
      const isAlbum=album?.id===id;
      await update({action:'archive',kind:isAlbum?'album':'project',...revision(isAlbum?album:project)},()=>page=fresh(project.id));
      return closeSheet(true);
    }
    case 'unarchive-album': case 'unarchive-project': {
      const parent=a==='unarchive-project';
      return update({action:'archive',kind:parent?'project':'album',...revision(byId(parent?db.projects:db.albums,id))});
    }
    case 'forget':
      if (!confirm('이 멤버의 이름과 모든 프로젝트 배정 기록을 삭제할까요?')) return;
      await update({action:'forget',...revision(byId(db.members,id))});return closeSheet(true);
    case 'publish': return publish();
    case 'upload': return $('pick').click();
    case 'photo': return openViewer(shown,shown.findIndex(r=>r.id===id));
    case 'edit-photo': return editPhoto(p);
    case 'cover': {
      const target=albumFor(p);
      if (target.published&&!p.published) return notify('프로젝트에 담은 사진만 대표 사진으로 지정할 수 있습니다.');
      await update({action:'album',...revision(target),title:target.title,description:target.description,cover:p.id});
      return notify('대표 사진을 지정했습니다.');
    }
    case 'unpublish':
      if(!p.mine && !confirm('이 사진을 공유 목록에서 내리고 작성자의 비공개 초안으로 되돌릴까요?')) return;
      await update({action:'unpublish',...revision(p)});return viewer.close();
    case 'focus-map':
      viewer.close();mapPrivate=true;return go({album:p.album,tab:'map',q:'',year:''});
    case 'prev': return step(-1);
    case 'next': return step(1);
    case 'exit': return viewer.close();
    case 'details': $('info').hidden=!$('info').hidden;return;
    case 'save-view':
      return saveFile(await (await api('photos/'+p.id+'/view')).blob(),'photo-'+p.id+'.webp');
    case 'download':
      if (!confirm('촬영 위치가 포함될 수 있는 원본을 내려받을까요?')) return;
      return saveFile(await (await api('photos/'+p.id+'/original')).blob(),'photo-'+p.id+'.'+p.format);
    case 'remove': case 'restore': {
      const remove=a==='remove';
      if (remove && !confirm('휴지통으로 옮길까요? 30일이 지나면 영구 삭제됩니다.')) return;
      await api('photos/'+(remove?p.id:id)+'/'+(remove?'trash':'restore'),{body:''});
      if (remove) viewer.close();
      db=await load();render();return notify(remove?'휴지통으로 옮겼습니다.':'비공개 초안으로 복원했습니다.');
    }
    case 'purge':
      if (!confirm('원본과 사본을 영구 삭제할까요? 이 작업은 되돌릴 수 없습니다.')) return;
      return update({action:'purge',...revision(photo(id)),confirm:id});
    case 'export':
      if (!confirm('개인 위치와 멤버 정보가 포함된 원본 백업을 이 기기에 저장할까요?')) return;
      busy=true;
      try { await exportBackup(await load()); await update({action:'backup'}); notify('백업 파일을 만들었습니다. 다운로드 완료를 확인하세요.'); }
      finally { busy=false; }
      return;
    case 'import': return $('import').click();
    case 'lock': return lock();
    case 'close': return closeSheet();
  }
}
document.addEventListener('click',e=>{
  const el=e.target.closest('[data-act]');
  if (el) act(el.dataset.act,el.dataset.id).catch(report);
});
document.addEventListener('change',async e=>{
  const el=e.target;
  try {
    if (el.dataset.role) {
      const m=el.dataset.role;
      if (db.invites.some(i=>i.member===m&&i.project===project.id) &&
          !confirm('역할을 바꾸면 대기 중인 초대가 취소됩니다. 변경할까요?')) return render();
      if (roleOf(m)?.granted && !confirm('멤버의 기존 접근 권한이 즉시 바뀝니다. 적용할까요?')) return render();
      await update({action:'role',project:project.id,member:m,role:el.value,version:roleOf(m)?.version||0});
    } else if (el.id==='project-select') selectProject(el.value);
    else if (el.id==='year' || el.id==='order') go({[el.id]:el.value},false);
    else if (el.id==='private-pins') { mapPrivate=el.checked;render(); }
  } catch(error) { render();report(error); }
});
$('glass').innerHTML=icon('search');
$('logout').innerHTML=icon('lock');
$('home').onclick=()=>{if(db&&!busy)selectProject(project?.id||'');};
$('pick').onchange=e=>{const files=Array.from(e.target.files);e.target.value='';chooseUpload(files);};
$('search').oninput=e=>{ if (!busy) go({q:e.target.value,tab:page.tab==='members'?'albums':(page.tab==='admin'||page.tab==='trash')?'albums':page.tab},false); };
$('search').onkeydown=e=>{if(e.key==='Escape')go({q:''},false);};
$('import').onchange=async e=>{
  const file=e.target.files[0];e.target.value='';
  if (!file || busy) return;
  if (!confirm('선택한 백업을 별도 프로젝트와 비공개 초안으로 가져옵니다. 원래 자료는 유지됩니다. 계속할까요?')) return;
  busy=true;
  try { await restoreBackup(file,db,notify);notify('백업을 비공개 초안으로 복원했습니다.'); }
  catch(error) {report(error);}
  finally {busy=false;db=await load();render();}
};
document.ondragover=e=>{ e.preventDefault(); };
document.ondrop=e=>{
  e.preventDefault();
  if (db&&!busy&&!viewer.open&&!sheet.open&&!previewId) chooseUpload(Array.from(e.dataTransfer.files));
};
window.onpopstate=e=>{
  if (!db) return;
  if (viewer.open||sheet.open||busy) {
    history.pushState({page},'');
    if (sheet.open) closeSheet();
    else if (viewer.open) viewer.close();
    return;
  }
  if (e.state?.page) {page=e.state.page;previewId='';render();window.scrollTo(0,e.state.scroll||0);}
};
async function lock() {
  if (busy) return;
  if(db?.guest) {
    try { await api('guest/auth',{json:{action:'logout'}}); }
    catch(e) { report(e);return; }
    localStorage.removeItem('member');
    history.replaceState(null,'','/#member');
    location.reload();
    return;
  }
  if (sessionStorage.getItem('session')) await security('logout').catch(()=>{});
  sessionStorage.removeItem('session');
  sessionStorage.removeItem('pilot');
  location.replace('/');
}
$('logout').onclick=lock;
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
async function unlock() {
  const button=$('login').querySelector('button');
  button.disabled=true;
  try {
    if (!$('otp-label').hidden) {
      const {disabled}=await security('verify',$('otp').value.trim());
      if (disabled) alert('복구 코드로 2단계 인증을 해제했습니다. 관리 화면에서 다시 설정할 수 있습니다.');
    }
    db=await load();$('login-panel').hidden=true;
    $('shell').hidden=$('top').hidden=false;
    $('login').hidden=true;$('notice').hidden=true;
    render();stay();
  } catch (e) { $('login').hidden=false;report(e); }
  finally {
    button.disabled=false;$('otp').value='';
    if ($('login-panel').hidden || $('otp-label').hidden) $('secret').value='';
  }
}
$('login').onsubmit=e=>{e.preventDefault();setKey($('secret').value.trim());unlock();};
let invitationToken=location.hash.startsWith('#invite=')?location.hash.slice(8):'';
const startMember=location.hash==='#member';
if(invitationToken||startMember) history.replaceState(null,'','/');
function selectLogin(member) {
  $('login').hidden=member;
  $('guest-login').hidden=!member;
  $('notice').hidden=true;
  if(!member) { $('guest-login').reset();return; }
  const join=!!invitationToken;
  $('guest-heading').textContent=join?'초대 수락 신청':'멤버 로그인';
  $('guest-help').textContent=join?'처음이면 사용할 이메일과 비밀번호를 정하세요. 기존 멤버는 같은 계정으로 신청하세요.':'초대 수락 후 운영자의 승인이 필요합니다.';
  $('guest-submit').textContent=join?'참여 신청하기':'로그인';
  $('guest-password').autocomplete=join?'new-password':'current-password';
  $('repeat-label').hidden=!join;
  $('repeat-password').required=join;
}
$('to-member').onclick=e=>{e.preventDefault();selectLogin(true);};
$('to-owner').onclick=e=>{e.preventDefault();selectLogin(false);};
async function enterMember() {
  guestMode(true);
  try { db=await load(); }
  catch(e) {guestMode(false);selectLogin(true);throw e;}
  localStorage.setItem('member','yes');
  sessionStorage.removeItem('pilot');
  sessionStorage.removeItem('session');
  setKey(null);
  $('login-panel').hidden=true;
  $('shell').hidden=$('top').hidden=false;
  $('notice').hidden=true;
  render();stay();
}
$('guest-login').onsubmit=async e=>{
  e.preventDefault();
  const email=$('guest-email').value.trim(),password=$('guest-password').value;
  if(invitationToken && password!==$('repeat-password').value) return notify('입력한 두 비밀번호가 다릅니다.');
  $('guest-submit').disabled=true;
  try {
    const result=await (await api('guest/auth',{json:{action:invitationToken?'join':'login',
      token:invitationToken,email,password}})).json();
    $('guest-password').value=$('repeat-password').value='';
    if(result.code) {
      invitationToken='';
      selectLogin(true);
      $('proof-number').textContent=result.code;
      $('proof').hidden=false;
      $('guest-heading').textContent='승인을 기다리고 있습니다';
      $('guest-help').textContent='이 화면을 닫기 전에 확인번호를 전달해 주세요.';
      window.scrollTo(0,0);
    } else {
      $('proof-number').textContent='';
      $('proof').hidden=true;
      await enterMember();
    }
  } catch(e) { report(e); }
  finally { $('guest-submit').disabled=false; }
};
if (invitationToken||startMember) selectLogin(true);
else if (sessionStorage.getItem('pilot')) unlock();
else if (localStorage.getItem('member')) enterMember().catch(report);
else selectLogin(false);
window.addEventListener('hashchange',()=>{
  if(location.hash.startsWith('#invite=')) location.reload();
});
