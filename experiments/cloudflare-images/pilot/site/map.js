import { loadScript, pinOf, picture, mount, release, btn, esc, titleOf, dateOf } from './common.js';

function tiles(L, el, center, zoom) {
  const map=L.map(el,{zoomControl:true, attributionControl:true, maxZoom:19, minZoom:2,worldCopyJump:true}).setView(center,zoom);
  map.attributionControl.setPrefix(false);
  const layer=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
    attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    maxZoom:19, referrerPolicy:'strict-origin-when-cross-origin',
  }).addTo(map);
  const warning=el.parentElement.querySelector('.tile-warning');
  layer.on('tileerror',()=>{ if(warning) warning.hidden=false; });
  return map;
}
export function mapFrame(id) {
  return `<div class="map-frame"><div id="${id}" class="map"></div>
    <small class="tile-warning" hidden>배경 지도를 불러오지 못했습니다. 위치 목록은 그대로 이용할 수 있습니다.</small>
    <small>배경 지도는 OpenStreetMap에서 불러옵니다. 지도 영역과 IP가 전달될 수 있습니다.</small></div>`;
}

export async function mapView(el, panel, points, covers, open) {
  const L=await loadScript('/vendor/leaflet.js','L');
  if (!el.isConnected) return;
  const map=tiles(L,el,[36.3,127.9],6);
  const bounds=L.latLngBounds(points.map(pinOf));
  if (bounds.isValid()) map.fitBounds(bounds,{padding:[44,44],maxZoom:15});
  const layer=L.layerGroup().addTo(map);
  function list(rows,focused=false) {
    mount(panel,`<div class="line"><strong>${focused?'선택한 위치':'위치가 있는 사진'} · ${rows.length}장</strong>
      ${focused?'<button class="plain" id="reset-pins">전체 보기</button>':''}</div>
      ${rows.map((p,i)=>`<button class="place" data-index="${i}">${picture(p)}
        <span>${esc(p.place||p.caption||'이름 없는 위치')}<small>${titleOf(dateOf(p))}</small></span></button>`).join('')}
      ${!rows.length?'<p>사진의 정보 편집에서 지도에 핀을 찍거나, 위치가 기록된 사진을 추가하세요.</p>':''}`);
    panel.scrollTop=0;
    panel.onclick=e=>{
      const row=e.target.closest('[data-index]');
      if (row) open(rows,+row.dataset.index);
      if (e.target.id==='reset-pins') { list(points); map.fitBounds(bounds,{padding:[44,44],maxZoom:15}); }
    };
  }
  list(points);
  function draw() {
    layer.eachLayer(m=>{ if (m.getElement()) release(m.getElement()); });
    layer.clearLayers();
    const groups=[];
    for (const p of points) {
      const point=map.latLngToLayerPoint(pinOf(p));
      const group=groups.find(g=>g.center.distanceTo(point)<58);
      if (group) group.rows.push(p);
      else groups.push({center:point,rows:[p]});
    }
    for (const {rows} of groups) {
      const p=rows.find(r=>covers.has(r.id))||rows[0];
      const marker=L.marker(pinOf(p),{
        title:(p.place||'사진')+' · '+rows.length+'장',
        icon:L.divIcon({className:'pin',iconSize:[50,50],iconAnchor:[25,52]}),
      }).addTo(layer);
      mount(marker.getElement(),picture(p)+(rows.length>1?'<'+'b>'+rows.length+'</b>':''));
      marker.on('click',()=>{
        if (rows.length===1) return open(rows,0);
        const b=L.latLngBounds(rows.map(pinOf));
        if (map.getZoom()<17 && map.getBoundsZoom(b)>map.getZoom()+1 && !b.getNorthEast().equals(b.getSouthWest())) {
          map.fitBounds(b,{padding:[48,48],maxZoom:18});
        } else {
          list(rows,true);
          panel.scrollIntoView({block:'nearest'});
        }
      });
    }
  }
  map.on('zoomend',draw);draw();
  return ()=>{ panel.onclick=null;map.remove(); };
}

export async function pinEditor(el, pin, change) {
  const L=await loadScript('/vendor/leaflet.js','L');
  if (!el.isConnected) return;
  const map=tiles(L,el,pin||[36.3,127.9],pin?14:6);
  let marker;
  const set = pt=>{
    marker?.remove();
    if (!pt) return;
    marker=L.marker(pt,{draggable:true,icon:L.divIcon({className:'pick-pin',iconSize:[24,24]})}).addTo(map);
    marker.on('dragend',()=>place(marker.getLatLng()));
  };
  function place(point) {
    const pt=[+point.lat.toFixed(6),+point.wrap().lng.toFixed(6)];
    change(pt);set(pt);
  }
  set(pin);
  map.on('click',e=>place(e.latlng));
  return {set,close:()=>map.remove()};
}
