// Tennis: match lists, player ratings, tuning and backtest. Tennis has no teams, tables or
// box scores in the feed, so it does not go through lib.js: everything comes from the list of
// matches with their set scores. The feed carries no bookmaker odds for tennis.
// Run: node tennis.js   (measures the settings on last season, replays this season,
//                        writes tennis-params.json and tennis-results.json)
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');

const CACHE = path.join(__dirname, '.cache');
const TOURS = [{ key: 'atp', name: "Tennis: ATP (men's singles)", slug: 'mens-singles' }, { key: 'wta', name: "Tennis: WTA (women's singles)", slug: 'womens-singles' }];
const ym = (y, m) => `${y}${String(m).padStart(2, '0')}`;

// Every singles match of one month from one feed, slimmed down. Past months are cached.
async function monthMatches(feed, y, m) {
  const file = path.join(CACHE, `tennis-${feed}-${ym(y, m)}.json`), now = new Date();
  const past = y < now.getUTCFullYear() || (y === now.getUTCFullYear() && m < now.getUTCMonth()); // finished more than a month ago
  if (past && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const sb = await lib.get(`/site/v2/sports/tennis/${feed}/scoreboard?dates=${ym(y, m)}&limit=1000`).catch(() => ({ events: [] }));
  const out = [];
  for (const ev of sb.events || []) for (const g of ev.groupings || []) {
    const tour = TOURS.find(t => t.slug === g.grouping?.slug); if (!tour) continue;
    for (const c of g.competitions || []) {
      const [a, b] = c.competitors || [];
      if (!a?.athlete?.displayName || !b?.athlete?.displayName || !a.id || !b.id || /^tbd$/i.test(a.athlete.displayName) || /^tbd$/i.test(b.athlete.displayName)) continue;
      const st = c.status?.type?.name || '', sets = [];
      for (let i = 0; i < Math.max(a.linescores?.length || 0, b.linescores?.length || 0); i++) sets.push([a.linescores?.[i]?.value ?? 0, b.linescores?.[i]?.value ?? 0]);
      out.push({ id: c.id, tour: tour.key, d: c.date, t: ev.name, major: ev.major ? 1 : 0, rd: c.round?.displayName || '', bo: c.format?.regulation?.periods === 5 ? 5 : 3,
        a: a.id, an: a.athlete.displayName, b: b.id, bn: b.athlete.displayName,
        st: /FINAL/.test(st) ? 'F' : /RETIRED/.test(st) ? 'R' : /WALKOVER/.test(st) ? 'W' : c.status?.type?.state === 'pre' ? 'P' : 'X', w: a.winner ? 'a' : b.winner ? 'b' : null, sets });
    }
  }
  if (past) fs.writeFileSync(file, JSON.stringify(out));
  return out;
}
// All singles matches of both tours from startYear to next month, oldest first, without duplicates
// (combined events appear in both feeds).
async function loadMatches(startYear) {
  const now = new Date(), jobs = [];
  for (let y = startYear; y <= now.getUTCFullYear() + 1; y++) for (let m = 1; m <= 12; m++) {
    if (y > now.getUTCFullYear() + (now.getUTCMonth() === 11 ? 1 : 0) || (y === now.getUTCFullYear() + 1 && m > 1) || (y === now.getUTCFullYear() && m > now.getUTCMonth() + 2)) continue;
    for (const feed of ['atp', 'wta']) jobs.push([feed, y, m]);
  }
  const lists = await lib.pool(jobs, 6, j => monthMatches(...j));
  const seen = new Map();
  // Best of five only in the men's main draw at the four majors (the feed's own format field is unreliable).
  for (const m of lists.flat()) { m.bo = m.major && m.tour === 'atp' && !/qualif/i.test(m.rd) ? 5 : 3; const old = seen.get(m.id); if (!old || (old.st === 'P' && m.st !== 'P')) seen.set(m.id, m); }
  return [...seen.values()].sort((x, y) => new Date(x.d) - new Date(y.d));
}

// Walk the matches in date order, updating ratings. each(m, A, B) is called before the match
// is applied, with both players' states {elo, n, log}.
function walk(matches, cfg, each = () => {}) {
  const P = new Map();
  const get = (id, name) => { if (!P.has(id)) P.set(id, { id, name, elo: 1500, n: 0, log: [] }); const p = P.get(id); p.name = name; return p; };
  for (const m of matches) {
    const A = get(m.tour + m.a, m.an), B = get(m.tour + m.b, m.bn);
    if (m.st === 'P') { each(m, A, B); continue; }
    if (!m.w || m.st === 'W' || m.st === 'X' || !m.sets.length) continue; // walkovers tell us nothing
    each(m, A, B);
    const [W, L] = m.w === 'a' ? [A, B] : [B, A];
    [W.elo, L.elo] = model.eloUpdate(cfg, W.elo, W.n, L.elo, L.n);
    const sa = m.sets.filter(s => s[0] > s[1]).length, sb = m.sets.filter(s => s[1] > s[0]).length, score = m.sets.map(s => `${s[0]}-${s[1]}`).join(' ');
    A.n++; B.n++;
    A.log.push({ d: m.d, o: m.b, on: m.bn, gf: sa, ga: sb, won: m.w === 'a' ? 1 : 0, sc: score, t: m.t });
    B.log.push({ d: m.d, o: m.a, on: m.an, gf: sb, ga: sa, won: m.w === 'b' ? 1 : 0, sc: m.sets.map(s => `${s[1]}-${s[0]}`).join(' '), t: m.t });
  }
  return P;
}

// Did a market outcome win? null when it cannot be settled (retirements settle the winner only).
function settle(k, mk, m) {
  const full = m.st === 'F', sa = m.sets.filter(s => s[0] > s[1]).length, sb = m.sets.filter(s => s[1] > s[0]).length;
  const ga = m.sets.reduce((t, s) => t + s[0], 0), gb = m.sets.reduce((t, s) => t + s[1], 0), s1 = m.sets[0];
  const line = lk => Object.values(mk.groups).find(x => x.lineKey === lk)?.line;
  const ou = (v, ln, over) => (v === ln ? null : over ? v > ln : v < ln);
  let x;
  if (k === 'h' || k === 'a') return (k === 'h') === (m.w === 'a');
  if (!s1) return null;
  if (k === 's1_h' || k === 's1_a') return s1[0] === s1[1] ? null : (k === 's1_h') === (s1[0] > s1[1]);
  const s1done = Math.max(...s1) >= 6;
  if (k === 's1g_ov' || k === 's1g_un') return s1done ? ou(s1[0] + s1[1], line('s1games'), k === 's1g_ov') : null;
  if ((x = /^s1s_(\d+)_(\d+)$/.exec(k))) return s1done ? +x[1] === s1[0] && +x[2] === s1[1] : null;
  if (k === 's1s_other') return s1done ? !mk.markets.some(q => q.key === `s1s_${s1[0]}_${s1[1]}`) : null;
  if (!full) return null;
  if ((x = /^ss_(\d)_(\d)$/.exec(k))) return +x[1] === sa && +x[2] === sb;
  if (k === 'sets_ov' || k === 'sets_un') return ou(sa + sb, m.bo === 5 ? 3.5 : 2.5, k === 'sets_ov');
  if (k === 'gm_ov' || k === 'gm_un') return ou(ga + gb, line('games'), k === 'gm_ov');
  if (k === 'gh_h' || k === 'gh_a') { const v = ga - gb + line('ghcp'); return v === 0 ? null : (k === 'gh_h') === (v > 0); }
  if (k === 'tb_y' || k === 'tb_n') return (k === 'tb_y') === m.sets.some(s => s[0] + s[1] === 13);
  return null;
}

// Replay one calendar year (ratings warmed up on everything before it) and score the model.
function replay(matches, cfg, year, light) {
  const LN = p => -Math.log(Math.max(p, 1e-9));
  const R = Object.fromEntries(TOURS.map(t => [t.key, { key: t.key, name: t.name, sport: 'tennis', n: 0, hit: 0, ll: 0, ssll: 0, games: 0, expGames: 0, ng: 0, families: {} }]));
  walk(matches, cfg, (m, A, B) => {
    if (m.st === 'P' || new Date(m.d).getUTCFullYear() !== year || A.n < cfg.minGames || B.n < cfg.minGames) return;
    const mk = model.run('tennis', { name: 'A', elo: A.elo }, { name: 'B', elo: B.elo }, null, { cfg, bestOf: m.bo, tour: m.tour }), r = R[m.tour];
    r.n++; r.hit += (mk.pHome >= 0.5) === (m.w === 'a') ? 1 : 0; r.ll += LN(m.w === 'a' ? mk.pHome : mk.pAway);
    if (m.st === 'F') {
      r.games += m.sets.reduce((t, s) => t + s[0] + s[1], 0); r.expGames += mk.expGames; r.ng++;
      const key = `ss_${m.sets.filter(s => s[0] > s[1]).length}_${m.sets.filter(s => s[1] > s[0]).length}`; r.ssll += LN(mk.markets.find(k => k.key === key)?.prob ?? 0);
    }
    if (light) return;
    const by = {};
    for (const k of mk.markets) (by[k.group] ||= []).push(k);
    for (const [grp, rows] of Object.entries(by)) {
      const pick = rows.reduce((b, x) => (x.prob > b.prob ? x : b)), won = settle(pick.key, mk, m);
      if (won === null) continue;
      const f = (r.families[grp] ||= { n: 0, p: 0, hit: 0 }); f.n++; f.p += pick.prob; f.hit += won ? 1 : 0;
    }
  });
  return R;
}

// Current ratings, recent results and upcoming matches, for the data build.
async function current() {
  const cfg = model.SPORTS.tennis, matches = await loadMatches(new Date().getUTCFullYear() - 2);
  const P = walk(matches, cfg), yearAgo = Date.now() - 365 * 86400000, soon = Date.now() + 21 * 86400000;
  const h2h = (a, b) => { let x = 0, y = 0; for (const g of P.get(a)?.log || []) if (g.o === b.slice(3)) g.won ? x++ : y++; return [x, y]; };
  return TOURS.map(t => {
    const fixtures = matches.filter(m => m.tour === t.key && m.st === 'P' && new Date(m.d) > Date.now() - 3 * 3600000 && new Date(m.d) < soon)
      .map(m => ({ id: m.id, d: m.d, h: m.a, a: m.b, hn: m.an, an: m.bn, bo: m.bo, t: m.t, rd: m.rd, h2h: h2h(t.key + m.a, t.key + m.b) }));
    const want = new Set(fixtures.flatMap(f => [f.h, f.a]));
    const players = [...P.entries()].filter(([k]) => k.startsWith(t.key)).map(([, p]) => p).filter(p => {
      const recent = p.log.filter(g => new Date(g.d) > yearAgo);
      return want.has(p.id.slice(3)) || (recent.length >= 10 && p.n >= cfg.minGames);
    }).map(p => {
      const recent = p.log.filter(g => new Date(g.d) > yearAgo);
      return { id: p.id.slice(3), name: p.name, elo: Math.round(p.elo), n: p.n, gp: recent.length, w: recent.filter(g => g.won).length, l: recent.filter(g => !g.won).length,
        pf: recent.reduce((s, g) => s + g.gf, 0), pa: recent.reduce((s, g) => s + g.ga, 0), played: p.log.slice(-10).map(g => ({ d: g.d, ha: 'n', o: g.o, on: g.on, gf: g.gf, ga: g.ga, sc: g.sc, t: g.t })) };
    }).sort((a, b) => b.elo - a.elo);
    players.forEach((p, i) => { p.pos = i + 1; });
    return { key: t.key, sport: 'tennis', name: t.name, type: 'elo', unit: 'sets', recentN: cfg.recentN, generated: new Date().toISOString(), fixtures, teams: players };
  });
}

module.exports = { TOURS, loadMatches, monthMatches, walk, settle, current };

if (require.main === module) (async () => {
  const year = new Date().getUTCFullYear(), base = model.SPORTS.tennis;
  const matches = await loadMatches(year - 2);
  console.log(`${matches.length} singles matches since ${year - 2} (${matches.filter(m => m.st === 'P').length} upcoming)`);
  // 1. Rating speed and trust, on last season
  let best = null;
  for (const kBase of [60, 80, 100, 125, 150, 200, 250]) for (const scale of [0.7, 0.8, 0.9, 1, 1.1]) {
    const R = replay(matches, { ...base, kBase, scale, form: 0 }, year - 1, true), n = R.atp.n + R.wta.n, ll = (R.atp.ll + R.wta.ll) / n;
    if (!best || ll < best.ll) best = { ll, kBase, scale, n };
  }
  console.log(`ratings: kBase ${best.kBase}, scale ${best.scale}  (log loss ${best.ll.toFixed(4)} over ${best.n} matches last season; a coin flip scores 0.6931)`);
  // 2. Day-to-day swing (from how often matches end in straight sets) and serve level per tour
  //    (so the model's total games match what was played)
  let b2 = null;
  for (const form of [0, 0.02, 0.035, 0.05, 0.065, 0.08]) {
    const pick = {};
    for (let s = 0.52; s <= 0.701; s += 0.02) {
      const R = replay(matches, { ...base, ...best, form, serve: { atp: s, wta: s } }, year - 1, true);
      for (const t of TOURS) { const r = R[t.key], err = Math.abs(r.expGames - r.games) / r.ng; if (!pick[t.key] || err < pick[t.key].err) pick[t.key] = { s: +s.toFixed(2), err, ssll: r.ssll / r.ng, avg: r.games / r.ng }; }
    }
    const ssll = (pick.atp.ssll + pick.wta.ssll) / 2;
    console.log(`form ${form}: serve atp ${pick.atp.s} wta ${pick.wta.s}, set-score log loss ${ssll.toFixed(4)}, games error ${pick.atp.err.toFixed(2)} / ${pick.wta.err.toFixed(2)}`);
    if (!b2 || ssll < b2.ssll) b2 = { ssll, form, serve: { atp: pick.atp.s, wta: pick.wta.s } };
  }
  const serve = b2.serve; best.form = b2.form;
  const params = { kBase: best.kBase, scale: best.scale, form: best.form, serve };
  fs.writeFileSync(path.join(__dirname, 'tennis-params.json'), JSON.stringify(params, null, 2));
  // 3. This season, untouched by the tuning
  const R = replay(matches, { ...base, ...params }, year), pc = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : 'n/a');
  for (const r of Object.values(R)) {
    console.log(`\n=== ${r.name}: ${r.n} matches this season ===`);
    console.log(`Picked the winner ${pc(r.hit, r.n)}; log loss ${(r.ll / r.n).toFixed(4)}; games per match: model ${(r.expGames / r.ng).toFixed(1)}, actual ${(r.games / r.ng).toFixed(1)}`);
    for (const [f, v] of Object.entries(r.families)) console.log(`  ${f.padEnd(26)} said ${pc(v.p, v.n).padStart(6)} -> right ${pc(v.hit, v.n).padStart(6)}  (${v.n})`);
  }
  fs.writeFileSync(path.join(__dirname, 'tennis-results.json'), JSON.stringify(Object.values(R), null, 2));
  console.log('\nwrote tennis-params.json and tennis-results.json');
})();
