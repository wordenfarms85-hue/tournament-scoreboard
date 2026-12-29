// Course library: pick a course + tee in admin, and look up yardages on boards and phones.
const COURSE_CFG = window.SCOREBOARD_CONFIG;
const courseCache = {};
async function courseRest(path) {
  const r = await fetch(COURSE_CFG.url + '/rest/v1/' + path, {
    headers: { apikey: COURSE_CFG.key, Authorization: 'Bearer ' + COURSE_CFG.key }, cache: 'no-store' });
  if (!r.ok) throw new Error('Server error ' + r.status);
  return r.json();
}
// Demo-only courses stay out of the list unless the event is already using one
async function listCourses() { return courseRest('courses?select=*&demo=is.false&order=name'); }
async function getCourse(id) {
  if (!id) return null;
  if (courseCache[id]) return courseCache[id];
  const rows = await courseRest('courses?id=eq.' + encodeURIComponent(id) + '&select=*');
  return (courseCache[id] = rows[0] || null);
}
// What boards and phones need: the chosen tee's yardage per hole (1-18), plus rating/slope.
async function courseInfo(ref) {
  if (!ref || !ref.id) return null;
  try {
    const c = await getCourse(ref.id);
    if (!c) return null;
    const tee = (c.tees || []).find(t => t.name === ref.tee) || (c.tees || [])[0] || null;
    return { id: c.id, name: c.name, holes: c.holes, tee: tee ? tee.name : '', yards: tee ? tee.yards : null,
      rating: tee ? tee.rating : null, slope: tee ? tee.slope : null, si: c.si, pars: c.pars, verified: c.verified,
      greens: Array.from({ length: 18 }, (_, i) => { const g = c.greens || []; return g[i] || (c.holes == 9 ? g[i % 9] : null) || null; }),
      geo: c.holes_geo ? Array.from({ length: 18 }, (_, i) => { const g = c.holes_geo; return g[i] || (c.holes == 9 ? g[i % 9] : null) || null; }) : null };
  } catch (e) { return null; }
}
function greenFor(info, hole) { return info && info.greens ? info.greens[hole - 1] || null : null; }
// distance in yards between two {lat,lng}
function yardsBetween(a, b) {
  const R = 6371008.8, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h)) * 1.0936133;
}
function yds(info, hole) { return info && info.yards && info.yards[hole - 1] ? info.yards[hole - 1] : null; }

// ---------- admin picker + editor ----------
// mount(el, {kind:'event'|'league', slug, pin:()=>pin, current:{id,tee}, onPick:(course, teeName)=>Promise})

// ---------- search every US course (OpenGolfAPI, ODbL – credit shown under the search box) ----------
const OPEN_GOLF = 'https://api.opengolfapi.org';
async function searchOpenCourses(q) {
  const r = await fetch(OPEN_GOLF + '/v1/courses/search?q=' + encodeURIComponent(q));
  if (!r.ok) throw new Error('Course search is not answering right now');
  return ((await r.json()).courses || []);
}
function convertOpenCourse(d) {
  const hd = (d.holes_data || []).filter(h => h && h.number).sort((a, b) => a.number - b.number);
  const sc = (d.scorecard || []).slice().sort((a, b) => a.hole - b.hole);
  const n = (d.holes === 9 || (hd.length && hd.length <= 9) || (!hd.length && sc.length && sc.length <= 9)) ? 9 : 18;
  const parOf = i => +((hd[i] && hd[i].par) || (sc[i] && sc[i].par) || 0);
  const pars = Array.from({ length: n }, (_, i) => parOf(i));
  if (pars.some(p => p < 3 || p > 6)) throw new Error('This course has no hole-by-hole par yet. Add it by hand with "+ Add a course".');
  let notes = [];
  let si = Array.from({ length: n }, (_, i) => +((hd[i] && hd[i].handicap_index) || 0));
  if (n === 9) {
    const odd = si.every(v => v % 2 === 1 && v <= 17);
    const front = si.every(v => v >= 1 && v <= 9) ? si.map(v => v * 2 - 1) : odd ? si : null;
    if (front && new Set(front).size === 9) si = [...front, ...front.map(v => v + 1)];
    else { si = [1, 3, 5, 7, 9, 11, 13, 15, 17, 2, 4, 6, 8, 10, 12, 14, 16, 18]; notes.push('handicaps missing, filled in by hole order'); }
  } else if (new Set(si).size !== 18 || si.some(v => v < 1 || v > 18)) {
    si = Array.from({ length: 18 }, (_, i) => i + 1); notes.push('handicaps missing, filled in by hole order');
  }
  const full = arr => n === 9 ? [...arr, ...arr] : arr;
  const seen = new Map();
  for (const t of (d.tees || [])) {
    const name = String(t.tee_name || '').trim(); if (!name) continue;
    const prev = seen.get(name.toLowerCase());
    if (prev && !(prev.gender !== 'Male' && t.gender === 'Male')) continue;
    seen.set(name.toLowerCase(), t);
  }
  const tees = [...seen.values()].map(t => {
    const key = String(t.tee_name).trim().toLowerCase();
    const yards = Array.from({ length: n }, (_, i) => { const y = hd[i] && hd[i].yardages && hd[i].yardages[key]; return +y || null; });
    return { name: String(t.tee_name).trim(), rating: +t.course_rating || null, slope: +t.slope || null, yards: full(yards) };
  }).sort((a, b) => (b.yards.reduce((x, y) => x + (y || 0), 0)) - (a.yards.reduce((x, y) => x + (y || 0), 0)));
  if (!tees.length) { tees.push({ name: 'Default', rating: null, slope: null, yards: Array(18).fill(null) }); notes.push('no tee yardages'); }
  return { name: d.course_name || d.club_name || 'Course', city: d.city || '', state: d.state || '', holes: n,
    pars: full(pars), si, tees, source: notes.join('; ') };
}
async function importOpenCourse(id) {
  const r = await fetch(OPEN_GOLF + '/api/v1/courses/' + encodeURIComponent(id));
  if (!r.ok) throw new Error('Could not load that course');
  const course = convertOpenCourse(await r.json());
  const s = await fetch(COURSE_CFG.url + '/rest/v1/rpc/import_course', { method: 'POST',
    headers: { apikey: COURSE_CFG.key, Authorization: 'Bearer ' + COURSE_CFG.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_source_id: id, p_course: course }) });
  const j = await s.json();
  if (!s.ok || j.ok === false) throw new Error((j && (j.error || j.message)) || 'Could not add that course');
  return { id: j.id, tee: (course.tees[0] || {}).name || '', name: course.name };
}
// A search box that adds the chosen course to the library, then calls onAdded({ id, tee, name })
function mountCourseSearch(el, onAdded) {
  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  el.innerHTML = `<label>Find any US course</label>
    <div style="display:flex;gap:6px"><input data-s="q" placeholder="Course name or town" style="flex:1">
      <button class="ghost sm" data-s="go" type="button">Search</button></div>
    <div data-s="res" style="margin-top:6px"></div>
    <div style="font-size:11px;color:var(--muted);margin-top:4px">Course data © OpenStreetMap contributors via <a href="https://opengolfapi.org" target="_blank" rel="noopener">OpenGolfAPI</a> (ODbL). Check it against the club's scorecard.</div>`;
  const q = el.querySelector('[data-s="q"]'), res = el.querySelector('[data-s="res"]');
  const run = async () => {
    const term = q.value.trim(); if (term.length < 3) { res.textContent = 'Type at least 3 letters.'; return; }
    res.textContent = 'Searching…';
    try {
      const list = await searchOpenCourses(term);
      if (!list.length) { res.textContent = 'No courses found. Try the town name, or add it by hand.'; return; }
      res.innerHTML = list.slice(0, 12).map((c, i) => `<button type="button" class="ghost sm" data-i="${i}" style="display:block;width:100%;text-align:left;margin:3px 0">
        <b>${e(c.name)}</b> <span style="color:var(--muted)">${e(/^\D/.test(c.city || '') ? c.city : '')}${c.state ? ', ' + e(c.state) : ''}${c.par ? ' · par ' + e(c.par) : ''}</span></button>`).join('');
      res.querySelectorAll('[data-i]').forEach(b => b.onclick = async () => {
        const c = list[+b.dataset.i]; res.textContent = 'Adding ' + c.name + '…';
        try { const added = await importOpenCourse(c.id); res.textContent = ''; q.value = ''; await onAdded(added); }
        catch (err) { res.textContent = err.message; }
      });
    } catch (err) { res.textContent = err.message; }
  };
  el.querySelector('[data-s="go"]').onclick = run;
  q.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); run(); } });
}

// ---------- trace hole shapes (tee, bends, green) for the hole boards ----------
async function openHoleTracer(box, c, done) {
  const n = c.holes == 9 ? 9 : 18;
  c.holes_geo = Array.from({ length: n }, (_, i) => (c.holes_geo || [])[i] || null);
  c.greens = Array.from({ length: n }, (_, i) => (c.greens || [])[i] || null);
  let hole = 1, pts = [], fresh = true;
  const teeYds = i => { const t = (c.tees || []).find(t => t.yards && +t.yards[i]); return t ? +t.yards[i] : null; };
  box.innerHTML = `<div style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-top:8px">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <b>Hole</b> <select data-m="hole">${Array.from({ length: n }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}</select>
      <span data-m="yds" class="note"></span></div>
    <div data-m="map" style="height:440px;border-radius:8px;margin-top:8px;background:#203"></div>
    <div class="note" data-m="note" style="margin-top:6px"></div>
    <div class="btns" style="margin-top:6px"><button class="sm" data-m="next">Save hole, next</button><button class="ghost sm" data-m="undo">Undo point</button>
      <button class="ghost sm" data-m="clear">Clear hole</button><button class="ghost sm" data-m="done">Done</button></div>
    <div style="font-size:11px;color:var(--muted)">Imagery © Esri, Maxar, Earthstar Geographics</div></div>`;
  const q = s => box.querySelector(`[data-m="${s}"]`);
  try { await loadLeaflet(); } catch (err) { q('note').textContent = err.message; return; }
  const map = L.map(q('map'), { zoomControl: true, maxZoom: 20 });
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 19 }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  const dot = (p, color, label) => L.marker(p, { icon: L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11],
    html: `<div style="width:22px;height:22px;border-radius:50%;background:${color};border:2px solid #fff;color:#111;font:700 11px sans-serif;display:flex;align-items:center;justify-content:center">${label || ''}</div>` }) });
  const yds = line => line.slice(1).reduce((a, p, i) => a + map.distance(line[i], p), 0) * 1.0936;
  function draw() {
    layer.clearLayers();
    c.holes_geo.forEach((g, i) => { if (g && g.line && i !== hole - 1) L.polyline(g.line, { color: '#fff', weight: 2, opacity: .45, dashArray: '4 4' }).addTo(layer); });
    if (pts.length > 1) L.polyline(pts, { color: '#f0d58a', weight: 4 }).addTo(layer);
    pts.forEach((p, i) => dot(p, i === 0 ? '#7cc061' : i === pts.length - 1 && pts.length > 1 ? '#f0d58a' : '#fff', i === 0 ? 'T' : i === pts.length - 1 && pts.length > 1 ? hole : '').addTo(layer));
    const card = teeYds(hole - 1);
    q('yds').textContent = pts.length > 1 ? `Traced ${Math.round(yds(pts))} yds${card ? ' · card ' + card : ''}` : (card ? `Card ${card} yds` : '');
    q('note').textContent = pts.length === 0 ? `Hole ${hole}: tap the tee.` : pts.length === 1 ? 'Now tap each bend in the fairway (if any), then the middle of the green.'
      : `Last tap is the green. Tap more to keep going, Undo to take one back, or "Save hole, next".`;
  }
  function load(h) {
    hole = h; q('hole').value = h;
    const g = c.holes_geo[h - 1]; pts = g && g.line ? g.line.map(p => [p[0], p[1]]) : []; fresh = true;
    const all = c.holes_geo.filter(Boolean).flatMap(x => x.line || []).concat(c.greens.filter(Boolean).map(x => [x.lat, x.lng]));
    if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.35), { maxZoom: 18 });
    else if (all.length) map.fitBounds(L.latLngBounds(all).pad(0.1), { maxZoom: 17 });
    draw();
  }
  function save() {
    if (pts.length < 2) return;
    const g = c.holes_geo[hole - 1] || {};
    const line = pts.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]);
    // A hand trace replaces drawn tees/green/fairway that no longer match; OSM water and bunkers stay
    c.holes_geo[hole - 1] = { line, src: 'traced', bunkers: g.bunkers || [], water: g.water || [] };
    const end = line[line.length - 1]; c.greens[hole - 1] = { lat: end[0], lng: end[1] };
  }
  setTimeout(() => map.invalidateSize(), 200); setTimeout(() => map.invalidateSize(), 800);
  map.setView([39.5, -98.5], 4);
  if (!c.holes_geo.some(Boolean) && !c.greens.some(Boolean) && c.name) {
    try { const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=' + encodeURIComponent([c.name, c.city, c.state].filter(Boolean).join(', ')));
      const hit = (await r.json())[0]; if (hit) map.setView([+hit.lat, +hit.lon], 16); } catch (e) {}
  }
  load(1);
  map.on('click', ev => { if (fresh && pts.length >= 2) pts = []; fresh = false; pts.push([ev.latlng.lat, ev.latlng.lng]); draw(); });
  q('hole').onchange = () => { save(); load(+q('hole').value); };
  q('undo').onclick = () => { fresh = false; pts.pop(); draw(); };
  q('clear').onclick = () => { pts = []; fresh = false; c.holes_geo[hole - 1] = null; draw(); };
  q('next').onclick = () => { save(); load(hole < n ? hole + 1 : 1); };
  q('done').onclick = () => { save(); map.remove(); box.innerHTML = ''; done(); };
}

// ---------- tap-to-place green map (Leaflet + Esri satellite) ----------
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return new Promise((res, rej) => {
    const css = document.createElement('link'); css.rel = 'stylesheet';
    css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
    js.onload = res; js.onerror = () => rej(new Error('Map would not load')); document.head.appendChild(js);
  });
}
async function openGreenMap(box, c, done) {
  const n = c.holes == 9 ? 9 : 18;
  c.greens = Array.from({ length: n }, (_, i) => (c.greens || [])[i] || null);
  let hole = (c.greens.findIndex(g => !g) + 1) || 1;
  box.innerHTML = `<div style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-top:8px">
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <b>Tap the middle of the green for hole</b> <select data-m="hole">${Array.from({ length: n }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}</select>
      <input data-m="find" placeholder="Find the course (name, town)" style="flex:1;min-width:160px"><button class="ghost sm" data-m="go">Find</button>
      <button class="ghost sm" data-m="me">My location</button></div>
    <div data-m="map" style="height:420px;border-radius:8px;margin-top:8px;background:#203"></div>
    <div class="note" data-m="note" style="margin-top:6px">Zoom in close. Tap a green to set it; it jumps to the next hole. Tap again to move it.</div>
    <div class="btns" style="margin-top:6px"><button class="sm" data-m="done">Done</button><button class="ghost sm" data-m="clear">Clear this hole</button></div>
    <div style="font-size:11px;color:var(--muted)">Imagery © Esri, Maxar, Earthstar Geographics</div></div>`;
  const q = s => box.querySelector(`[data-m="${s}"]`);
  q('find').value = [c.name, c.city, c.state].filter(Boolean).join(', ');
  try { await loadLeaflet(); } catch (err) { q('note').textContent = err.message; return; }
  const map = L.map(q('map'), { zoomControl: true, maxZoom: 20 });
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 20, maxNativeZoom: 19 }).addTo(map);
  const marks = [];
  const icon = (i, on) => L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13],
    html: `<div style="width:26px;height:26px;border-radius:50%;background:${on ? '#f0d58a' : '#1f4d36'};color:${on ? '#1c1600' : '#fff'};border:2px solid #fff;font:700 12px sans-serif;display:flex;align-items:center;justify-content:center">${i + 1}</div>` });
  function drawMarks() {
    marks.forEach(m => m && map.removeLayer(m)); marks.length = 0;
    c.greens.forEach((g, i) => { if (!g) return;
      const m = L.marker([g.lat, g.lng], { icon: icon(i, i === hole - 1) }).addTo(map);
      m.on('click', () => { hole = i + 1; q('hole').value = hole; drawMarks(); }); marks[i] = m; });
    const left = c.greens.filter(g => !g).length;
    q('note').textContent = left ? `Hole ${hole}: tap its green. ${left} left to set.` : 'All greens set. Tap Done, then Save course.';
  }
  setTimeout(() => map.invalidateSize(), 200); setTimeout(() => map.invalidateSize(), 800);
  const set = c.greens.filter(Boolean);
  if (set.length) map.fitBounds(L.latLngBounds(set.map(g => [g.lat, g.lng])).pad(0.2)); else map.setView([39.5, -98.5], 4);
  async function find() {
    const text = q('find').value.trim();
    const nom = async params => { const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&' + params); return (await r.json())[0]; };
    try {
      // 1. the course by name
      let hit = await nom('q=' + encodeURIComponent(text));
      if (hit && /golf/i.test((hit.type || '') + (hit.class || '') + (hit.display_name || ''))) { map.setView([+hit.lat, +hit.lon], 17); return; }
      // 2. the town, then the nearest mapped golf course to it
      const town = c.city ? await nom('city=' + encodeURIComponent(c.city) + (c.state ? '&state=' + encodeURIComponent(c.state) : '')) : null;
      if (town) {
        let lat = +town.lat, lon = +town.lon, zoom = 14;
        try {
          const vb = [lon - 0.15, lat + 0.12, lon + 0.15, lat - 0.12].join(',');
          const near = await nom('q=golf&bounded=1&viewbox=' + vb);
          if (near) { lat = +near.lat; lon = +near.lon; zoom = 16; }
        } catch (e) {}
        map.setView([lat, lon], zoom);
        q('note').textContent = zoom === 16 ? 'Found the course. Zoom in and tap each green.' : 'Showing the town. Drag to the course and zoom in.';
        return;
      }
      if (hit) { map.setView([+hit.lat, +hit.lon], 15); return; }
      q('note').textContent = 'Not found. Drag and zoom the map to the course.';
    } catch (err) { q('note').textContent = 'Search failed. Drag and zoom the map instead.'; }
  }
  if (!set.length) find();
  q('go').onclick = find;
  q('me').onclick = () => navigator.geolocation && navigator.geolocation.getCurrentPosition(p => map.setView([p.coords.latitude, p.coords.longitude], 17), () => { q('note').textContent = 'Location not available.'; });
  q('hole').value = hole;
  q('hole').onchange = () => { hole = +q('hole').value; drawMarks(); const g = c.greens[hole - 1]; if (g) map.panTo([g.lat, g.lng]); };
  map.on('click', ev => {
    c.greens[hole - 1] = { lat: +ev.latlng.lat.toFixed(7), lng: +ev.latlng.lng.toFixed(7) };
    const next = c.greens.findIndex((g, i) => !g && i >= hole) ; hole = next >= 0 ? next + 1 : Math.min(n, hole + 1);
    q('hole').value = hole; drawMarks();
  });
  q('clear').onclick = () => { c.greens[hole - 1] = null; drawMarks(); };
  q('done').onclick = () => { map.remove(); box.innerHTML = ''; done(); };
  drawMarks();
}

function mountCoursePicker(el, opts) {
  let courses = [], editing = null;
  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function load() {
    try { courses = await listCourses(); } catch (err) { courses = []; }
    const cur = opts.current || {};
    if (cur.id && !courses.some(c => c.id === cur.id)) { try { const c = await getCourse(cur.id); if (c) courses.push(c); } catch (err) {} }
    draw();
  }
  function draw() {
    const cur = opts.current || {};
    const c = courses.find(x => x.id === cur.id);
    el.innerHTML = `
      <div class="row">
        <div><label>Course</label><select data-c="course"><option value="">— none (enter pars by hand) —</option>
          ${courses.map(x => `<option value="${x.id}" ${x.id === cur.id ? 'selected' : ''}>${e(x.name)}${x.city ? ' – ' + e(x.city) + ', ' + e(x.state) : ''}</option>`).join('')}</select></div>
        <div><label>Tee</label><select data-c="tee">${c ? (c.tees || []).map(t =>
          `<option ${t.name === cur.tee ? 'selected' : ''}>${e(t.name)}</option>`).join('') : '<option value="">—</option>'}</select></div>
      </div>
      ${c && !c.verified ? `<p class="help" style="color:var(--gold);font-size:13px">Not verified yet: check par, handicaps and yardages against the club's
        scorecard, then tick "Checked" in Edit. ${e(c.source || '')}</p>` : ''}
      ${c ? `<p class="help" style="font-size:13px;color:var(--muted)">${c.holes === 9 ? '9-hole course played twice for 18' : '18 holes'} · par ${c.pars.reduce((a, b) => a + b, 0)}</p>` : ''}
      <div class="btns" style="margin-top:8px">
        <button class="sm" data-c="use">Use this course</button>
        <button class="ghost sm" data-c="edit" ${c ? '' : 'disabled'}>Edit course</button>
        <button class="ghost sm" data-c="new">+ Add a course</button>
      </div>
      <div class="msg" data-c="msg"></div>
      <div data-c="search" style="margin-top:10px"></div>
      <div data-c="editor"></div>`;
    const $ = k => el.querySelector(`[data-c="${k}"]`);
    $('course').onchange = () => { opts.current = { id: $('course').value, tee: '' }; draw(); };
    mountCourseSearch($('search'), async added => {
      opts.current = { id: added.id, tee: added.tee }; await load();
      msg(`Added ${added.name} ✓ Check par and handicaps with Edit course, then tap "Use this course".`);
    });
    $('use').onclick = async () => {
      const id = $('course').value, tee = $('tee').value;
      const course = courses.find(x => x.id === id) || null;
      try { await opts.onPick(course, tee); opts.current = { id, tee }; msg(course ? `Using ${course.name}${tee ? ' (' + tee + ' tees)' : ''} ✓` : 'Course cleared ✓'); }
      catch (err) { msg(err.message, true); }
    };
    $('edit').onclick = () => { editing = JSON.parse(JSON.stringify(courses.find(x => x.id === $('course').value))); drawEditor(); };
    $('new').onclick = () => {
      editing = { name: '', city: '', state: '', holes: 18, pars: Array(18).fill(4), si: Array.from({ length: 18 }, (_, i) => i + 1),
        tees: [{ name: 'White', rating: '', slope: '', yards: Array(18).fill('') }], source: '', verified: false };
      drawEditor();
    };
    if (editing) drawEditor();
  }
  function msg(t, err) { const m = el.querySelector('[data-c="msg"]'); m.textContent = t; m.className = 'msg ' + (err ? 'err' : 'ok'); }
  function grid(label, key, arr) {
    return `<div style="display:grid;grid-template-columns:52px repeat(9,minmax(0,1fr));gap:3px;margin-top:4px">
      <span style="font-size:11px;color:var(--muted);align-self:center">${label}</span>
      ${arr.map((v, i) => `<input data-g="${key}" data-i="${i}" value="${v ?? ''}" inputmode="numeric" style="padding:5px 1px;text-align:center;font-size:13px">`).join('')}</div>`;
  }
  function drawEditor() {
    const c = editing, box = el.querySelector('[data-c="editor"]');
    const half = (arr, h) => arr.slice(h * 9, h * 9 + 9);
    box.innerHTML = `<div style="border:1px solid var(--line);border-radius:10px;padding:12px;margin-top:10px">
      <div class="row">
        <div><label>Course name</label><input data-f="name" value="${e(c.name)}"></div>
        <div><label>City</label><input data-f="city" value="${e(c.city)}"></div>
        <div><label>State</label><input data-f="state" value="${e(c.state)}"></div>
        <div><label>Holes</label><select data-f="holes"><option value="18" ${c.holes == 18 ? 'selected' : ''}>18</option>
          <option value="9" ${c.holes == 9 ? 'selected' : ''}>9 (played twice)</option></select></div>
      </div>
      ${[0, 1].map(h => `<div style="margin-top:10px;font-size:12px;color:var(--muted)">Holes ${h ? '10–18' : '1–9'}${h && c.holes == 9 ? ' (second time around)' : ''}</div>
        ${grid('Par', 'pars:' + h, half(c.pars, h))}${grid('Hcp', 'si:' + h, half(c.si, h))}
        ${c.tees.map((t, ti) => grid(e(t.name || 'Tee'), 'y' + ti + ':' + h, half(t.yards, h))).join('')}`).join('')}
      <div style="margin-top:12px;font-size:12px;color:var(--muted)">Tees</div>
      ${c.tees.map((t, ti) => `<div class="row" style="margin-top:4px">
        <input data-t="${ti}" data-k="name" value="${e(t.name)}" placeholder="Tee name">
        <input data-t="${ti}" data-k="rating" value="${e(t.rating)}" placeholder="Rating" inputmode="decimal">
        <input data-t="${ti}" data-k="slope" value="${e(t.slope)}" placeholder="Slope" inputmode="numeric">
        <button class="danger sm" data-rm="${ti}">Remove tee</button></div>`).join('')}
      <div class="btns" style="margin-top:6px"><button class="ghost sm" data-c="addtee">+ Add tee</button>
        ${c.holes == 9 ? '<button class="ghost sm" data-c="copy">Copy front nine to back</button>' : ''}</div>
      <div style="margin-top:12px;font-size:12px;color:var(--muted)">Green locations (for GPS yards on players' phones)</div>
      <div class="btns" style="margin-top:4px"><button class="ghost sm" data-c="greens">${(c.greens || []).filter(Boolean).length ? 'Edit' : 'Set'} green locations on the map</button>
        <span class="note" style="align-self:center">${(c.greens || []).slice(0, c.holes == 9 ? 9 : 18).filter(Boolean).length} of ${c.holes == 9 ? 9 : 18} set</span></div>
      <div data-c="greenmap"></div>
      <div style="margin-top:12px;font-size:12px;color:var(--muted)">Hole shapes (doglegs) for the hole boards</div>
      <div class="btns" style="margin-top:4px"><button class="ghost sm" data-c="trace">Trace hole shapes on the map</button>
        <span class="note" style="align-self:center">${(c.holes_geo || []).slice(0, c.holes == 9 ? 9 : 18).filter(g => g && g.line).length} of ${c.holes == 9 ? 9 : 18} drawn</span></div>
      <div data-c="tracemap"></div>
      <label>Source / notes</label><input data-f="source" value="${e(c.source)}">
      <label style="margin-top:8px"><input type="checkbox" data-f="verified" ${c.verified ? 'checked' : ''}>Checked against the club's scorecard</label>
      <div class="btns" style="margin-top:10px"><button data-c="save">Save course</button><button class="ghost" data-c="cancel">Cancel</button></div>
    </div>`;
    const q = s => box.querySelector(s);
    box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { read(); c.tees.splice(+b.dataset.rm, 1); drawEditor(); });
    q('[data-c="addtee"]').onclick = () => { read(); c.tees.push({ name: '', rating: '', slope: '', yards: Array(18).fill('') }); drawEditor(); };
    const cp = q('[data-c="copy"]');
    if (cp) cp.onclick = () => { read(); for (let i = 0; i < 9; i++) { c.pars[i + 9] = c.pars[i]; c.tees.forEach(t => t.yards[i + 9] = t.yards[i]);
      if (!c.si[i + 9] || c.si[i + 9] === c.si[i]) c.si[i + 9] = Math.min(18, c.si[i] * 2 > 18 ? c.si[i] + 1 : c.si[i] * 2); } drawEditor(); };
    q('[data-f="holes"]').onchange = () => { read(); drawEditor(); };
    q('[data-c="greens"]').onclick = () => { read(); openGreenMap(q('[data-c="greenmap"]'), c, () => drawEditor()); };
    q('[data-c="trace"]').onclick = () => { read(); openHoleTracer(q('[data-c="tracemap"]'), c, () => drawEditor()); };
    q('[data-c="cancel"]').onclick = () => { editing = null; draw(); };
    q('[data-c="save"]').onclick = async () => {
      read();
      const body = { ...c, pars: c.pars.map(Number), si: c.si.map(Number),
        tees: c.tees.filter(t => t.name).map(t => ({ name: t.name, rating: +t.rating || null, slope: +t.slope || null, yards: t.yards.map(v => +v || null) })),
        greens: Array.from({ length: c.holes == 9 ? 9 : 18 }, (_, i) => (c.greens || [])[i] || null),
        holes_geo: c.holes_geo ? Array.from({ length: c.holes == 9 ? 9 : 18 }, (_, i) => c.holes_geo[i] || null) : null };
      if (body.pars.some(p => p < 3 || p > 6)) return msg('Pars must be 3–6', true);
      if (new Set(body.si).size !== 18 || body.si.some(x => x < 1 || x > 18)) return msg('Handicaps need each number 1–18 once', true);
      try {
        const r = await fetch(COURSE_CFG.url + '/rest/v1/rpc/save_course', { method: 'POST',
          headers: { apikey: COURSE_CFG.key, Authorization: 'Bearer ' + COURSE_CFG.key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ p_kind: opts.kind, p_slug: opts.slug, p_pin: opts.pin(), p_course: body }) });
        const j = await r.json();
        if (!r.ok || j.ok === false) throw new Error((j && (j.error || j.message)) || 'Save failed');
        delete courseCache[j.id];
        opts.current = { id: j.id, tee: (body.tees[0] || {}).name || '' };
        editing = null; await load(); msg('Course saved ✓ – tap "Use this course" to apply it');
      } catch (err) { msg(err.message, true); }
    };
  }
  function read() {
    const c = editing, box = el.querySelector('[data-c="editor"]');
    box.querySelectorAll('[data-f]').forEach(i => { c[i.dataset.f] = i.type === 'checkbox' ? i.checked : i.value; });
    c.holes = +c.holes;
    box.querySelectorAll('[data-g]').forEach(i => {
      const [k, h] = i.dataset.g.split(':'), idx = +h * 9 + +i.dataset.i;
      if (k === 'pars') c.pars[idx] = i.value; else if (k === 'si') c.si[idx] = i.value;
      else c.tees[+k.slice(1)].yards[idx] = i.value;
    });
    box.querySelectorAll('[data-t]').forEach(i => { c.tees[+i.dataset.t][i.dataset.k] = i.value; });
  }
  load();
  return { reload: load, set: cur => { opts.current = cur; draw(); } };
}
