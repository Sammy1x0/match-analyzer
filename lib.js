// Shared data layer: feed access, per-game player records, and player-availability maths.
// Used by the server (live matches) and by the backtest/tuning scripts (past matches).
const fs = require('fs');
const path = require('path');

const ESPN = 'https://site.api.espn.com/apis';
const CACHE = path.join(__dirname, '.cache');
fs.mkdirSync(CACHE, { recursive: true });

async function get(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(ESPN + url, { signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); }
  }
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}
const collect = (node, out = []) => { if (node?.standings?.entries) out.push(...node.standings.entries); (node?.children || []).forEach(c => collect(c, out)); return out; };
const scoreOf = c => { const s = c.score; const v = s && typeof s === 'object' ? s.value : Number(s); return Number.isFinite(v) ? v : null; };
const amToDec = am => (Number.isFinite(am) && am !== 0 ? (am > 0 ? 1 + am / 100 : 1 + 100 / -am) : null);
const num = v => { const n = typeof v === 'string' ? parseFloat(v) : v; return Number.isFinite(n) ? n : null; };
const mmss = s => { const [m, sec] = String(s || '').split(':').map(Number); return Number.isFinite(m) ? m + (Number.isFinite(sec) ? sec / 60 : 0) : 0; };

// How many past games define a team's "usual" line-up, and the fewest needed to say anything.
const WINDOW = { basketball: 15, hockey: 15, soccer: 10, football: 6 };
const MIN_WINDOW = { basketball: 4, hockey: 4, soccer: 4, football: 3 };

// ---------- Completed games of a season ----------
// which: 'cur' (this season, always refetched) or 'prev' (last season, cached on disk)
async function loadGames(key, sport, which = 'cur') {
  const file = path.join(CACHE, `gamesid-${key}-${which}.json`);
  if (which === 'prev' && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const st = await get(`/v2/sports/${sport}/${key}/standings`);
  const ids = [...new Set(collect(st).map(e => e.team?.id).filter(Boolean))];
  const base = id => `/site/v2/sports/${sport}/${key}/teams/${id}/schedule`;
  const curYear = (await get(base(ids[0]))).season.year;
  const qs = [which === 'prev' ? `season=${curYear - 1}` : '', sport === 'soccer' ? '' : 'seasontype=2'].filter(Boolean).join('&');
  const games = new Map();
  await pool(ids, 6, async id => {
    const sc = await get(base(id) + (qs ? '?' + qs : ''));
    for (const ev of sc.events || []) {
      const c = ev.competitions?.[0];
      if (!c?.status?.type?.completed || c.neutralSite || games.has(ev.id)) continue;
      const h = c.competitors.find(x => x.homeAway === 'home'), a = c.competitors.find(x => x.homeAway === 'away');
      const hs = h && scoreOf(h), as = a && scoreOf(a);
      if (hs == null || as == null) continue;
      games.set(ev.id, { id: ev.id, date: ev.date, home: h.team.id, away: a.team.id, hs, as });
    }
  });
  const out = [...games.values()].sort((x, y) => new Date(x.date) - new Date(y.date));
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// ---------- One game's summary -> bookmaker lines + who played ----------
function extractOdds(sum) {
  const pc = (sum.pickcenter || [])[0];
  if (!pc) return null;
  return {
    provider: pc.provider?.name || null,
    h: amToDec(num(pc.homeTeamOdds?.moneyLine)), a: amToDec(num(pc.awayTeamOdds?.moneyLine)), d: amToDec(num(pc.drawOdds?.moneyLine)),
    total: num(pc.overUnder), ov: amToDec(num(pc.overOdds)), un: amToDec(num(pc.underOdds)),
    spread: num(pc.spread), sp_h: amToDec(num(pc.homeTeamOdds?.spreadOdds)), sp_a: amToDec(num(pc.awayTeamOdds?.spreadOdds)),
  };
}

// Per team: players [{id, n, pos, w, prod}] where w = playing-time weight in this game and
// prod = box-score production. Hockey also gets goalies [{id, n, toi, sa, sv}].
function extractPlayers(sport, sum) {
  const out = {};
  if (sport === 'soccer') {
    for (const r of sum.rosters || []) {
      if (!r.team?.id || !Array.isArray(r.roster) || !r.roster.length) continue;
      const stat = (e, names) => { const s = (e.stats || []).find(x => names.includes(x.name)); return s ? num(s.value) || 0 : 0; };
      out[r.team.id] = { players: r.roster.filter(e => e.athlete?.id).map(e => ({
        id: e.athlete.id, n: e.athlete.displayName, pos: e.position?.abbreviation || '',
        w: e.starter ? 1 : 0.3, // in the XI, or only on the bench
        prod: stat(e, ['totalGoals', 'goals']) + stat(e, ['goalAssists', 'assists']),
      })) };
    }
    return out;
  }
  for (const t of sum.boxscore?.players || []) {
    if (!t.team?.id) continue;
    const team = { players: [] };
    for (const g of t.statistics || []) {
      const L = g.labels || g.names || [];
      const ix = name => L.indexOf(name);
      const val = (a, name) => { const i = ix(name); return i >= 0 ? num(a.stats?.[i]) || 0 : 0; };
      for (const a of g.athletes || []) {
        if (!a.athlete?.id || a.didNotPlay || !a.stats?.length) continue;
        const base = { id: a.athlete.id, n: a.athlete.displayName, pos: a.athlete.position?.abbreviation || '' };
        if (sport === 'basketball') {
          const w = val(a, 'MIN'); if (w <= 0) continue;
          const tpm = num(String(a.stats[ix('3PT')] || '').split('-')[0]) || 0;
          team.players.push({ ...base, w, prod: Math.max(0, val(a, 'PTS') + 0.7 * val(a, 'REB') + 0.7 * val(a, 'AST') + val(a, 'STL') + val(a, 'BLK') - val(a, 'TO')), pts: val(a, 'PTS'), reb: val(a, 'REB'), ast: val(a, 'AST'), tpm });
        } else if (sport === 'hockey') {
          if (g.name === 'goalies') { const toi = mmss(a.stats[ix('TOI')]); if (toi > 0) (team.goalies ||= []).push({ id: base.id, n: base.n, toi, sa: val(a, 'SA'), sv: val(a, 'SV') }); }
          else { const w = mmss(a.stats[ix('TOI')]); if (w > 0) team.players.push({ ...base, w, prod: val(a, 'G') + val(a, 'A') }); }
        } else if (sport === 'football' && g.name === 'passing') {
          const att = num(String(a.stats[ix('C/ATT')] || '').split('/')[1]) || 0;
          if (att > 0) team.players.push({ ...base, pos: 'QB', w: att, prod: 0 });
        }
      }
    }
    if (sport === 'football') { team.players.sort((x, y) => y.w - x.w); team.players = team.players.slice(0, 1); } // the quarterback who took most of the throws
    if (team.players.length) out[t.team.id] = team;
  }
  return out;
}

// Players plus, per team: ts = team stats (soccer corners and cards), per = points by period.
function extractBox(sport, sum) {
  const out = extractPlayers(sport, sum);
  const ensure = id => (out[id] ||= { players: [] });
  if (sport === 'soccer') for (const t of sum.boxscore?.teams || []) {
    if (!t.team?.id || !t.statistics?.length) continue;
    const st = n => { const s = t.statistics.find(x => x.name === n); return s ? num(s.displayValue) : null; };
    if (st('wonCorners') !== null) ensure(t.team.id).ts = { co: st('wonCorners'), yc: st('yellowCards') || 0, rc: st('redCards') || 0 };
  }
  for (const c of sum.header?.competitions?.[0]?.competitors || []) {
    const per = (c.linescores || []).map(l => num(l.displayValue)).filter(v => v !== null);
    if (c.id && per.length) ensure(c.id).per = per;
  }
  return out;
}

// Cached on disk for finished games. Returns null if the feed could not be reached.
async function summaryData(key, sport, id) {
  const file = path.join(CACHE, `sum-${key}-${id}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  let sum;
  try { sum = await get(`/site/v2/sports/${sport}/${key}/summary?event=${id}`); } catch { return null; }
  const out = { odds: extractOdds(sum), box: extractBox(sport, sum) };
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// ---------- A team's usual line-up, from its recent games ----------
// boxes: that team's entries from extractBox, oldest first. Returns null if too few games.
function profile(sport, boxes) {
  const recent = boxes.filter(Boolean).slice(-WINDOW[sport]);
  if (recent.length < MIN_WINDOW[sport]) return null;
  const by = new Map();
  for (const b of recent) for (const p of b.players) {
    const e = by.get(p.id) || { id: p.id, name: p.n, pos: p.pos, w: 0, prod: 0, games: 0 };
    e.w += p.w; e.prod += p.prod; e.games++; e.name = p.n; if (p.pos) e.pos = p.pos;
    by.set(p.id, e);
  }
  const all = [...by.values()];
  const W = all.reduce((s, p) => s + p.w, 0), P = all.reduce((s, p) => s + p.prod, 0);
  if (!W) return null;
  // Importance = share of the team's usual output this player accounts for (half playing time, half production).
  for (const p of all) p.importance = P > 0 ? 0.5 * p.w / W + 0.5 * p.prod / P : p.w / W;
  const players = all.filter(p => p.importance >= 0.015).sort((a, b) => b.importance - a.importance)
    .map(p => ({ id: p.id, name: p.name, pos: p.pos, importance: p.importance, games: p.games }));
  const prof = { n: recent.length, players };
  if (sport === 'hockey') {
    const gs = new Map();
    for (const b of recent) for (const g of b.goalies || []) { const e = gs.get(g.id) || { id: g.id, name: g.n, toi: 0, sa: 0, sv: 0 }; e.toi += g.toi; e.sa += g.sa; e.sv += g.sv; gs.set(g.id, e); }
    const list = [...gs.values()].sort((a, b) => b.toi - a.toi);
    const SA = list.reduce((s, g) => s + g.sa, 0), SV = list.reduce((s, g) => s + g.sv, 0);
    // Save rates pulled toward a typical .900 so a hot or cold fortnight doesn't dominate.
    const PRIOR = 300, LG = 0.9;
    prof.teamSv = (SV + PRIOR * LG) / (SA + PRIOR);
    prof.goalies = list.map(g => ({ id: g.id, name: g.name, share: g.toi / (list.reduce((s, x) => s + x.toi, 0) || 1), sv: (g.sv + PRIOR * LG) / (g.sa + PRIOR), shots: g.sa }));
  }
  return prof;
}

const { missingShare, goalieFactor } = require('./model');
// Who actually played in a finished game, as an availability map (used by the backtest).
function availFromBox(sport, box) {
  const a = {};
  for (const p of box?.players || []) a[p.id] = sport === 'soccer' ? p.w : 1;
  return a;
}
const startingGoalie = box => (box?.goalies || []).slice().sort((x, y) => y.toi - x.toi)[0]?.id || null;

// ---------- Corners / cards inputs, player stat lines ----------
// boxes: a team's past entries, each with .opp = the opponent's entry from the same game.
function countInputs(boxes, fn) {
  const o = { f: 0, a: 0, n: 0 };
  for (const b of boxes) if (b?.ts && b.opp?.ts) { o.f += fn(b.ts); o.a += fn(b.opp.ts); o.n++; }
  return o;
}
const cornersOf = ts => ts.co, cardsOf = ts => ts.yc + ts.rc;

// Basketball: recent per-game stat lines for the main rotation players.
function playerStats(sport, boxes) {
  if (sport !== 'basketball') return [];
  const by = new Map();
  for (const b of boxes.filter(Boolean).slice(-WINDOW[sport])) for (const p of b.players) {
    if (p.pts === undefined) continue;
    const e = by.get(p.id) || { id: p.id, name: p.n, pos: p.pos, min: 0, log: [] };
    e.min += p.w; e.log.push(p); by.set(p.id, e);
  }
  const out = [];
  for (const e of by.values()) {
    if (e.log.length < 5) continue;
    const stats = {};
    for (const k of ['pts', 'reb', 'ast', 'tpm']) {
      const v = e.log.map(x => x[k]), n = v.length, mean = v.reduce((a, b) => a + b, 0) / n;
      stats[k] = { n, mean, vr: v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) };
    }
    out.push({ id: e.id, name: e.name, pos: e.pos, mpg: e.min / e.log.length, stats });
  }
  return out.sort((a, b) => b.mpg - a.mpg).slice(0, 8);
}

// ---------- Walk-forward snapshots: what was known before each game ----------
// Returns [{g, home, away, avg, odds, avail, counts, props, box}] for games where both teams
// have enough history. box = what actually happened (for settling), everything else = known beforehand.
async function snapshots(key, sport, cfg, which = 'cur', log = () => {}) {
  const games = await loadGames(key, sport, which);
  log(`${key} ${which}: ${games.length} games, loading player records…`);
  const sums = await pool(games, 6, g => summaryData(key, sport, g.id));
  const hist = new Map(), boxes = new Map(), last = new Map(); let goals = 0, tg = 0; const out = [];
  const lg = { co: 0, cd: 0, n: 0 };
  const sum = (a, k) => a.reduce((s, x) => s + x[k], 0);
  const mk = (h, name) => { const r = h.slice(-cfg.recentN); return { name, gp: h.length, pf: sum(h, 'gf'), pa: sum(h, 'ga'), recent: { n: r.length, gf: sum(r, 'gf'), ga: sum(r, 'ga') } }; };
  games.forEach((g, i) => {
    const s = sums[i], hh = hist.get(g.home) || [], ah = hist.get(g.away) || [];
    const hb = boxes.get(g.home) || [], ab = boxes.get(g.away) || [];
    const bH = s?.box?.[g.home], bA = s?.box?.[g.away], t = new Date(g.date).getTime();
    if (hh.length >= cfg.minGames && ah.length >= cfg.minGames) {
      const side = (prior, box, id) => {
        const prof = profile(sport, prior);
        if (!prof || !box?.players?.length) return null;
        return { missing: missingShare(prof, availFromBox(sport, box), 0), goalieFactor: goalieFactor(prof, startingGoalie(box)), b2b: t - (last.get(id) || 0) < 1.5 * 86400000 ? 1 : 0 };
      };
      const H = side(hb, bH, g.home), A = side(ab, bA, g.away);
      const snap = { g, home: mk(hh, 'Home'), away: mk(ah, 'Away'), avg: goals / tg, odds: s?.odds || null, avail: H && A ? { home: H, away: A } : null, box: bH && bA ? { home: bH, away: bA } : null };
      if (sport === 'soccer' && lg.n >= 20) {
        const c = fn => ({ home: countInputs(hb, fn), away: countInputs(ab, fn) });
        const co = c(cornersOf), cd = c(cardsOf);
        if (co.home.n >= 4 && co.away.n >= 4) snap.counts = { corners: { ...co, avg: lg.co / lg.n }, cards: { ...cd, avg: lg.cd / lg.n } };
      }
      if (sport === 'basketball') snap.props = { home: playerStats(sport, hb), away: playerStats(sport, ab) };
      out.push(snap);
    }
    hist.set(g.home, [...hh, { gf: g.hs, ga: g.as }]); hist.set(g.away, [...ah, { gf: g.as, ga: g.hs }]);
    last.set(g.home, t); last.set(g.away, t);
    if (bH) boxes.set(g.home, [...hb, { ...bH, opp: bA ? { ts: bA.ts, per: bA.per } : null }]);
    if (bA) boxes.set(g.away, [...ab, { ...bA, opp: bH ? { ts: bH.ts, per: bH.per } : null }]);
    if (bH?.ts && bA?.ts) { lg.co += bH.ts.co + bA.ts.co; lg.cd += cardsOf(bH.ts) + cardsOf(bA.ts); lg.n += 2; }
    goals += g.hs + g.as; tg += 2;
  });
  return out;
}

// Did a market outcome win? true / false, or null for a push or when it can't be settled.
// m = model output for that game, snap = the snapshot (with snap.box = what happened).
function settle(k, m, snap, cfg) {
  const { g, box } = snap, hs = g.hs, as = g.as, mar = hs - as, tot = hs + as;
  const line = lk => Object.values(m.groups).find(x => x.lineKey === lk)?.line;
  const ou = (val, ln, over) => (val == null || ln == null || val === ln ? null : over ? val > ln : val < ln);
  const three = (a, b, side) => (a == null || b == null ? null : side === 'h' ? a > b : side === 'a' ? a < b : a === b);
  const two = (a, b, side) => (a == null || b == null || a === b ? null : side === 'h' ? a > b : a < b);
  const per = (b, n) => (b?.per && b.per.length >= n ? b.per.slice(0, n).reduce((x, y) => x + y, 0) : null);
  const H = box?.home, A = box?.away;
  let x;
  if (k === 'h' || k === 'a') return cfg.draw || mar !== 0 ? (k === 'h' ? mar > 0 : mar < 0) : null;
  if (k === 'd') return mar === 0;
  if (k === 'dc1x') return mar >= 0; if (k === 'dcx2') return mar <= 0; if (k === 'dc12') return mar !== 0;
  if (k === 'dnb_h' || k === 'dnb_a') return mar === 0 ? null : (k === 'dnb_h') === (mar > 0);
  if ((x = /^r_([hda])$/.exec(k))) return three(per(H, 3), per(A, 3), x[1]);
  if (k === 'pl_h_m' || k === 'hc_h_m') return mar >= 2; if (k === 'pl_a_p' || k === 'hc_a_p') return mar < 2;
  if (k === 'pl_a_m' || k === 'hc_a_m') return mar <= -2; if (k === 'pl_h_p' || k === 'hc_h_p') return mar > -2;
  if (k === 'ov' || k === 'un') return ou(tot, line('total'), k === 'ov');
  if (k === 'btts_y') return hs > 0 && as > 0; if (k === 'btts_n') return !(hs > 0 && as > 0);
  if (k === 'cs_other') return !m.markets.some(q => q.key === `cs_${hs}_${as}`);
  if ((x = /^cs_(\d+)_(\d+)$/.exec(k))) return +x[1] === hs && +x[2] === as;
  if (k === 'wtn_h') return mar > 0 && as === 0; if (k === 'wtn_a') return mar < 0 && hs === 0;
  if (k === 'odd') return tot % 2 === 1; if (k === 'even') return tot % 2 === 0;
  if ((x = /^tt_([ha])_(ov|un)$/.exec(k))) return ou(x[1] === 'h' ? hs : as, line(`tt_${x[1]}`), x[2] === 'ov');
  if ((x = /^p1_([hda])$/.exec(k))) return three(per(H, 1), per(A, 1), x[1]);
  if (k === 'p1_ov' || k === 'p1_un') return per(H, 1) == null || per(A, 1) == null ? null : ou(per(H, 1) + per(A, 1), line('p1_total'), k === 'p1_ov');
  if ((x = /^(co|cd)_(ov|un)$/.exec(k))) { if (!H?.ts || !A?.ts) return null; const f = x[1] === 'co' ? cornersOf : cardsOf; return ou(f(H.ts) + f(A.ts), line(x[1]), x[2] === 'ov'); }
  if ((x = /^(co|cd)_([hda])$/.exec(k))) { if (!H?.ts || !A?.ts) return null; const f = x[1] === 'co' ? cornersOf : cardsOf; return three(f(H.ts), f(A.ts), x[2]); }
  if ((x = /^(co|cd)_([ha])_(ov|un)$/.exec(k))) { const b = x[2] === 'h' ? H : A; if (!b?.ts) return null; return ou((x[1] === 'co' ? cornersOf : cardsOf)(b.ts), line(`${x[1]}_${x[2]}`), x[3] === 'ov'); }
  if (k === 'sp_h' || k === 'sp_a') { const v = mar + line('spread'); return v === 0 ? null : (k === 'sp_h') === (v > 0); }
  if ((x = /^asp_([ha])_(-?[\d.]+)$/.exec(k))) { const v = mar + +x[2]; return v === 0 ? null : (x[1] === 'h') === (v > 0); }
  if ((x = /^a(ov|un)_(-?[\d.]+)$/.exec(k))) return ou(tot, +x[2], x[1] === 'ov');
  if ((x = /^(h1|q1)_([ha])$/.exec(k))) { const n = x[1] === 'h1' ? 2 : 1; return two(per(H, n), per(A, n), x[2]); }
  if ((x = /^(h1|q1)sp_([ha])$/.exec(k))) { const n = x[1] === 'h1' ? 2 : 1, a = per(H, n), b = per(A, n); if (a == null || b == null) return null; const v = a - b + line(`${x[1]}_spread`); return v === 0 ? null : (x[2] === 'h') === (v > 0); }
  if ((x = /^(h1|q1)_(ov|un)$/.exec(k))) { const n = x[1] === 'h1' ? 2 : 1, a = per(H, n), b = per(A, n); return a == null || b == null ? null : ou(a + b, line(`${x[1]}_total`), x[2] === 'ov'); }
  if ((x = /^wm_([ha])_(\d+)$/.exec(k))) { const band = cfg.bands.find(b => b[0] === +x[2]), mm = x[1] === 'h' ? mar : -mar; return mm >= band[0] && (band[1] == null || mm <= band[1]); }
  return null;
}

module.exports = { get, pool, collect, scoreOf, amToDec, num, loadGames, summaryData, extractOdds, extractBox, profile, missingShare, goalieFactor, availFromBox, startingGoalie, countInputs, cornersOf, cardsOf, playerStats, snapshots, settle, WINDOW };
