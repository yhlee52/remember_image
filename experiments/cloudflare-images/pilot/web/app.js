'use strict';
const $ = id => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem('pilot');
if (location.hash) history.replaceState(null, '', location.pathname);
window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
let photos = [], trash = false, busy = false, failed = [], position = 0;
let controller = new AbortController();
let preview;
const grid = $('grid'), viewer = $('viewer');
const statusText = message => { $('status').textContent = message; };
const errorMessage = code => ({
  401: 'PowerShell에 표시된 최신 주소를 # 뒤까지 복사해 다시 열어 주세요.',
  403: '이 PC에서 실행한 전용 주소로 열어 주세요.',
  404: '사진을 찾지 못했습니다. 새로고침해 주세요.',
  409: '같은 요청을 처리 중입니다. 잠시 후 다시 확인하세요.',
  413: '사진 한 장은 20MB까지 추가할 수 있습니다.',
  422: '사진을 변환하지 못했습니다. 정상적인 JPEG 파일로 시도해 주세요.',
  507: '8GB 공간이 부족합니다. 휴지통에 있는 사진도 용량에 포함됩니다.',
}[code] || '저장 상태를 확인할 수 없습니다. PowerShell 실행 상태와 디스크 공간을 확인하세요.');

async function api(path = '', { body, key, signal } = {}) {
  const headers = { Authorization: 'Bearer ' + token };
  if (key) headers['X-Upload-Id'] = key;
  const response = await fetch('/api/photos' + path, {
    method: body === undefined ? 'GET' : 'POST', body, headers, signal, cache: 'no-store',
  });
  if (!response.ok) throw new Error(errorMessage(response.status));
  return response;
}

function report(error) {
  if (error.name === 'AbortError') return;
  if (viewer.open) viewer.close();
  statusText(error instanceof TypeError ? errorMessage() : error.message);
}

function release(img) {
  if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
}

async function image(img, photo, kind, signal) {
  const response = await api('/' + photo.id + '/' + kind, { signal });
  const blob = await response.blob();
  if (!signal.aborted) img.src = URL.createObjectURL(blob);
}

const lazy = new IntersectionObserver(entries => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    lazy.unobserve(target);
    image(target, target.dataset, 'thumb', controller.signal).catch(report);
  }
}, { rootMargin: '240px' });

function render(data) {
  controller.abort();
  controller = new AbortController();
  lazy.disconnect();
  for (const img of grid.querySelectorAll('img')) release(img);
  grid.replaceChildren();
  photos = data.photos.filter(p => p.state === (trash ? 'trash' : 'visible'));
  $('album').hidden = $('toggle').hidden = false;
  $('toggle').querySelector('use').setAttribute('href', trash ? '#back' : '#bin');
  $('toggle').querySelector('span').textContent = trash ? '내 사진' : '휴지통';
  $('title').textContent = trash ? '휴지통' : '내 사진';
  $('count').textContent = photos.length + '장';
  $('add').hidden = trash || !photos.length;
  $('choose').hidden = $('limits').hidden = trash;
  $('empty').hidden = photos.length > 0;
  $('greeting').textContent = trash ? '휴지통이 비어 있습니다' : '첫 사진을 담아 보세요';
  $('tip').textContent = trash ? '이곳에서 사진을 복원할 수 있습니다.' : '사진을 이곳에 끌어 놓거나 직접 선택하세요.';
  $('note').textContent = trash ? '자동 삭제 없이 원본과 용량이 유지됩니다.' : '이 PC에만 저장됩니다. 원본은 따로 보관하세요.';
  $('usage').textContent = (data.used < 1e9 ? (data.used / 1e6).toLocaleString('ko-KR',{maximumFractionDigits:2}) + ' MB'
    : (data.used / 1e9).toFixed(2) + ' GB') + ' / 8 GB';
  $('storage').value = data.used;
  $('warning').hidden = !data.warning;
  $('warning').textContent = data.warning + '% 이상 사용 중입니다. 남은 공간을 확인하세요.';
  photos.forEach((photo, i) => {
    const tile = document.createElement('button'), img = document.createElement('img');
    tile.className = 'tile';
    img.alt = `사진 ${i+1}`;
    img.dataset.id = photo.id;
    tile.append(img);
    if (trash) {
      const restore = document.createElement('span');
      restore.textContent = '복원';
      tile.append(restore);
    }
    tile.onclick = () => trash ? change(photo, 'restore') : openPhoto(i);
    grid.append(tile);
    lazy.observe(img);
  });
}

async function refresh() {
  const data = await (await api()).json();
  sessionStorage.setItem('pilot', token);
  render(data);
}
function lock(value) {
  busy = value;
  for (const name of ['add', 'choose', 'retry', 'toggle']) $(name).disabled = value;
  grid.inert = value;
}
async function add(items) {
  if (busy || trash || !items.length) return;
  if (items.length > 30) return statusText('한 번에 30장까지 선택해 주세요.');
  lock(true);
  failed = [];
  $('failed').hidden = true;
  const reasons = new Set();
  for (const [i, item] of items.entries()) {
    statusText(`${items.length}장 중 ${i+1}번째 사진을 저장하고 있습니다.`);
    try {
      if (!item.body.size || item.body.size > 20_000_000) throw new Error(errorMessage(413));
      await api('', item);
    } catch (error) {
      failed.push(item);
      reasons.add(error instanceof TypeError ? errorMessage() : error.message);
    }
  }
  statusText('');
  try { await refresh(); } catch (error) { report(error); }
  $('failed').hidden = !failed.length;
  $('reason').textContent = `${items.length}장 중 ${failed.length}장 실패 · ${Array.from(reasons).join(' ')}`;
  if (failed.length) $('failed').scrollIntoView({ block: 'nearest' });
  lock(false);
}

async function change(photo, kind) {
  if (busy) return;
  lock(true);
  try {
    await api('/' + photo.id + '/' + kind, { body: '' });
    if (viewer.open) viewer.close();
    await refresh();
    statusText('');
  } catch (error) { report(error); }
  finally { lock(false); }
}

function openPhoto(i) {
  position = (i + photos.length) % photos.length;
  preview?.abort();
  preview = new AbortController();
  release($('large'));
  $('counter').textContent = `${position+1} / ${photos.length}`;
  $('prev').hidden = $('next').hidden = photos.length === 1;
  if (!viewer.open) viewer.showModal();
  image($('large'), photos[position], 'view', preview.signal).catch(report);
}
$('exit').onclick = () => viewer.close();
viewer.onclose = () => { preview.abort(); release($('large')); };
$('prev').onclick = () => openPhoto(position-1);
$('next').onclick = () => openPhoto(position+1);
viewer.onkeydown = e => {
  if (e.key === 'ArrowRight') openPhoto(position+1);
  if (e.key === 'ArrowLeft') openPhoto(position-1);
};
$('trash').onclick = () => change(photos[position], 'trash');
$('download').onclick = async () => {
  const photo = photos[position];
  try {
    const blob = await (await api('/' + photo.id + '/original')).blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'photo-' + photo.id + '.' + photo.format;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) { report(error); }
};
$('toggle').onclick = async () => {
  lock(true);
  try {
    const data = await (await api()).json();
    trash = !trash;
    render(data);
    $('failed').hidden = trash || !failed.length;
    statusText('');
  } catch (error) { report(error); }
  finally { lock(false); }
};
const select = files => add(Array.from(files, body => ({ body, key: crypto.randomUUID() })));
$('add').onclick = $('choose').onclick = () => $('pick').click();
$('pick').onchange = e => { select(e.target.files); e.target.value = ''; };
$('retry').onclick = () => add(failed);
document.ondragover = e => {
  e.preventDefault();
  if (!trash && !busy && !viewer.open) $('drop').classList.add('drag');
};
document.ondragleave = e => { if (!e.relatedTarget) $('drop').classList.remove('drag'); };
document.ondrop = e => {
  e.preventDefault();
  $('drop').classList.remove('drag');
  if (!viewer.open && !$('album').hidden) select(e.dataTransfer.files);
};
if (token) refresh().then(() => statusText('')).catch(report);
else statusText(errorMessage(401));
