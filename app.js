// 宜蘭行程網站：資料存在 Supabase，data.json 是初始資料與備份。
const REPO = Object.freeze({ owner: 'ckpsntpc6605', name: 'yilan-trip', branch: 'main' });
const DRAFT_KEY = `trip-draft:${REPO.owner}/${REPO.name}`;
const SUPABASE = Object.freeze({
  url: (window.TRIP_CONFIG?.supabaseUrl ?? '').trim().replace(/\/$/, ''),
  key: (window.TRIP_CONFIG?.supabaseKey ?? '').trim(),
});
const BACKEND = Boolean(SUPABASE.url && SUPABASE.key);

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

// 把某天的第 index 個行程搬到另一天的最後面
const moveToDay = (data, fromDay, index, toDay) => {
  const stop = data.days[fromDay].stops[index];
  return {
    ...data,
    days: data.days.map((day, d) => {
      if (d === fromDay) return { ...day, stops: removeAt(day.stops, index) };
      if (d === toDay) return { ...day, stops: [...day.stops, stop] };
      return day;
    }),
  };
};

const formatRoute = ({ distance, duration }) =>
  `開車約 ${(distance / 1000).toFixed(1)} 公里・${Math.round(duration / 60)} 分鐘（不含停留）`;

/* ---------- 狀態 ---------- */

let state = Object.freeze({
  data: null, published: null, dayIndex: 0, editing: false, openStop: null, picking: null, active: null,
  rev: 0, savedBy: '', savedAt: '', saving: false, online: false,
});

const setState = (patch, { render = true } = {}) => {
  state = Object.freeze({ ...state, ...patch });
  if (state.editing && state.data !== state.published) saveDraft();
  if (render) renderAll();
};

const setData = (fn, opts) => setState({ data: fn(state.data) }, opts);

const currentDay = () => state.data.days[state.dayIndex];

/* ---------- 副作用：儲存 ---------- */

// 草稿只在「還是同一個版本」時才有效，避免蓋掉別人後來的修改
const draftBase = () => `${state.rev}:${hashText(JSON.stringify(state.published))}`;

const saveDraft = () => localStorage.setItem(DRAFT_KEY, JSON.stringify({ base: draftBase(), data: state.data }));

const readDraft = () => {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    return draft && draft.base === draftBase() ? draft.data : null;
  } catch { return null; }
};

// 中文／日文輸入法選字時按的 Enter 不算送出。
// Safari 在 compositionend 之後還會送一次 Enter，所以結束後延遲一下才解除。
const ime = { composing: false };
document.addEventListener('compositionstart', () => { ime.composing = true; });
document.addEventListener('compositionend', () => setTimeout(() => { ime.composing = false; }, 30));
const isComposing = (e) => e.isComposing || e.keyCode === 229 || ime.composing;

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

// 頂部（含編輯列）固定在畫面上方；記錄它的高度，讓地圖的黏貼位置跟著調整
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty('--header-h', `${Math.ceil(entry.target.getBoundingClientRect().height)}px`);
  map.invalidateSize();
}).observe(document.querySelector('.top'));

map.on('click', ({ latlng }) => {
  if (state.picking === null) return;
  const lat = Number(latlng.lat.toFixed(5));
  const lng = Number(latlng.lng.toFixed(5));
  setData((d) => updateStop(d, state.dayIndex, state.picking, { lat, lng }));
  formSession.coordsSet = true;
  setState({ picking: null });
  showToast('座標已更新');
});

/* ---------- 畫面 ---------- */

const viewStop = (s, i, editing) => `
  <li class="stop${s.optional ? ' optional' : ''}${state.active === i ? ' active' : ''}${editing ? ' draggable' : ''}" data-i="${i}">
    <div class="num-col">
      ${editing ? '<span class="handle" title="按住拖曳排序" aria-label="拖曳排序">⠿</span>' : ''}
      <div class="num">${i + 1}</div>
    </div>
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
          ${state.data.days.length > 1 ? `<select class="btn btn-sm move-select" data-move="${i}" aria-label="移到另一天">
            <option value="">移到…</option>
            ${state.data.days.map((d, di) => (di === state.dayIndex ? '' : `<option value="${di}">${esc(d.label)}</option>`)).join('')}
          </select>` : ''}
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
      <label><span>地址／搜尋字</span>
        <span class="ac-wrap">
          <input data-field="query" value="${esc(s.query)}" autocomplete="off"
            placeholder="${Places.enabled ? '輸入地址或店名，從下拉選單選' : '給 Google Maps 搜尋用，例如店名＋地址'}">
          <ul id="acList" class="ac-list" role="listbox" hidden></ul>
        </span>
      </label>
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
  sortable?.option('disabled', !state.editing || state.openStop !== null);
};

// 拖曳排序（SortableJS，支援滑鼠和手機觸控）。放開後依新順序重畫列表與地圖路線。
// 拖曳中記住手指／滑鼠位置，放開時如果停在上方的天數分頁上，就把行程搬到那一天
const drag = { active: false, x: 0, y: 0 };

const tabAt = (x, y) => document.elementFromPoint(x, y)?.closest('[data-day]') ?? null;

const markDropTarget = () => {
  const over = drag.active ? tabAt(drag.x, drag.y) : null;
  document.querySelectorAll('[data-day]').forEach((t) =>
    t.classList.toggle('drop-target', t === over && Number(t.dataset.day) !== state.dayIndex));
};

const trackPointer = (e) => {
  if (!drag.active) return;
  const p = e.touches?.[0] ?? e;
  drag.x = p.clientX;
  drag.y = p.clientY;
  markDropTarget();
};
document.addEventListener('pointermove', trackPointer, { passive: true });
document.addEventListener('touchmove', trackPointer, { passive: true });

const sendToDay = (index, toDay) => {
  const { title } = currentDay().stops[index];
  setState({ data: moveToDay(state.data, state.dayIndex, index, toDay), openStop: null, active: null, picking: null });
  showToast(`「${title}」已移到 ${state.data.days[toDay].label} 的最後面，記得按「儲存」`, 4500);
};

// 拖曳排序（SortableJS，支援滑鼠和手機觸控）。放開後依新順序重畫列表與地圖路線。
const sortable = window.Sortable?.create(document.getElementById('stops'), {
  handle: '.handle',
  animation: 150,
  forceFallback: true, // 桌機手機都用同一套拖曳方式，行為一致
  ghostClass: 'drag-ghost',
  chosenClass: 'drag-chosen',
  disabled: true,
  onStart: () => { drag.active = true; document.body.classList.add('dragging-stop'); },
  onEnd: ({ oldIndex, newIndex }) => {
    const tab = tabAt(drag.x, drag.y);
    drag.active = false;
    document.body.classList.remove('dragging-stop');
    markDropTarget();
    const toDay = tab ? Number(tab.dataset.day) : state.dayIndex;
    if (toDay !== state.dayIndex) { sendToDay(oldIndex, toDay); return; }
    if (oldIndex === newIndex) return;
    setState({ data: updateStops(state.data, state.dayIndex, (list) => move(list, oldIndex, newIndex)), active: newIndex });
    showToast(`已移到第 ${newIndex + 1} 個，記得按「儲存」`);
  },
});

document.body.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-move]');
  if (sel && sel.value !== '') sendToDay(Number(sel.dataset.move), Number(sel.value));
});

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
  document.getElementById('lastSaved').textContent = state.savedBy
    ? `最後更新：${state.savedBy}・${formatTime(state.savedAt)}` : '';
  document.getElementById('historyBtn').hidden = !state.online;
  document.getElementById('saveBtn').textContent = BACKEND ? '💾 儲存' : '發布到 GitHub';
  document.getElementById('editHint').textContent = BACKEND
    ? '編輯模式：改完按「儲存」，所有人重新整理就會看到。'
    : '編輯模式：改完按「發布到 GitHub」。';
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

/* ---------- 地址搜尋（Google Places） ---------- */

const Places = window.TripPlaces ?? { enabled: false };

// 目前打開的表單：開啟時的地址、座標是否已手動或從下拉選單設定過
const formSession = { query: '', coordsSet: false, items: [], highlight: -1, timer: 0, seq: 0 };

const startFormSession = (i) => {
  formSession.query = currentDay().stops[i]?.query ?? '';
  formSession.coordsSet = false;
  formSession.items = [];
  formSession.highlight = -1;
};

const acList = () => document.getElementById('acList');

const renderSuggestions = () => {
  const list = acList();
  if (!list) return;
  list.hidden = formSession.items.length === 0;
  list.innerHTML = formSession.items.map(({ main, secondary }, i) => `
    <li role="option" data-ac="${i}" class="${i === formSession.highlight ? 'hl' : ''}">
      <b>${esc(main)}</b><small>${esc(secondary)}</small>
    </li>`).join('') + (formSession.items.length ? '<li class="ac-credit">Powered by Google</li>' : '');
};

const closeSuggestions = () => { formSession.items = []; formSession.highlight = -1; renderSuggestions(); };

const requestSuggestions = (text) => {
  clearTimeout(formSession.timer);
  if (!Places.enabled || text.trim().length < 2) { closeSuggestions(); return; }
  formSession.timer = setTimeout(async () => {
    const seq = ++formSession.seq;
    const items = await Places.suggest(text.trim()).catch(() => []);
    if (seq !== formSession.seq) return; // 只採用最後一次輸入的結果
    formSession.items = items.slice(0, 6);
    formSession.highlight = -1;
    renderSuggestions();
  }, 250);
};

const setFormValue = (field, value) => {
  const input = document.querySelector(`.stop.editing [data-field="${field}"]`);
  if (input) input.value = value;
};

const applyPlace = ({ query, name, lat, lng }) => {
  const stop = currentDay().stops[state.openStop];
  const useName = name && (!stop.title.trim() || stop.title === EMPTY_STOP.title);
  const patch = { lat, lng, ...(query ? { query } : {}), ...(useName ? { title: name } : {}) };
  setData((d) => updateStop(d, state.dayIndex, state.openStop, patch), { render: false });
  formSession.coordsSet = true;
  formSession.query = query ?? stop.query;
  setFormValue('coords', `${lat}, ${lng}`);
  if (query) setFormValue('query', query);
  if (useName) setFormValue('title', name);
  renderMap();
};

const chooseSuggestion = async (index) => {
  const item = formSession.items[index];
  if (!item) return;
  closeSuggestions();
  const query = `${item.main} ${item.secondary}`.trim(); // 店名在前、地址在後，比較好讀
  setFormValue('query', query);
  const place = await Places.resolve(item).catch(() => null);
  if (!place) { showToast('取得位置失敗，請再選一次'); return; }
  applyPlace({ ...place, query });
  showToast(`已定位：${place.name || item.main}`);
};

// 按「完成」時：地址改過、但座標沒更新 → 自動用地址找一次座標
const finishEditing = async () => {
  const stop = currentDay().stops[state.openStop];
  const changed = stop && stop.query.trim() && stop.query !== formSession.query && !formSession.coordsSet;
  if (changed && Places.enabled) {
    showToast('正在用地址找位置…');
    const place = await Places.searchText(stop.query.trim()).catch(() => null);
    if (place) {
      applyPlace({ ...place, query: null });
      showToast(`已依地址定位：${place.name || place.address}`);
    } else {
      showToast('找不到這個地址，座標沒有更新。可以按「在地圖上點」手動設定。', 5000);
    }
  }
  closeSuggestions();
  setState({ openStop: null, picking: null });
};

document.body.addEventListener('mousedown', (e) => {
  const li = e.target.closest('[data-ac]');
  if (!li) return;
  e.preventDefault(); // 避免輸入框先失焦把選單關掉
  chooseSuggestion(Number(li.dataset.ac));
});

document.body.addEventListener('keydown', (e) => {
  if (e.target.dataset?.field !== 'query' || formSession.items.length === 0 || isComposing(e)) return;
  const n = formSession.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    formSession.highlight = (formSession.highlight + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    renderSuggestions();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    chooseSuggestion(Math.max(formSession.highlight, 0));
  } else if (e.key === 'Escape') {
    closeSuggestions();
  }
});

document.body.addEventListener('focusout', (e) => {
  if (e.target.dataset?.field === 'query') setTimeout(closeSuggestions, 150);
});

/* ---------- 事件 ---------- */

const stopActions = {
  edit: (i) => { startFormSession(i); setState({ openStop: i, active: i }); },
  done: () => finishEditing(),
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
  if (card && !e.target.closest('a, button, select')) {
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
  if (field === 'coords') formSession.coordsSet = true;
  if (field === 'query') requestSuggestions(e.target.value);
  if (field === 'coords' || field === 'optional') renderMap();
});

document.getElementById('addStop').addEventListener('click', () => {
  const index = currentDay().stops.length;
  setState({ data: updateStops(state.data, state.dayIndex, (s) => [...s, { ...EMPTY_STOP }]), openStop: index });
  startFormSession(index);
});

document.getElementById('editToggle').addEventListener('click', () =>
  setState({ editing: !state.editing, openStop: null, picking: null }));

/* ---------- 後端（Supabase） ---------- */

const NAME_KEY = 'trip-editor-name';
const TRIP_ID = 'yilan';
const TABLE = `${SUPABASE.url}/rest/v1/trip_versions`;
// 舊版 anon key 是 JWT（eyJ 開頭），要同時放在 Authorization；新版 sb_publishable_ 只放 apikey
const HEADERS = Object.freeze({
  apikey: SUPABASE.key,
  'Content-Type': 'application/json',
  ...(SUPABASE.key.startsWith('eyJ') ? { Authorization: `Bearer ${SUPABASE.key}` } : {}),
});

const sbSelect = (query) => fetch(`${TABLE}?trip=eq.${TRIP_ID}&${query}`, { headers: HEADERS, cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)));

const toRemote = (row) => (row
  ? { ok: true, rev: row.rev, name: row.name, time: row.created_at, data: row.data }
  : { ok: true, rev: 0, name: '', time: '', data: null });

const fetchLatest = () => sbSelect('select=rev,name,created_at,data&order=rev.desc&limit=1')
  .then(([row]) => toRemote(row))
  .catch(() => ({ ok: false }));

const fetchHistory = () => sbSelect('select=rev,name,created_at&order=rev.desc&limit=30')
  .then((rows) => ({ ok: true, versions: rows.map(({ rev, name, created_at: time }) => ({ rev, name, time })) }))
  .catch(() => ({ ok: false }));

const fetchVersion = (rev) => sbSelect(`select=data&rev=eq.${Number(rev)}`)
  .then(([row]) => (row ? { ok: true, data: row.data } : { ok: false }))
  .catch(() => ({ ok: false }));

// (trip, rev) 是唯一鍵：別人先存了同一個版本號，這裡就會收到 409 → 衝突
const insertVersion = ({ rev, name, data }) => fetch(`${TABLE}?select=rev,name,created_at,data`, {
  method: 'POST',
  headers: { ...HEADERS, Prefer: 'return=representation' },
  body: JSON.stringify({ trip: TRIP_ID, rev, name, data }),
})
  .then(async (r) => (r.ok
    ? { ok: true, ...toRemote((await r.json())[0]) }
    : { ok: false, conflict: r.status === 409, error: `HTTP ${r.status}` }))
  .catch(() => ({ ok: false, error: 'network' }));

const formatTime = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
}) : '');

// 用網站自己的對話框問名字（瀏覽器內建的 prompt 在中文選字按 Enter 時會直接送出）
const askName = () => {
  const saved = localStorage.getItem(NAME_KEY);
  if (saved) return Promise.resolve(saved);
  const dialog = document.getElementById('nameDialog');
  const input = document.getElementById('nameInput');
  input.value = '';
  dialog.showModal();
  input.focus();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      const name = dialog.returnValue === 'ok' ? input.value.trim() : '';
      if (name) localStorage.setItem(NAME_KEY, name);
      resolve(name || null);
    }, { once: true });
  });
};

document.getElementById('nameInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault(); // 一律攔下，選字中的 Enter 只用來確認文字
  if (!isComposing(e) && e.target.value.trim()) document.getElementById('nameDialog').close('ok');
});

document.getElementById('nameOk').addEventListener('click', () => {
  if (document.getElementById('nameInput').value.trim()) document.getElementById('nameDialog').close('ok');
  else document.getElementById('nameInput').focus();
});
document.getElementById('nameCancel').addEventListener('click', () => document.getElementById('nameDialog').close('cancel'));

const applyRemote = ({ rev, name, time, data }) => setState({
  rev, savedBy: name ?? '', savedAt: time ?? '', published: data, data,
});

const sendSave = async ({ force = false } = {}) => {
  const name = await askName();
  if (!name) return;
  setState({ saving: true }, { render: false });
  renderSaveButton();
  const latest = force ? await fetchLatest() : null;
  const rev = (force ? (latest?.rev ?? state.rev) : state.rev) + 1;
  const res = await insertVersion({ rev, name, data: state.data });
  setState({ saving: false }, { render: false });
  renderSaveButton();

  if (res.ok) {
    localStorage.removeItem(DRAFT_KEY);
    setState({ rev: res.rev, savedBy: res.name, savedAt: res.time, published: state.data, editing: false, openStop: null, picking: null });
    showToast('已儲存！大家重新整理就會看到新的行程');
    return;
  }
  if (res.conflict) {
    const newest = await fetchLatest();
    const overwrite = confirm(`${newest.name || '有人'} 在 ${formatTime(newest.time)} 也改了行程。\n\n確定：用你的版本覆蓋（他的版本仍留在修改紀錄裡）\n取消：放棄你的修改，載入最新版本`);
    if (overwrite) { sendSave({ force: true }); return; }
    localStorage.removeItem(DRAFT_KEY);
    if (newest.ok) applyRemote(newest);
    setState({ editing: false, openStop: null, picking: null });
    showToast('已載入最新版本');
    return;
  }
  showToast(res.error === 'network' ? '連不到伺服器，請檢查網路後再試一次（修改已暫存在這台裝置）' : `儲存失敗（${res.error}）`, 6000);
};

const renderSaveButton = () => {
  const btn = document.getElementById('saveBtn');
  btn.disabled = state.saving;
  btn.textContent = state.saving ? '儲存中…' : '💾 儲存';
};

const openHistory = async () => {
  const dialog = document.getElementById('historyDialog');
  const list = document.getElementById('historyList');
  list.innerHTML = '<li>讀取中…</li>';
  dialog.showModal();
  const res = await fetchHistory();
  list.innerHTML = res.ok && res.versions.length
    ? res.versions.map(({ rev, name, time }) => `
        <li>
          <span><b>${esc(name)}</b>　${esc(formatTime(time))}　<small>#${rev}</small></span>
          ${rev === state.rev ? '<span class="tag">目前版本</span>' : `<button class="btn btn-sm" data-restore="${rev}">還原成這版</button>`}
        </li>`).join('')
    : `<li>${res.ok ? '還沒有任何修改紀錄' : '讀取失敗'}</li>`;
};

const restoreVersion = async (rev) => {
  if (!confirm(`把行程還原成第 #${rev} 版？（目前的版本仍會留在紀錄裡）`)) return;
  const res = await fetchVersion(rev);
  if (!res.ok) { showToast('找不到這個版本'); return; }
  setState({ data: res.data, editing: true });
  document.getElementById('historyDialog').close();
  sendSave({ force: true });
};

// 沒在編輯時，每 30 秒檢查一次有沒有人更新
const startPolling = () => setInterval(async () => {
  if (state.editing || document.hidden) return;
  const latest = await fetchLatest();
  if (latest?.ok && latest.rev > state.rev) {
    applyRemote(latest);
    showToast(`${latest.name} 剛剛更新了行程`);
  }
}, 30000);

/* ---------- GitHub 模式（沒有設定後端時） ---------- */

const publishToGitHub = async () => {
  const json = `${JSON.stringify(state.data, null, 2)}\n`;
  const editUrl = `https://github.com/${REPO.owner}/${REPO.name}/edit/${REPO.branch}/data.json`;
  const copied = await navigator.clipboard.writeText(json).then(() => true, () => false);
  window.open(editUrl, '_blank', 'noopener');
  showToast(copied
    ? '已複製新的行程資料！在 GitHub 頁面把內容全選、貼上，再按「Commit changes」。'
    : '無法複製，請改用其他瀏覽器再試一次。', 9000);
};

/* ---------- 按鈕 ---------- */

document.getElementById('saveBtn').addEventListener('click', () => (BACKEND ? sendSave() : publishToGitHub()));
document.getElementById('historyBtn').addEventListener('click', openHistory);
document.getElementById('historyList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-restore]');
  if (btn) restoreVersion(Number(btn.dataset.restore));
});
document.getElementById('historyClose').addEventListener('click', () => document.getElementById('historyDialog').close());

document.getElementById('resetBtn').addEventListener('click', () => {
  if (!confirm('放棄所有還沒儲存的修改？')) return;
  localStorage.removeItem(DRAFT_KEY);
  setState({ data: state.published, editing: false, openStop: null, picking: null });
  showToast('已還原成目前的版本');
});

/* ---------- 啟動 ---------- */

const loadSeed = () => fetch(`data.json?t=${Date.now()}`).then((r) => r.json());

const loadInitial = async () => {
  if (!BACKEND) return { rev: 0, data: await loadSeed(), online: false };
  const remote = await fetchLatest();
  if (!remote.ok) return { rev: 0, data: await loadSeed(), online: false, failed: true };
  return remote.data
    ? { ...remote, online: true }
    : { rev: 0, data: await loadSeed(), online: true };
};

loadInitial()
  .then(({ rev, name, time, data, online, failed }) => {
    setState({ rev, savedBy: name ?? '', savedAt: time ?? '', published: data, data, online });
    const local = readDraft();
    if (local) {
      setState({ data: local, editing: true });
      showToast('已載入你上次還沒儲存的修改');
    }
    if (failed) showToast('暫時連不到伺服器，顯示的是備份版本，先不要編輯', 6000);
    if (online) startPolling();
  })
  .catch(() => {
    document.getElementById('stops').innerHTML = '<li>讀不到行程資料，請重新整理。</li>';
  });
