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
      rating: tee ? tee.rating : null, slope: tee ? tee.slope : null, si: c.si, pars: c.pars, verified: c.verified };
  } catch (e) { return null; }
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
    q('[data-c="cancel"]').onclick = () => { editing = null; draw(); };
    q('[data-c="save"]').onclick = async () => {
      read();
      const body = { ...c, pars: c.pars.map(Number), si: c.si.map(Number),
        tees: c.tees.filter(t => t.name).map(t => ({ name: t.name, rating: +t.rating || null, slope: +t.slope || null, yards: t.yards.map(v => +v || null) })) };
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
