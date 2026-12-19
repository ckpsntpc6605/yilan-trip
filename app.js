// 宜蘭行程網站：資料在 data.json，編輯後經由 GitHub 網頁編輯器發布。
const REPO = Object.freeze({ owner: 'ckpsntpc6605', name: 'yilan-trip', branch: 'main' });
const DRAFT_KEY = `trip-draft:${REPO.owner}/${REPO.name}`;

const TYPES = Object.freeze({
  sight: '景點', food: '吃', shop: '採買', stay: '住宿', move: '交通',
});

const EMPTY_STOP = Object.freeze({
  time: '', title: '新的行程', type: 'sight', query: '', lat: null, lng: null, notes: '', optional: false,
});

/* ---------- 純函式 ---------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const hashText = (s) => [...s].reduce((h, c) => ((h * 31) + c.charCodeAt(0)) | 0, 7).toString(36);

const hasCoords = ({ lat, lng }) => Number.isFinite(lat) && Number.isFinite(lng);

const placeOf = (stop) => (stop.query?.trim() || (hasCoords(stop) ? `${stop.lat},${stop.lng}` : stop.title));

const gmapsSearchUrl = (stop) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(placeOf(stop))}`;

// 連續重複的地點（例如 villa → villa）只留一個
const dedupePlaces = (places) => places.filter((p, i) => i === 0 || p !== places[i - 1]);

const routeStops = (stops) => stops.filter((s) => !s.optional);

const gmapsRouteUrl = (stops) => {
  const places = dedupePlaces(routeStops(stops).map(placeOf));
  if (places.length === 0) return 'https://www.google.com/maps';
  if (places.length === 1) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(places[0])}`;
  const [origin, ...rest] = places;
  const destination = rest[rest.length - 1];
  const waypoints = rest.slice(0, -1).slice(0, 9);
  const params = new URLSearchParams({
    api: '1', origin, destination, travelmode: 'driving',
    ...(waypoints.length ? { waypoints: waypoints.join('|') } : {}),
  });
  return `https://www.google.com/maps/dir/?${params}`;
};

// 支援「24.68, 121.80」、Google Maps 網址中的 @lat,lng 或 !3d..!4d..
const parseCoords = (text) => {
  const patterns = [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /@(-?\d+\.\d+),(-?\d+\.\d+)/, /(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/];
  const match = patterns.map((re) => String(text).match(re)).find(Boolean);
  return match ? { lat: Number(match[1]), lng: Number(match[2]) } : null;
};

const updateAt = (list, index, fn) => list.map((item, i) => (i === index ? fn(item) : item));
const removeAt = (list, index) => list.filter((_, i) => i !== index);
const insertAt = (list, index, item) => [...list.slice(0, index), item, ...list.slice(index)];
const move = (list, from, to) => (to < 0 || to >= list.length ? list : insertAt(removeAt(list, from), to, list[from]));

const updateDay = (data, dayIndex, fn) => ({ ...data, days: updateAt(data.days, dayIndex, fn) });
const updateStops = (data, dayIndex, fn) => updateDay(data, dayIndex, (day) => ({ ...day, stops: fn(day.stops) }));
const updateStop = (data, dayIndex, stopIndex, patch) =>
  updateStops(data, dayIndex, (stops) => updateAt(stops, stopIndex, (s) => ({ ...s, ...patch })));

const encodeDraft = (data) => {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
};
const decodeDraft = (text) => {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
};

const formatRoute = ({ distance, duration }) =>
  `開車約 ${(distance / 1000).toFixed(1)} 公里・${Math.round(duration / 60)} 分鐘（不含停留）`;

/* ---------- 狀態 ---------- */

let state = Object.freeze({
  data: null, published: null, dayIndex: 0, editing: false, openStop: null, picking: null, active: null,
});

const setState = (patch, { render = true } = {}) => {
  state = Object.freeze({ ...state, ...patch });
  if (state.editing && state.data !== state.published) saveDraft();
  if (render) renderAll();
};

const setData = (fn, opts) => setState({ data: fn(state.data) }, opts);

const currentDay = () => state.data.days[state.dayIndex];

/* ---------- 副作用：儲存 ---------- */

const saveDraft = () => localStorage.setItem(DRAFT_KEY, JSON.stringify({
  base: hashText(JSON.stringify(state.published)), data: state.data,
}));

const readDraft = (published) => {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    return draft && draft.base === hashText(JSON.stringify(published)) ? draft.data : null;
  } catch { return null; }
};

const showToast = (msg, ms = 3200) => {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => el.classList.remove('show'), ms);
};

/* ---------- 地圖 ---------- */

const map = L.map('map', { zoomControl: true }).setView([24.69, 121.78], 12);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19, attribution: '&copy; OpenStreetMap',
}).addTo(map);
const layer = L.layerGroup().addTo(map);
const routeCache = new Map();

const fetchRoute = async (points) => {
  const key = points.map(({ lat, lng }) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(';');
  if (!routeCache.has(key)) {
    routeCache.set(key, fetch(`https://router.project-osrm.org/route/v1/driving/${key}?overview=full&geometries=geojson`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((j) => j.routes?.[0] ?? Promise.reject('no route'))
      .catch(() => { routeCache.delete(key); return null; }));
  }
  return routeCache.get(key);
};

const pinIcon = (label, { optional, active }) => L.divIcon({
  className: '',
  html: `<div class="pin${optional ? ' alt' : ''}${active ? ' active' : ''}"><span>${esc(label)}</span></div>`,
  iconSize: [28, 28], iconAnchor: [14, 28], popupAnchor: [0, -26],
});

const mapRender = { token: 0 };

const renderMap = () => {
  layer.clearLayers();
  const token = ++mapRender.token;
  const { stops } = currentDay();
  const located = stops.map((s, i) => ({ ...s, i })).filter(hasCoords);

  located.forEach((s) => {
    L.marker([s.lat, s.lng], { icon: pinIcon(s.i + 1, { optional: s.optional, active: state.active === s.i }) })
      .bindPopup(`<b>${esc(s.time)} ${esc(s.title)}</b><br><a href="${gmapsSearchUrl(s)}" target="_blank" rel="noopener">Google Maps</a>`)
      .on('click', () => setState({ active: s.i }, { render: false }) || highlightStop(s.i))
      .addTo(layer);
  });

  map.invalidateSize();
  if (located.length) map.fitBounds(L.latLngBounds(located.map((s) => [s.lat, s.lng])), { padding: [40, 40], maxZoom: 15 });

  const points = routeStops(located).filter((p, i, arr) => i === 0 || p.lat !== arr[i - 1].lat || p.lng !== arr[i - 1].lng);
  const info = document.getElementById('routeInfo');
  info.textContent = points.length > 1 ? '路線計算中…' : '';
  if (points.length < 2) return;

  fetchRoute(points).then((route) => {
    if (token !== mapRender.token) return;
    const line = route
      ? route.geometry.coordinates.map(([lng, lat]) => [lat, lng])
      : points.map((p) => [p.lat, p.lng]);
    L.polyline(line, { color: '#2f6f5e', weight: 4, opacity: .8, dashArray: route ? null : '6 8' }).addTo(layer);
    info.textContent = route ? formatRoute(route) : '（無法取得道路路線，顯示直線）';
  });
};

const highlightStop = (index) => {
  document.querySelectorAll('.stop').forEach((el) => el.classList.toggle('active', Number(el.dataset.i) === index));
  document.querySelector(`.stop[data-i="${index}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

window.addEventListener('resize', () => map.invalidateSize());

map.on('click', ({ latlng }) => {
  if (state.picking === null) return;
  const lat = Number(latlng.lat.toFixed(5));
  const lng = Number(latlng.lng.toFixed(5));
  setData((d) => updateStop(d, state.dayIndex, state.picking, { lat, lng }));
  setState({ picking: null });
  showToast('座標已更新');
});

/* ---------- 畫面 ---------- */

const viewStop = (s, i, editing) => `
  <li class="stop${s.optional ? ' optional' : ''}${state.active === i ? ' active' : ''}" data-i="${i}">
    <div class="num">${i + 1}</div>
    <div>
      <div class="stop-head">
        <span class="time">${esc(s.time)}</span>
        <h3>${esc(s.title)}</h3>
        <span class="tag">${esc(TYPES[s.type] ?? s.type)}</span>
        ${s.optional ? '<span class="tag alt">備案／二選一</span>' : ''}
      </div>
      ${s.notes ? `<p class="notes">${esc(s.notes)}</p>` : ''}
      <div class="stop-links">
        <a class="btn btn-sm" href="${gmapsSearchUrl(s)}" target="_blank" rel="noopener">📍 Google Maps</a>
        ${editing ? `
          <button class="btn btn-sm" data-act="edit" data-i="${i}">編輯</button>
          <button class="btn btn-sm" data-act="up" data-i="${i}" aria-label="上移">↑</button>
          <button class="btn btn-sm" data-act="down" data-i="${i}" aria-label="下移">↓</button>
          <button class="btn btn-sm btn-danger" data-act="delete" data-i="${i}">刪除</button>` : ''}
      </div>
    </div>
  </li>`;

const typeOptions = (current) => Object.entries(TYPES)
  .map(([k, v]) => `<option value="${k}"${k === current ? ' selected' : ''}>${v}</option>`).join('');

const formStop = (s, i) => `
  <li class="stop editing active" data-i="${i}">
    <div class="num">${i + 1}</div>
    <div class="form">
      <label><span>時間</span><input data-field="time" value="${esc(s.time)}" placeholder="09:30"></label>
      <label><span>名稱</span><input data-field="title" value="${esc(s.title)}"></label>
      <label><span>類型</span><select data-field="type">${typeOptions(s.type)}</select></label>
      <label><span>地址／搜尋字</span><input data-field="query" value="${esc(s.query)}" placeholder="給 Google Maps 搜尋用，例如店名＋地址"></label>
      <label><span>座標</span>
        <span class="coord-row">
          <input data-field="coords" value="${hasCoords(s) ? `${s.lat}, ${s.lng}` : ''}" placeholder="24.68, 121.80 或貼上 Google Maps 網址">
          <button class="btn btn-sm" data-act="pick" data-i="${i}" type="button">在地圖上點</button>
        </span>
      </label>
      <label><span>備註</span><textarea data-field="notes">${esc(s.notes)}</textarea></label>
      <label><span>備案</span><span><input type="checkbox" data-field="optional"${s.optional ? ' checked' : ''} style="width:auto"> 這是備案／二選一（不算進路線）</span></label>
      <div class="full">
        <button class="btn btn-primary btn-sm" data-act="done" type="button">完成</button>
        <button class="btn btn-sm btn-danger" data-act="delete" data-i="${i}" type="button">刪除</button>
      </div>
    </div>
  </li>`;

const renderTabs = () => {
  const tabs = state.data.days.map((d, i) => `
    <button class="tab" role="tab" data-day="${i}" aria-selected="${i === state.dayIndex}">
      ${esc(d.label)}${d.date ? ` <small>${esc(d.date)}</small>` : ''}
    </button>`).join('');
  const add = state.editing ? '<button class="tab" data-act="add-day">＋ 新增一天</button>' : '';
  document.getElementById('dayTabs').innerHTML = tabs + add;
};

const renderDayHeader = () => {
  const day = currentDay();
  document.getElementById('dayHeader').innerHTML = state.editing
    ? `<div class="form">
        <label><span>標題</span><input data-day-field="label" value="${esc(day.label)}"></label>
        <label><span>日期</span><input data-day-field="date" value="${esc(day.date)}" placeholder="例如 12/27（六）"></label>
        <label><span>主題</span><input data-day-field="theme" value="${esc(day.theme)}"></label>
        ${state.data.days.length > 1 ? '<div class="full"><button class="btn btn-sm btn-danger" data-act="delete-day">刪除這一天</button></div>' : ''}
      </div>`
    : `<h2>${esc(day.label)}${day.date ? `・${esc(day.date)}` : ''}</h2><p>${esc(day.theme)}</p>`;
};

const renderStops = () => {
  const { stops } = currentDay();
  document.getElementById('stops').innerHTML = stops
    .map((s, i) => (state.editing && state.openStop === i ? formStop(s, i) : viewStop(s, i, state.editing)))
    .join('');
  document.getElementById('addStopWrap').hidden = !state.editing;
};

const renderTips = () => {
  const { tips = [] } = state.data;
  document.getElementById('tips').innerHTML = state.editing
    ? `<li style="list-style:none;margin-left:-1.2em"><textarea id="tipsInput" style="width:100%;min-height:120px;font:inherit;font-size:.9rem;padding:8px;border-radius:8px;border:1px solid var(--line)">${esc(tips.join('\n'))}</textarea><small>一行一則</small></li>`
    : tips.map((t) => `<li>${esc(t)}</li>`).join('');
};

const renderChrome = () => {
  const { title, subtitle } = state.data;
  document.getElementById('title').textContent = title;
  document.getElementById('subtitle').textContent = subtitle ?? '';
  document.title = title;
  document.getElementById('editBar').hidden = !state.editing;
  document.getElementById('editToggle').textContent = state.editing ? '👀 預覽' : '✏️ 編輯行程';
  document.getElementById('gmapsRoute').href = gmapsRouteUrl(currentDay().stops);
  document.getElementById('repoLink').href = `https://github.com/${REPO.owner}/${REPO.name}`;
  document.getElementById('pickHint').hidden = state.picking === null;
  document.getElementById('pickName').textContent = state.picking === null ? '' : currentDay().stops[state.picking]?.title ?? '';
  document.getElementById('map').classList.toggle('picking', state.picking !== null);
};

const renderAll = () => {
  renderChrome();
  renderTabs();
  renderDayHeader();
  renderStops();
  renderTips();
  renderMap();
};

/* ---------- 事件 ---------- */

const stopActions = {
  edit: (i) => setState({ openStop: i, active: i }),
  done: () => setState({ openStop: null, picking: null }),
  up: (i) => setState({ data: updateStops(state.data, state.dayIndex, (s) => move(s, i, i - 1)), openStop: null }),
  down: (i) => setState({ data: updateStops(state.data, state.dayIndex, (s) => move(s, i, i + 1)), openStop: null }),
  delete: (i) => confirm(`刪除「${currentDay().stops[i].title}」？`)
    && setState({ data: updateStops(state.data, state.dayIndex, (s) => removeAt(s, i)), openStop: null, picking: null }),
  pick: (i) => { setState({ picking: i }); showToast('請點地圖上的位置'); },
  'add-day': () => setState({
    data: { ...state.data, days: [...state.data.days, { label: `Day ${state.data.days.length + 1}`, date: '', theme: '', stops: [] }] },
    dayIndex: state.data.days.length, openStop: null,
  }),
  'delete-day': () => confirm(`刪除「${currentDay().label}」整天的行程？`) && setState({
    data: { ...state.data, days: removeAt(state.data.days, state.dayIndex) }, dayIndex: 0, openStop: null,
  }),
};

document.body.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-day]');
  if (tab) { setState({ dayIndex: Number(tab.dataset.day), openStop: null, picking: null, active: null }); return; }

  const actEl = e.target.closest('[data-act]');
  if (actEl) { e.preventDefault(); stopActions[actEl.dataset.act]?.(Number(actEl.dataset.i)); return; }

  const card = e.target.closest('.stop:not(.editing)');
  if (card && !e.target.closest('a, button')) {
    const i = Number(card.dataset.i);
    const s = currentDay().stops[i];
    setState({ active: i }, { render: false });
    highlightStop(i);
    if (hasCoords(s)) map.flyTo([s.lat, s.lng], 15, { duration: .6 });
  }
});

document.body.addEventListener('input', (e) => {
  const { field, dayField } = e.target.dataset;
  if (dayField) { setData((d) => updateDay(d, state.dayIndex, (day) => ({ ...day, [dayField]: e.target.value })), { render: false }); return; }
  if (e.target.id === 'tipsInput') {
    setData((d) => ({ ...d, tips: e.target.value.split('\n').map((t) => t.trim()).filter(Boolean) }), { render: false });
    return;
  }
  if (!field || state.openStop === null) return;
  const patch = field === 'coords'
    ? (parseCoords(e.target.value) ?? {})
    : { [field]: e.target.type === 'checkbox' ? e.target.checked : e.target.value };
  setData((d) => updateStop(d, state.dayIndex, state.openStop, patch), { render: false });
  if (field === 'coords' || field === 'optional') renderMap();
});

document.getElementById('addStop').addEventListener('click', () => {
  const index = currentDay().stops.length;
  setState({ data: updateStops(state.data, state.dayIndex, (s) => [...s, { ...EMPTY_STOP }]), openStop: index });
});

document.getElementById('editToggle').addEventListener('click', () =>
  setState({ editing: !state.editing, openStop: null, picking: null }));

document.getElementById('publishBtn').addEventListener('click', async () => {
  const json = `${JSON.stringify(state.data, null, 2)}\n`;
  const editUrl = `https://github.com/${REPO.owner}/${REPO.name}/edit/${REPO.branch}/data.json`;
  const copied = await navigator.clipboard.writeText(json).then(() => true, () => false);
  if (!copied) {
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: 'data.json',
    });
    a.click();
  }
  window.open(editUrl, '_blank', 'noopener');
  showToast(copied
    ? '已複製新的行程資料！在 GitHub 頁面把內容全選、貼上，再按「Commit changes」。約 1 分鐘後網站就會更新。'
    : '已下載 data.json，請在 GitHub 頁面用它的內容取代原本的內容，再按「Commit changes」。', 9000);
});

document.getElementById('shareBtn').addEventListener('click', async () => {
  const url = `${location.origin}${location.pathname}#draft=${encodeDraft(state.data)}`;
  const ok = await navigator.clipboard.writeText(url).then(() => true, () => false);
  showToast(ok ? '草稿連結已複製，傳給別人就能看到你改的版本' : '無法複製，請改用「發布到 GitHub」');
});

document.getElementById('resetBtn').addEventListener('click', () => {
  if (!confirm('放棄所有還沒發布的修改？')) return;
  localStorage.removeItem(DRAFT_KEY);
  history.replaceState(null, '', location.pathname);
  setState({ data: state.published, openStop: null, picking: null });
  showToast('已還原成目前發布的版本');
});

/* ---------- 啟動 ---------- */

const loadPublished = () => fetch(`data.json?t=${Date.now()}`).then((r) => r.json());

const readHashDraft = () => {
  const m = location.hash.match(/^#draft=(.+)$/);
  try { return m ? decodeDraft(m[1]) : null; } catch { return null; }
};

loadPublished()
  .then((published) => {
    const fromLink = readHashDraft();
    const local = readDraft(published);
    const data = fromLink ?? local ?? published;
    setState({ published, data, editing: Boolean(fromLink || local) });
    if (fromLink) showToast('你正在看別人分享的草稿，可以繼續修改後發布');
    else if (local) showToast('已載入你上次還沒發布的修改');
  })
  .catch(() => {
    document.getElementById('stops').innerHTML = '<li>讀不到 data.json，請用網址開啟（GitHub Pages 或本機伺服器）。</li>';
  });
