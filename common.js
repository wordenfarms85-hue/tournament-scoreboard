// Online (Supabase) version of the scoreboard helpers.
// Pages use the same api.state() / api.post() / poll() calls as the laptop version.
const CFG = window.SCOREBOARD_CONFIG;
const QKEY = 'scoreQueue';

// ---------- which event ----------
const EVENT = (() => {
  const p = new URLSearchParams(location.search).get('e');
  if (p) localStorage.setItem('eventSlug', p.trim().toLowerCase());
  return localStorage.getItem('eventSlug') || '';
})();
function eventLink(page) { return page + (page.includes('?') ? '&' : '?') + 'e=' + encodeURIComponent(EVENT); }
// Keep ?e= on every link between pages, so a shared link always opens the right event.
document.addEventListener('DOMContentLoaded', () => {
  if (!EVENT) return;
  document.querySelectorAll('a[href]').forEach(a => {
    const h = a.getAttribute('href');
    if (/^[a-z]+\.html/.test(h) && !/[?&]e=/.test(h)) a.setAttribute('href', eventLink(h));
  });
});

// ---------- REST + RPC ----------
async function rest(path) {
  const r = await fetch(CFG.url + '/rest/v1/' + path, {
    headers: { apikey: CFG.key, Authorization: 'Bearer ' + CFG.key }, cache: 'no-store',
  });
  if (!r.ok) throw new Error('Server error ' + r.status);
  return r.json();
}
class NetworkError extends Error {}
// Sponsor logos are kept out of the main poll; boards and admin load them only when they change.
async function loadLogos() {
  const rows = await rest('sponsor_logos?select=name_key,data,events!inner(slug)&events.slug=eq.' + encodeURIComponent(EVENT));
  const out = {}; for (const r of rows) out[r.name_key] = r.data; return out;
}
function logoKey(name) { return String(name || '').trim().toLowerCase(); }
async function rpc(name, args) {
  let r;
  try {
    r = await fetch(CFG.url + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: { apikey: CFG.key, Authorization: 'Bearer ' + CFG.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
  } catch (e) { throw new NetworkError('No connection'); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j && (j.message || j.hint)) || 'Request failed (' + r.status + ')');
  if (j && j.ok === false) throw new Error(j.error || 'Request failed');
  return j;
}

// ---------- offline score queue ----------
function queue() { try { return JSON.parse(localStorage.getItem(QKEY) || '[]'); } catch (e) { return []; } }
function setQueue(q) { localStorage.setItem(QKEY, JSON.stringify(q)); showQueue(); }
let flushing = false;
async function flushQueue() {
  if (flushing) return;
  flushing = true;
  try {
    let q = queue();
    while (q.length) {
      const item = q[0];
      try { await rpc('post_score', item.args); }
      catch (e) {
        if (e instanceof NetworkError) break;           // still no signal; try later
        item.error = e.message;                          // real problem (e.g. wrong code): drop it, but say so
        localStorage.setItem('scoreQueueError', `Hole ${item.args.p_hole}: ${e.message}`);
      }
      q = queue(); q.shift(); setQueue(q);
    }
  } finally { flushing = false; }
}
window.addEventListener('online', flushQueue);
setInterval(flushQueue, 10000);
function showQueue() {
  let el = document.getElementById('queueBadge');
  if (!el) {
    el = document.createElement('div'); el.id = 'queueBadge';
    el.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);background:#ffd24a;color:#2a2000;' +
      'font-weight:700;padding:10px 16px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.4);z-index:50;font-size:14px;display:none';
    (document.body || document.documentElement).appendChild(el);
  }
  const n = queue().length, err = localStorage.getItem('scoreQueueError');
  el.style.display = n || err ? '' : 'none';
  document.body && (document.body.style.paddingBottom = n || err ? '80px' : '');
  el.style.background = n ? '#ffd24a' : '#ff6b6b';
  el.textContent = n ? `${n} score${n > 1 ? 's' : ''} waiting for signal – will send automatically`
    : err ? `Not saved – ${err} (tap to dismiss)` : '';
  el.onclick = () => { localStorage.removeItem('scoreQueueError'); showQueue(); };
}
document.addEventListener('DOMContentLoaded', () => { showQueue(); flushQueue(); });

// ---------- load + compute ----------
let EVENT_ID = null;
function officialOf(e, mode) {
  if (e.admin) return e.admin;
  if (mode === 'self') return e.self;
  if (mode === 'marker') return e.marker;
  return e.marker || e.self;
}
function compute(ev, teams, entries, feed, mulls = []) {
  const mode = ev.score_mode, pars = ev.pars;
  const rounds = ev.rounds || 1, cur = ev.current_round || 1;
  const event = {
    name: ev.name, format: ev.format, pars, skins: ev.skins, carryover: ev.carryover,
    skinValue: +ev.skin_value || 0, requireTeamCode: ev.require_team_code, scoreMode: mode,
    rounds, currentRound: cur, plan: ev.plan || 'free', startType: ev.start_type || 'shotgun', isDemo: !!ev.is_demo, practice: !!ev.practice, logosVer: ev.logos_ver || 0,
    mulligans: ev.mulligans || { enabled: false }, prizes: ev.prizes || {}, setup: ev.start_setup || {},
  };
  const usedBy = {};
  for (const m of mulls) (((usedBy[m.team_id] ||= {})[m.round] ||= {})[m.hole] = m.used);
  // byTeam[team][round][hole][role], plus anything still waiting on this phone
  const byTeam = {};
  const slot = (t, r, h) => (((byTeam[t] ||= {})[r] ||= {})[h] ||= {});
  for (const x of entries) slot(x.team_id, x.round || 1, x.hole)[x.role] = x.strokes;
  for (const q of queue()) {
    if (q.event !== EVENT) continue;
    const a = q.args, role = a.p_by === a.p_team ? 'self' : 'marker';
    const sl = slot(a.p_team, a.p_round || cur, a.p_hole);
    if (a.p_strokes) sl[role] = a.p_strokes; else delete sl[role];
  }
  teams.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const names = Object.fromEntries(teams.map(t => [t.id, t.name]));
  const rows = teams.map(t => {
    const perRound = [], entriesByRound = {}, disputesAll = [];
    let disputes = [], pending = [];
    for (let r = 1; r <= rounds; r++) {
      const ent = {}, holes = {}, dis = [], pen = [];
      for (const [h, e] of Object.entries((byTeam[t.id] || {})[r] || {})) {
        if (!Object.keys(e).length) continue;
        ent[h] = e;
        const off = officialOf(e, mode);
        if (off) holes[h] = off;
        if (mode === 'both' && !e.admin) {
          if (e.self && e.marker && e.self !== e.marker) { dis.push(+h); disputesAll.push({ round: r, hole: +h, self: e.self, marker: e.marker }); }
          else if ((e.self || e.marker) && !(e.self && e.marker)) pen.push(+h);
        }
      }
      const played = Object.entries(holes);
      const strokes = played.reduce((a, [, s]) => a + s, 0);
      const parPlayed = played.reduce((a, [h]) => a + pars[h - 1], 0);
      perRound.push({ round: r, holes, thru: played.length, strokes, toPar: strokes - parPlayed });
      entriesByRound[r] = ent;
      if (r === cur) { disputes = dis.sort((a, b) => a - b); pending = pen.sort((a, b) => a - b); }
    }
    const now = perRound[cur - 1];
    const totalHoles = perRound.reduce((a, x) => a + x.thru, 0);
    return {
      id: t.id, name: t.name, players: t.players, flight: t.flight, hcp: t.hcp === null || t.hcp === undefined ? null : +t.hcp, startHole: t.start_hole, teeTime: t.tee_time || '',
      scorer: t.scorer, scorerName: names[t.scorer] || null,
      entries: entriesByRound[cur] || {}, entriesByRound, disputes, pending, disputesAll, rounds: perRound,
      // "thru" and "holes" describe today's round; strokes and to-par are the running total
      thru: now.thru, holes: now.holes, today: now.toPar, totalHoles,
      mull: (() => { const by = usedBy[t.id] || {}; const used = Object.values(by).reduce((a, r) => a + Object.values(r).reduce((x, y) => x + y, 0), 0);
        return { bought: t.mulligans_bought || 0, used, left: Math.max(0, (t.mulligans_bought || 0) - used), byHole: by }; })(),
      strokes: perRound.reduce((a, x) => a + x.strokes, 0), toPar: perRound.reduce((a, x) => a + x.toPar, 0),
    };
  });
  rows.sort((a, b) => (a.totalHoles === 0) - (b.totalHoles === 0) || a.toPar - b.toPar || b.totalHoles - a.totalHoles ||
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  // Open spots (rows the organizer saved blank, named "Open spot N") stay off leaderboards and skins until filled in
  const real = rows.filter(r => !isOpenSpot(r.name));
  const leaderboard = rank(real.map(r => ({ ...r, thru: r.thru, _played: r.totalHoles })));

  // skins are per round: today's round
  const skins = []; let carry = 0; const n = real.length;
  for (let h = 1; h <= 18; h++) {
    const posted = real.filter(r => r.holes[h]).map(r => [r.name, r.holes[h]]);
    if (!n || posted.length < n) { skins.push({ hole: h, status: 'open', posted: posted.length, of: n }); continue; }
    const best = Math.min(...posted.map(p => p[1]));
    const win = posted.filter(p => p[1] === best);
    if (win.length === 1) {
      skins.push({ hole: h, status: 'won', team: win[0][0], score: best, skins: 1 + carry, value: event.skinValue * (1 + carry) });
      carry = 0;
    } else {
      skins.push({ hole: h, status: 'tied', score: best, teams: win.length });
      if (event.carryover) carry++;
    }
  }
  return {
    event, leaderboard, skins,
    teams: teams.map(t => ({ id: t.id, open: isOpenSpot(t.name), name: t.name, players: t.players, flight: t.flight, hcp: t.hcp ?? null, startHole: t.start_hole, teeTime: t.tee_time || '', scorer: t.scorer })),
    sponsors: ev.sponsors || {}, titleSponsor: ev.title_sponsor || {},
    feed: feed.map(f => ({ t: Date.parse(f.t) / 1000, text: f.text, kind: f.kind })),
  };
}
// A/B letters for groups sharing a starting hole (shotgun)
// A hole that's doubled up has two tee boxes, A and B, each holding the normal number of teams.
// perBox: teams per box; if not given, the most common number of teams on a hole.
function startLabels(teams, perBox) {
  const seen = {}, count = {};
  teams.forEach(t => { const h = +t.startHole || 1; count[h] = (count[h] || 0) + 1; });
  if (!perBox) {
    const freq = {}; Object.values(count).forEach(n => freq[n] = (freq[n] || 0) + 1);
    perBox = +Object.entries(freq).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] || 1;
  }
  return teams.map(t => { const h = +t.startHole || 1; seen[h] = (seen[h] || 0) + 1;
    return count[h] > perBox ? h + 'ABCDEF'[Math.floor((seen[h] - 1) / perBox)] : String(h); });
}
// ---------- net scoring (pops) and flights ----------
// Pops on a hole from a handicap and the course stroke index (hardest hole = 1)
function popsFor(hcp, si) {
  const h = Math.round(+hcp || 0);
  if (!h) return Array(18).fill(0);
  const idx = Array.from({ length: 18 }, (_, i) => (si && si[i]) || i + 1);
  return idx.map(x => (h > 0 ? Math.floor(h / 18) + (x <= h % 18 ? 1 : 0) : -(x > 18 + h ? 1 : 0)));
}
function flightName(s, f) { const n = ((s.event.setup || {}).flightNames || {})[f]; return n || (f ? 'Flight ' + f : ''); }
// Net scores and flights after the course is known. Net replaces to-par on every board when the event is set to net.
function finishBoard(s) {
  const st = s.event.setup || {}, si = s.event.course && s.event.course.si, pars = s.event.pars, popsOn = st.scoring === 'net' || st.scoring === 'both';
  s.event.scoring = st.scoring || 'gross';
  for (const r of s.leaderboard) {
    r.pops = popsFor(r.hcp, si);
    r.grossToPar = r.toPar;
    let p = 0; for (const x of r.rounds || []) for (const h of Object.keys(x.holes || {})) p += r.pops[+h - 1] || 0;
    r.netToPar = r.toPar - p;
  }
  // One-day events flighted after 9: once every team has 9 holes in, split the field by its 9-hole score
  const n = +st.flightAfter9 || 0;
  if (n > 1 && s.leaderboard.length) {
    const nine = r => { const start = +r.startHole || 1; let tot = 0, cnt = 0;
      for (let k = 0; k < 9; k++) { const h = ((start - 1 + k) % 18) + 1, sc = r.holes[String(h)]; if (sc) { tot += sc - pars[h - 1]; cnt++; } }
      return cnt === 9 ? tot : null; };
    const scores = s.leaderboard.map(r => [r, nine(r)]);
    s.event.flightedAt9 = scores.every(([, v]) => v !== null);
    if (s.event.flightedAt9) {
      scores.sort((a, b) => a[1] - b[1]);
      const size = Math.ceil(scores.length / n);
      scores.forEach(([r], i) => { r.flight = 'ABCDEFGH'[Math.floor(i / size)]; });
    }
  }
  // Pops count inside flights only: once the field has 2+ flights, each flight is ranked on net
  const flighted = new Set(s.leaderboard.map(r => r.flight).filter(Boolean)).size > 1;
  // "Gap" pops: at the turn, each team gets pops equal to how far it trails its flight's leader (times the %),
  // spread over its back nine on the hardest holes by stroke index.
  if (st.scoring === 'gap' && flighted) {
    const pct = (+st.gapPct || 100) / 100, nine9 = r => { const start = +r.startHole || 1; let tot = 0, cnt = 0;
      for (let k = 0; k < 9; k++) { const h = ((start - 1 + k) % 18) + 1, sc = r.holes[String(h)]; if (sc) { tot += sc - pars[h - 1]; cnt++; } }
      return cnt === 9 ? tot : null; };
    const turn = new Map(s.leaderboard.map(r => [r, nine9(r)]));
    if ([...turn.values()].every(v => v !== null)) {
      const best = {}; for (const [r, v] of turn) best[r.flight] = Math.min(best[r.flight] ?? v, v);
      for (const [r, v] of turn) {
        const g = Math.max(0, Math.round((v - best[r.flight]) * pct)), start = +r.startHole || 1;
        const back = Array.from({ length: 9 }, (_, k) => ((start - 1 + 9 + k) % 18) + 1);
        const order = back.slice().sort((a, b) => ((si && si[a - 1]) || a) - ((si && si[b - 1]) || b));
        r.pops = Array(18).fill(0);
        order.forEach((h, i) => { r.pops[h - 1] = Math.floor(g / 9) + (i < g % 9 ? 1 : 0); });
        r.turnGap = g;
        let p = 0; for (const h of back) if (r.holes[String(h)]) p += r.pops[h - 1];
        r.netToPar = r.grossToPar - p;
      }
      s.event.netNow = true;
    }
  } else s.event.netNow = popsOn && flighted;
  s.event.scoring = s.event.netNow ? 'net' : 'gross';
  if (s.event.netNow) {
    for (const r of s.leaderboard) r.toPar = r.netToPar;
    s.leaderboard.sort((a, b) => (a.totalHoles === 0) - (b.totalHoles === 0) || a.toPar - b.toPar || b.totalHoles - a.totalHoles || a.name.localeCompare(b.name));
    const ranked = rank(s.leaderboard); s.leaderboard.length = 0; s.leaderboard.push(...ranked);
  }
}
function isOpenSpot(name) { return /^Open spot \d+$/.test(name || ''); }
function hashOf(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

const api = {
  async state() {
    if (!EVENT) throw new Error('No event picked');
    // One request for the event and everything under it (saves a round trip on slow cell signal).
    // Falls back to the old two-step fetch if the combined request fails for any reason other than the network.
    let ev, teams, entries, feed, mulls, evs, shots = [];
    try {
      evs = await rest('events?slug=eq.' + encodeURIComponent(EVENT) +
        '&select=*,teams(*),entries(team_id,round,hole,role,strokes),feed(t,text,kind),mulligan_uses(team_id,round,hole,used),shots(id,hole,url,meta,created_at)' +
        '&feed.order=id.desc&feed.limit=15&shots.order=id.desc&shots.limit=12');
    } catch (e) {
      if (e instanceof TypeError) throw e;
      evs = null;
    }
    if (evs) {
      if (!evs.length) throw new Error('Event not found – check the event code');
      ev = evs[0];
      ({ teams, entries, feed } = ev);
      mulls = ev.mulligan_uses || [];
      shots = ev.shots || [];
      delete ev.teams; delete ev.entries; delete ev.feed; delete ev.mulligan_uses; delete ev.shots;
      EVENT_ID = ev.id;
    } else {
      evs = await rest('events?slug=eq.' + encodeURIComponent(EVENT) + '&select=*');
      if (!evs.length) throw new Error('Event not found – check the event code');
      ev = evs[0]; EVENT_ID = ev.id;
      [teams, entries, feed, mulls] = await Promise.all([
        rest('teams?event_id=eq.' + ev.id + '&select=*'),
        rest('entries?event_id=eq.' + ev.id + '&select=team_id,round,hole,role,strokes'),
        rest('feed?event_id=eq.' + ev.id + '&select=t,text,kind&order=id.desc&limit=15'),
        rest('mulligan_uses?event_id=eq.' + ev.id + '&select=team_id,round,hole,used').catch(() => []),
      ]);
      shots = await rest('shots?event_id=eq.' + ev.id + '&select=id,hole,url,meta,created_at&order=id.desc&limit=12').catch(() => []);
    }
    const s = compute(ev, teams, entries, feed, mulls);
    s.event.course = typeof courseInfo === 'function' ? await courseInfo(ev.course) : null;
    finishBoard(s);
    s.shots = shots;
    s.version = hashOf(JSON.stringify([ev, teams, entries, feed, mulls, shots, queue()]));
    return s;
  },

  // Same paths as the laptop server, mapped onto the database functions.
  async post(path, body) {
    body = body || {};
    if (path === '/api/score') {
      const args = { p_slug: EVENT, p_team: body.teamId, p_by: body.byTeamId || body.teamId,
        p_hole: body.hole, p_strokes: body.strokes || 0, p_code: body.code || '', p_round: body.round || null };
      try {
        await flushQueue();
        if (queue().length) throw new NetworkError('queued behind others');
        await rpc('post_score', args);
        return { ok: true };
      } catch (e) {
        if (!(e instanceof NetworkError)) throw e;
        const q = queue(); q.push({ event: EVENT, args, at: Date.now() }); setQueue(q);
        return { ok: true, queued: true };
      }
    }
    const m = path.match(/^\/api\/admin\/(\w+)$/);
    if (!m) throw new Error('Unknown request');
    const action = m[1], pin = body.pin;
    if (action === 'save') {
      const { pin: _, ...data } = body;
      await rpc('admin_save', { p_slug: EVENT, p_pin: pin, p_data: data });
    } else if (action !== 'check') {
      const { pin: _, ...args } = body;
      await rpc('admin_action', { p_slug: EVENT, p_pin: pin, p_action: action, p_args: args });
    }
    const g = await rpc('admin_get', { p_slug: EVENT, p_pin: action === 'save' && body.event && body.event.adminPin ? body.event.adminPin : pin });
    const e = g.event;
    return { ok: true, state: {
      event: { name: e.name, format: e.format, pars: e.pars, skins: e.skins, carryover: e.carryover,
        skinValue: +e.skin_value, requireTeamCode: e.require_team_code, scoreMode: e.score_mode,
        rounds: e.rounds || 1, currentRound: e.current_round || 1, course: e.course || {}, plan: e.plan || 'free', startType: e.start_type || 'shotgun', startSetup: e.start_setup || {}, setup: e.start_setup || {} },
      teams: g.teams || [], sponsors: e.sponsors || {}, titleSponsor: e.title_sponsor || {},
    } };
  },
};

// ---------- live updates ----------
// Realtime push when available, plus a slow poll as a safety net.
function poll(onState, ms = 2000, onError) {
  let last = null, timer = null, busy = false, again = false;
  async function refresh() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const s = await api.state();
      if (s.version !== last) { last = s.version; onState(s); }
      document.body.classList.remove('offline');
    } catch (e) {
      if (/not found|No event/.test(e.message)) showNoEvent(e.message);
      else document.body.classList.add('offline');
      onError && onError(e);
    }
    busy = false;
    if (again) { again = false; refresh(); }
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };
  // supabase-js may load deferred; wait briefly for it before turning on realtime push.
  const whenSb = (cb, n = 0) => window.supabase ? cb() : n < 40 && setTimeout(() => whenSb(cb, n + 1), 250);
  refresh().then(() => whenSb(() => {
    if (window.supabase && EVENT_ID) {
      const sb = window.supabase.createClient(CFG.url, CFG.key);
      const f = 'event_id=eq.' + EVENT_ID;
      sb.channel('ev-' + EVENT_ID)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'entries', filter: f }, soon)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'feed', filter: f }, soon)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mulligan_uses', filter: f }, soon)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'teams', filter: f }, soon)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'shots', filter: f }, soon)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'events', filter: 'id=eq.' + EVENT_ID }, soon)
        .subscribe();
    }
  }));
  setInterval(refresh, Math.max(ms, 15000));
  window.addEventListener('online', refresh);
}
function showNoEvent(msg) {
  if (document.getElementById('noEvent')) return;
  const d = document.createElement('div'); d.id = 'noEvent';
  d.style.cssText = 'position:fixed;inset:0;background:#0d1410;color:#eef5ef;display:flex;flex-direction:column;' +
    'align-items:center;justify-content:center;gap:14px;z-index:99;font-family:system-ui;padding:20px;text-align:center';
  d.innerHTML = `<div style="font-size:20px;font-weight:700">${esc(msg)}</div>
    <a href="events.html" style="color:#3ddc84;font-size:18px">Pick an event</a>`;
  document.body.appendChild(d);
}

// ---------- small helpers (same as laptop version) ----------
function toPar(n, thru) { if (!thru) return '–'; if (n === 0) return 'E'; return n > 0 ? '+' + n : String(n); }
function parClass(n, thru) { if (!thru) return ''; return n < 0 ? 'under' : n > 0 ? 'over' : 'even'; }
function rank(rows) {
  const out = rows.map(r => ({ ...r }));
  let pos = 0, prev = null;
  out.forEach((r, i) => {
    const played = r._played ?? r.thru;
    const key = played ? r.toPar : null;
    if (key !== prev) { pos = i + 1; prev = key; }
    r.pos = played ? pos : null;
  });
  const n = {};
  out.forEach(r => { if (r.pos) n[r.pos] = (n[r.pos] || 0) + 1; });
  out.forEach(r => { r.posLabel = r.pos ? (n[r.pos] > 1 ? 'T' : '') + r.pos : '-'; });
  return out;
}
// '13:20' -> '1:20 PM'
function fmtTee(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); if (!m) return '';
  const h = +m[1]; return `${(h + 11) % 12 + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function qs(name, fallback) { const v = new URLSearchParams(location.search).get(name); return v === null ? fallback : v; }

// ---------- hole prizes ----------
const PRIZE_TYPES = { ctp: 'Closest to the pin', ld: 'Longest drive', hio: 'Hole in one', putt: 'Longest putt', custom: 'Custom (name it)' };
const PRIZE_MODES = { '': 'Organizer decides', ydLow: 'Shortest, in yards', ydHigh: 'Longest, in yards', ftLow: 'Closest, in feet', ftHigh: 'Longest, in feet' };
// How a prize is entered from a phone: 'ft-low', 'ft-high', 'yd-high', 'yd-low', 'ace' or '' (organizer decides)
function prizeKind(p) {
  if (!p) return '';
  const t = p.type === 'custom' ? ({ ydLow: 'cyl', ydHigh: 'ld', ftLow: 'ctp', ftHigh: 'putt' }[p.mode] || '') : p.type;
  return { ctp: 'ft-low', putt: 'ft-high', ld: 'yd-high', cyl: 'yd-low', hio: 'ace' }[t] || '';
}
function prizeName(p) { return p.type === 'custom' ? (p.label || 'Hole prize') : PRIZE_TYPES[p.type] || 'Hole prize'; }
