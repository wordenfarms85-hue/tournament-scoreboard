// Weekly league: data loading, handicaps, scoring formats, standings.
const CFG = window.SCOREBOARD_CONFIG;
const TIERS = ['A', 'B', 'C', 'D'];
const LQ = 'leagueQueue';

const LEAGUE = (() => {
  const p = new URLSearchParams(location.search).get('l');
  if (p) localStorage.setItem('leagueSlug', p.trim().toLowerCase());
  return localStorage.getItem('leagueSlug') || '';
})();
function leagueLink(page) { return page + (page.includes('?') ? '&' : '?') + 'l=' + encodeURIComponent(LEAGUE); }
document.addEventListener('DOMContentLoaded', () => {
  if (!LEAGUE) return;
  document.querySelectorAll('a[href]').forEach(a => {
    const h = a.getAttribute('href');
    if (/^league[a-z-]*\.html/.test(h) && !/[?&]l=/.test(h)) a.setAttribute('href', leagueLink(h));
  });
});

// ---------- network ----------
const H = { apikey: CFG.key, Authorization: 'Bearer ' + CFG.key };
async function rest(path) {
  const r = await fetch(CFG.url + '/rest/v1/' + path, { headers: H, cache: 'no-store' });
  if (!r.ok) throw new Error('Server error ' + r.status);
  return r.json();
}
class NetErr extends Error {}
async function rpc(name, args) {
  let r;
  try { r = await fetch(CFG.url + '/rest/v1/rpc/' + name, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(args) }); }
  catch (e) { throw new NetErr('No connection'); }
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j && (j.message || j.hint)) || 'Request failed (' + r.status + ')');
  if (j && j.ok === false) throw new Error(j.error || 'Request failed');
  return j;
}

// ---------- offline queue for scores ----------
const lq = () => { try { return JSON.parse(localStorage.getItem(LQ) || '[]'); } catch (e) { return []; } };
const setLq = q => { localStorage.setItem(LQ, JSON.stringify(q)); badge(); };
let flushing = false;
async function flushScores() {
  if (flushing) return; flushing = true;
  try {
    let q = lq();
    while (q.length) {
      try { await rpc('post_league_score', q[0]); }
      catch (e) {
        if (e instanceof NetErr) break;
        localStorage.setItem('leagueQueueError', e.message);
      }
      q = lq(); q.shift(); setLq(q);
    }
  } finally { flushing = false; }
}
async function postScore(args) {
  try {
    await flushScores();
    if (lq().length) throw new NetErr('queued');
    await rpc('post_league_score', args);
    return { queued: false };
  } catch (e) {
    if (!(e instanceof NetErr)) throw e;
    const q = lq(); q.push(args); setLq(q);
    return { queued: true };
  }
}
window.addEventListener('online', flushScores);
setInterval(flushScores, 10000);
function badge() {
  let el = document.getElementById('queueBadge');
  if (!el) {
    el = document.createElement('div'); el.id = 'queueBadge';
    el.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);color:#2a2000;font-weight:700;' +
      'padding:10px 16px;border-radius:999px;box-shadow:0 4px 18px rgba(0,0,0,.4);z-index:50;font-size:14px;display:none;text-align:center';
    document.body.appendChild(el);
  }
  const n = lq().length, err = localStorage.getItem('leagueQueueError');
  el.style.display = n || err ? '' : 'none';
  el.style.background = n ? '#ffd24a' : '#ff6b6b';
  el.textContent = n ? `${n} score${n > 1 ? 's' : ''} waiting for signal – will send automatically` : err ? `Not saved – ${err} (tap to dismiss)` : '';
  el.onclick = () => { localStorage.removeItem('leagueQueueError'); badge(); };
  document.body.style.paddingBottom = n || err ? '80px' : '';
}
document.addEventListener('DOMContentLoaded', () => { badge(); flushScores(); });

// ---------- load ----------
let LEAGUE_ID = null;
async function loadLeague() {
  if (!LEAGUE) throw new Error('No league picked');
  const ls = await rest('leagues?slug=eq.' + encodeURIComponent(LEAGUE) + '&select=*');
  if (!ls.length) throw new Error('League not found – check the league code');
  const L = ls[0]; LEAGUE_ID = L.id; const f = 'league_id=eq.' + L.id;
  const [teams, players, weeks, matchups, subs, scores] = await Promise.all([
    rest('league_teams?' + f + '&select=*'),
    rest('league_players?' + f + '&select=*'),
    rest('league_weeks?' + f + '&select=*&order=num'),
    rest('league_matchups?' + f + '&select=*'),
    rest('league_subs?' + f + '&select=*'),
    rest('league_scores?' + f + '&select=week_id,player_id,hole,strokes'),
  ]);
  const raw = { L, teams, players, weeks, matchups, subs, scores };
  const m = computeLeague(raw);
  m.course = typeof courseInfo === 'function' ? await courseInfo((L.settings || {}).course) : null;
  m.version = hash(JSON.stringify([raw, lq()]));
  return m;
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h; }

// ---------- the scoring engine ----------
const DEFAULTS = {
  pars: [4, 4, 3, 5, 4, 4, 3, 4, 5, 4, 3, 4, 5, 4, 4, 3, 4, 5],
  si: [7, 15, 3, 1, 11, 13, 17, 5, 9, 8, 16, 4, 2, 12, 14, 18, 6, 10],
  format: 'match', points: { hole: 1, overall: 1, team: 2, win: 2, tie: 1 },
  hcp: { pct: 90, rounds: 5, minRounds: 3, max: 18 }, nineMode: 'alternate', skins: false, skinValue: 5,
};
// Strokes a player gets on a hole: handicap spread over the 9 holes, hardest first.
function strokesOn(hcp, rank) {
  const s = Math.max(0, Math.round(hcp));
  return Math.floor(s / 9) + (rank <= s % 9 ? 1 : 0);
}

function computeLeague({ L, teams, players, weeks, matchups, subs, scores }) {
  const S = { ...DEFAULTS, ...(L.settings || {}) };
  S.points = { ...DEFAULTS.points, ...(S.points || {}) };
  S.hcp = { ...DEFAULTS.hcp, ...(S.hcp || {}) };

  teams.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  const teamById = Object.fromEntries(teams.map(t => [t.id, { ...t, players: {} }]));
  const playerById = {};
  for (const p of players) {
    const pl = { ...p, startHcp: +p.start_hcp, override: p.hcp_override === null ? null : +p.hcp_override };
    playerById[p.id] = pl;
    if (teamById[p.team_id]) teamById[p.team_id].players[p.tier] = pl;
  }

  // week info: which 9 holes, their pars, and stroke ranking 1-9 within the nine
  const W = weeks.map(w => {
    const off = w.nine === 'back' ? 9 : 0;
    const holes = Array.from({ length: 9 }, (_, i) => off + i + 1);
    const pars = holes.map(h => S.pars[h - 1]);
    const order = holes.map((h, i) => [S.si[h - 1], i]).sort((a, b) => a[0] - b[0]);
    const rank = Array(9); order.forEach(([, i], r) => rank[i] = r + 1);
    return { ...w, holes, pars, rank, par: pars.reduce((a, b) => a + b, 0), matchups: [] };
  });
  const weekById = Object.fromEntries(W.map(w => [w.id, w]));

  // scores[week][player] = [9 strokes or null] (local queued entries layered on top)
  const sc = {};
  const put = (wk, pid, hole, s) => { const a = ((sc[wk] ||= {})[pid] ||= Array(9).fill(null)); a[hole - 1] = s || null; };
  for (const x of scores) put(x.week_id, x.player_id, x.hole, x.strokes);
  for (const q of lq()) if (q.p_slug === LEAGUE) put(q.p_week, q.p_player, q.p_hole, q.p_strokes);
  const subOf = {};
  for (const s of subs) (subOf[s.week_id] ||= {})[s.player_id] = { name: s.sub_name, hcp: +s.sub_hcp };

  // ----- handicaps: start value, then tracked from finished weeks -----
  const roundsOf = {};   // player -> [{num, gross, diff}]
  for (const w of W) {
    if (w.status !== 'final') continue;
    for (const [pid, arr] of Object.entries(sc[w.id] || {})) {
      if (subOf[w.id] && subOf[w.id][pid]) continue;        // a sub's round isn't the player's
      if (arr.some(v => !v)) continue;
      const gross = arr.reduce((a, b) => a + b, 0);
      (roundsOf[pid] ||= []).push({ num: w.num, gross, diff: gross - w.par });
    }
  }
  function hcpFor(pid, weekNum) {
    const p = playerById[pid];
    if (!p) return 0;
    if (p.override !== null) return p.override;
    const rs = (roundsOf[pid] || []).filter(r => r.num < weekNum).sort((a, b) => a.num - b.num);
    if (rs.length < S.hcp.minRounds) return p.startHcp;
    const last = rs.slice(-S.hcp.rounds);
    const avg = last.reduce((a, r) => a + r.diff, 0) / last.length;
    return Math.min(S.hcp.max, Math.max(0, Math.round(avg * S.hcp.pct / 10) / 10));
  }

  // ----- one tier's head-to-head -----
  function side(w, team, tier) {
    const p = team && team.players[tier];
    if (!p) return null;
    const sub = subOf[w.id] && subOf[w.id][p.id];
    const hcp = sub ? sub.hcp : hcpFor(p.id, w.num);
    const g = (sc[w.id] && sc[w.id][p.id]) || Array(9).fill(null);
    const played = g.filter(Boolean).length;
    const gross = g.reduce((a, b) => a + (b || 0), 0);
    const net = g.map((s, i) => s ? s - strokesOn(hcp, w.rank[i]) : null);
    const stab = g.map((s, i) => s ? Math.max(0, 2 + w.pars[i] - (s - strokesOn(hcp, w.rank[i]))) : 0);
    return { pid: p.id, tier, name: sub ? sub.name : p.name, isSub: !!sub, regular: p.name, hcp, strokes: g,
      played, gross, netTotal: gross - (played === 9 ? Math.round(hcp) : 0), net, stab: stab.reduce((a, b) => a + b, 0),
      done: played === 9, pts: 0, holesWon: 0, holesLost: 0 };
  }
  function playTier(w, a, b) {
    const P = S.points, fin = w.status === 'final';
    if (!a || !b) return;
    if (S.format === 'stableford') { a.pts = a.stab; b.pts = b.stab; return; }
    // forfeit: a no-show on a closed week gives the other side the full tier points
    if (fin && (!a.played || !b.played) && (a.played || b.played)) {
      const max = S.format === 'match' ? 9 * P.hole + P.overall : P.win;
      if (a.played) a.pts = max; else b.pts = max;
      a.note = b.note = 'forfeit'; return;
    }
    if (S.format === 'match') {
      const diff = Math.abs(Math.round(a.hcp) - Math.round(b.hcp));
      const getter = Math.round(a.hcp) > Math.round(b.hcp) ? a : b;
      let ta = 0, tb = 0, both = 0;
      for (let i = 0; i < 9; i++) {
        if (!a.strokes[i] || !b.strokes[i]) continue;
        both++;
        let na = a.strokes[i], nb = b.strokes[i];
        if (getter === a) na -= strokesOn(diff, w.rank[i]); else nb -= strokesOn(diff, w.rank[i]);
        ta += na; tb += nb;
        if (na < nb) { a.pts += P.hole; a.holesWon++; b.holesLost++; }
        else if (nb < na) { b.pts += P.hole; b.holesWon++; a.holesLost++; }
        else { a.pts += P.hole / 2; b.pts += P.hole / 2; }
      }
      a.matchStrokes = getter === a ? diff : 0; b.matchStrokes = getter === b ? diff : 0;
      if (both === 9) {
        if (ta < tb) a.pts += P.overall; else if (tb < ta) b.pts += P.overall;
        else { a.pts += P.overall / 2; b.pts += P.overall / 2; }
      }
    } else if (a.done && b.done) {   // net stroke play
      if (a.netTotal < b.netTotal) a.pts = P.win; else if (b.netTotal < a.netTotal) b.pts = P.win;
      else { a.pts = P.tie; b.pts = P.tie; }
    }
  }

  // ----- weeks -----
  const standings = Object.fromEntries(teams.map(t => [t.id, { id: t.id, name: t.name, pts: 0, live: 0, wins: 0, losses: 0, ties: 0, weeks: 0 }]));
  const playerPts = {};
  for (const m of matchups) {
    const w = weekById[m.week_id]; if (!w) continue;
    const t1 = teamById[m.team1], t2 = m.team2 ? teamById[m.team2] : null;
    const rows = TIERS.map(tier => {
      const a = side(w, t1, tier), b = side(w, t2, tier);
      playTier(w, a, b);
      return { tier, a, b };
    });
    const sum = k => rows.reduce((s, r) => s + ((r[k] && r[k].pts) || 0), 0);
    let p1 = sum('a'), p2 = sum('b');
    // team bonus once everyone's in (or the week is closed)
    const sideList = k => rows.map(r => r[k]).filter(Boolean);
    const allDone = t2 && [...sideList('a'), ...sideList('b')].every(s => s.done);
    let bonus = null;
    if (t2 && (allDone || w.status === 'final')) {
      const tot = k => sideList(k).filter(s => s.done).reduce((a, s) => a + (S.format === 'stableford' ? s.stab : s.netTotal), 0);
      const x = tot('a'), y = tot('b');
      const better = S.format === 'stableford' ? (x > y ? 1 : y > x ? 2 : 0) : (x < y ? 1 : y < x ? 2 : 0);
      if (better === 1) p1 += S.points.team; else if (better === 2) p2 += S.points.team;
      else { p1 += S.points.team / 2; p2 += S.points.team / 2; }
      bonus = { t1: x, t2: y, winner: better };
    }
    const mu = { id: m.id, week: w, t1, t2, rows, p1, p2, bonus,
      done: !!t2 && (allDone || w.status === 'final'), started: rows.some(r => (r.a && r.a.played) || (r.b && r.b.played)) };
    w.matchups.push(mu);
    if (t2) {
      const key = w.status === 'final' ? 'pts' : 'live';
      standings[t1.id][key] += p1; standings[t2.id][key] += p2;
      if (w.status === 'final') {
        standings[t1.id].weeks++; standings[t2.id].weeks++;
        if (p1 > p2) { standings[t1.id].wins++; standings[t2.id].losses++; }
        else if (p2 > p1) { standings[t2.id].wins++; standings[t1.id].losses++; }
        else { standings[t1.id].ties++; standings[t2.id].ties++; }
        for (const r of rows) for (const s of [r.a, r.b]) if (s && !s.isSub) playerPts[s.pid] = (playerPts[s.pid] || 0) + s.pts;
      }
    }
  }
  W.forEach(w => w.matchups.sort((x, y) => (x.t1 ? x.t1.sort : 0) - (y.t1 ? y.t1.sort : 0)));

  // ----- weekly net skins (everyone in the league) -----
  for (const w of W) {
    if (!S.skins) { w.skins = null; continue; }
    const field = [];
    for (const mu of w.matchups) for (const r of mu.rows) for (const s of [r.a, r.b]) if (s && s.played) field.push(s);
    w.skins = w.holes.map((h, i) => {
      const posted = field.filter(s => s.strokes[i]);
      if (!posted.length || (w.status !== 'final' && posted.length < field.length)) return { hole: h, status: 'open' };
      const nets = posted.map(s => [s, s.strokes[i] - strokesOn(s.hcp, w.rank[i])]);
      const best = Math.min(...nets.map(n => n[1]));
      const win = nets.filter(n => n[1] === best);
      return win.length === 1 ? { hole: h, status: 'won', name: win[0][0].name, net: best } : { hole: h, status: 'tied' };
    });
  }

  const current = W.find(w => w.status === 'open') || W[W.length - 1] || null;
  const nextNum = current ? current.num : 1;
  const playerList = players.map(p => {
    const rs = roundsOf[p.id] || [];
    return { id: p.id, name: p.name, tier: p.tier, team: teamById[p.team_id] ? teamById[p.team_id].name : '',
      teamSort: teamById[p.team_id] ? teamById[p.team_id].sort : 0,
      startHcp: +p.start_hcp, hcp: hcpFor(p.id, nextNum), override: p.hcp_override !== null,
      rounds: rs.length, avg: rs.length ? rs.reduce((a, r) => a + r.gross, 0) / rs.length : null,
      best: rs.length ? Math.min(...rs.map(r => r.gross)) : null, pts: playerPts[p.id] || 0 };
  }).sort((a, b) => a.tier.localeCompare(b.tier) || b.pts - a.pts || a.name.localeCompare(b.name));
  const table = Object.values(standings).sort((a, b) => b.pts - a.pts || b.wins - a.wins || a.name.localeCompare(b.name));

  return { league: L, S, teams: teams.map(t => teamById[t.id]), teamById, playerById, weeks: W, weekById,
    current, standings: table, players: playerList, scores: sc, subs: subOf, hcpFor };
}

// ---------- live refresh ----------
function watchLeague(onModel) {
  let last = null, timer = null, busy = false, again = false;
  async function refresh() {
    if (busy) { again = true; return; } busy = true;
    try {
      const m = await loadLeague();
      if (m.version !== last) { last = m.version; onModel(m); }
      document.body.classList.remove('offline');
    } catch (e) {
      if (/not found|No league/.test(e.message)) noLeague(e.message); else document.body.classList.add('offline');
    }
    busy = false; if (again) { again = false; refresh(); }
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(refresh, 300); };
  refresh().then(() => {
    if (window.supabase && LEAGUE_ID) {
      const sb = window.supabase.createClient(CFG.url, CFG.key), f = 'league_id=eq.' + LEAGUE_ID;
      let ch = sb.channel('lg-' + LEAGUE_ID);
      for (const t of ['league_scores', 'league_weeks', 'league_subs', 'league_players', 'league_teams', 'league_matchups'])
        ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: f }, soon);
      ch.on('postgres_changes', { event: '*', schema: 'public', table: 'leagues', filter: 'id=eq.' + LEAGUE_ID }, soon).subscribe();
    }
  });
  setInterval(refresh, 20000);
  window.addEventListener('online', refresh);
  return refresh;
}
function noLeague(msg) {
  if (document.getElementById('noLeague')) return;
  const d = document.createElement('div'); d.id = 'noLeague';
  d.style.cssText = 'position:fixed;inset:0;background:#0d1410;color:#eef5ef;display:flex;flex-direction:column;align-items:center;' +
    'justify-content:center;gap:14px;z-index:99;font-family:system-ui;padding:20px;text-align:center';
  d.innerHTML = `<div style="font-size:20px;font-weight:700">${esc(msg)}</div><a href="league.html?pick=1" style="color:#3ddc84;font-size:18px">Pick a league</a>`;
  document.body.appendChild(d);
}

// ---------- formatting ----------
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtPts(n) { return Number.isInteger(n) ? String(n) : n.toFixed(1); }
function fmtHcp(n) { return (Math.round(n * 10) / 10).toFixed(1); }
function fmtDate(d) { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString([], { month: 'short', day: 'numeric' }); }
const FORMAT_NAMES = { match: 'Match play points', stroke: 'Net stroke play', stableford: 'Stableford points' };

// Which tiers play together: AB/CD (default), AC/BD or AD/BC
function leagueGroups(S) {
  const p = ((S && S.start) || {}).pairs || 'ab';
  return p === 'ac' ? [['A', 'C'], ['B', 'D']] : p === 'ad' ? [['A', 'D'], ['B', 'C']] : [['A', 'B'], ['C', 'D']];
}
// Shotgun starts for league nights. Each matchup is two foursomes (A & B players, C & D players), or one group if set.
// Holes of that week's nine fill in order; holes picked for a second tee box take an A box and a B box.
// Returns { '<matchupId>:ab': '4A', '<matchupId>:cd': '5', '<matchupId>:all': '2' }
function leagueStarts(w, S) {
  const st = (S && S.start) || {};
  if (st.type !== 'shotgun' || !w) return {};
  const per = Math.max(1, +st.perBox || 1), pars = (S && S.pars) || [], pick = st.second || '';
  const off = w.nine === 'back' ? 9 : 0, holes = Array.from({ length: 9 }, (_, i) => i + 1 + off);
  const dbl = h => pick === 'all' || (pick === '5' && pars[h - 1] >= 5) || (pick === '3' && pars[h - 1] === 3) || (pick === '45' && pars[h - 1] >= 4);
  const slots = holes.flatMap(h => Array(per * (pick && dbl(h) ? 2 : 1)).fill(h));
  const keys = [];
  (w.matchups || []).filter(m => m.t2 || m.team2).forEach(m => { if (st.foursomes === 1) keys.push(m.id + ':all'); else keys.push(m.id + ':ab', m.id + ':cd'); });
  const hole = keys.map((k, i) => slots[i] || null), count = {}, seen = {}, out = {};
  hole.forEach(h => { if (h) count[h] = (count[h] || 0) + 1; });
  keys.forEach((k, i) => { const h = hole[i]; if (!h) { out[k] = '?'; return; } seen[h] = (seen[h] || 0) + 1;
    out[k] = count[h] > per ? h + 'ABCD'[Math.floor((seen[h] - 1) / per)] : String(h); });
  out._short = keys.length > slots.length;
  return out;
}
