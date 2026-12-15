// Tune model settings on LAST season's games, then score old vs new settings on THIS
// season, which the tuning never saw. Run: node tune.js   (writes tuned.json)
const fs = require('fs');
const path = require('path');
const model = require('./model');

const ESPN = 'https://site.api.espn.com/apis';
const LEAGUES = { soccer: ['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1'], basketball: ['nba'], football: ['nfl'], hockey: ['nhl'] };
const CACHE = path.join(__dirname, '.cache');
fs.mkdirSync(CACHE, { recursive: true });

async function get(url, tries = 3) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(ESPN + url, { signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
    catch (e) { if (i >= tries - 1) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); }
  }
}
async function pool(items, n, fn) { let next = 0; await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) await fn(items[next++]); })); }
const collect = (node, out = []) => { if (node?.standings?.entries) out.push(...node.standings.entries); (node?.children || []).forEach(c => collect(c, out)); return out; };
const scoreOf = c => { const s = c.score; const v = s && typeof s === 'object' ? s.value : Number(s); return Number.isFinite(v) ? v : null; };

// which: 'prev' or 'cur'
async function loadGames(key, sport, which) {
  const file = path.join(CACHE, `games-${key}-${which}.json`);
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
      games.set(ev.id, { date: ev.date, home: h.team.id, away: a.team.id, hs, as });
    }
  });
  const out = [...games.values()].sort((x, y) => new Date(x.date) - new Date(y.date));
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// Snapshot each game's inputs (what was known beforehand). Independent of the settings being tuned.
function snapshots(games, cfg) {
  const hist = new Map(); let goals = 0, tg = 0; const out = [];
  const mk = h => { const r = h.slice(-cfg.recentN); const sum = (a, k) => a.reduce((s, x) => s + x[k], 0); return { name: '', gp: h.length, pf: sum(h, 'gf'), pa: sum(h, 'ga'), recent: { n: r.length, gf: sum(r, 'gf'), ga: sum(r, 'ga') } }; };
  for (const g of games) {
    const hh = hist.get(g.home) || [], ah = hist.get(g.away) || [];
    if (hh.length >= cfg.minGames && ah.length >= cfg.minGames) out.push({ g, home: mk(hh), away: mk(ah), avg: goals / tg });
    hist.set(g.home, [...hh, { gf: g.hs, ga: g.as }]); hist.set(g.away, [...ah, { gf: g.as, ga: g.hs }]);
    goals += g.hs + g.as; tg += 2;
  }
  return out;
}

function score(snaps, sport, cfg) {
  const threeWay = cfg.type === 'poisson' && cfg.draw;
  let n = 0, ll = 0, llOU = 0, hit = 0, sqTot = 0, sqMar = 0; const cal = {};
  for (const t of snaps) {
    const { g } = t, actual = g.hs > g.as ? 'h' : g.hs < g.as ? 'a' : 'd';
    if (!threeWay && actual === 'd') continue;
    const m = model.run(sport, t.home, t.away, t.avg, { cfg });
    const p = Object.fromEntries(m.markets.map(k => [k.key, k.prob]));
    const keys = threeWay ? ['h', 'd', 'a'] : ['h', 'a'];
    const pick = keys.reduce((b, k) => (p[k] > p[b] ? k : b));
    n++; ll += -Math.log(Math.max(p[actual], 1e-9)); hit += pick === actual;
    const tot = g.hs + g.as;
    if (cfg.type === 'poisson') llOU += -Math.log(Math.max(tot > m.totalLine ? p.ov : p.un, 1e-9));
    sqTot += (m.expTotal - tot) ** 2; sqMar += ((m.expHome - m.expAway) - (g.hs - g.as)) ** 2;
    const b = Math.min(8, Math.floor(p[pick] * 10)); const c = (cal[b] ||= { n: 0, p: 0, hit: 0 }); c.n++; c.p += p[pick]; c.hit += pick === actual;
  }
  // Calibration gap: average distance between stated confidence and actual hit rate, weighted by games.
  const gap = Object.values(cal).reduce((s, c) => s + Math.abs(c.p - c.hit), 0) / n;
  return { n, ll: ll / n, llOU: llOU / n, acc: hit / n, rmseTotal: Math.sqrt(sqTot / n), rmseMargin: Math.sqrt(sqMar / n), gap, cal };
}

function grid(sport, base) {
  const out = [];
  if (base.type === 'poisson') {
    const homes = [[1, 1], [1.04, 0.97], [1.08, 0.93], [1.12, 0.90], [1.16, 0.87]];
    const rhos = base.draw ? [0, -0.06, -0.12] : [0];
    for (const prior of [4, 6, 8, 12, 16, 24, 32, 48, 64, 96]) for (const recentWeight of [0, 0.15, 0.3]) for (const [homeF, awayF] of homes) for (const rho of rhos)
      out.push({ ...base, prior, recentWeight, homeF, awayF, rho });
  } else {
    for (const prior of [2, 3, 4, 6, 8, 10, 15, 25]) for (const recentWeight of [0, 0.15, 0.3, 0.45]) for (const hca of [0, 1, 1.5, 2, 2.5, 3, 4])
      out.push({ ...base, prior, recentWeight, hca });
  }
  return out;
}

(async () => {
  const tuned = {};
  for (const [sport, keys] of Object.entries(LEAGUES)) {
    const base = model.SPORTS[sport];
    const train = [], test = [];
    for (const k of keys) {
      train.push(...snapshots(await loadGames(k, sport, 'prev'), base));
      test.push(...snapshots(await loadGames(k, sport, 'cur'), base));
    }
    let best = null;
    for (const cfg of grid(sport, base)) {
      const s = score(train, sport, cfg);
      // Low-scoring sports: fit the probabilities directly. High-scoring sports: first fit the
      // predicted margin and total (so expected scores and spreads stay realistic).
      const obj = base.type === 'poisson' ? s.ll + 0.5 * s.llOU : s.rmseMargin + 0.5 * s.rmseTotal;
      if (!best || obj < best.obj) best = { obj, cfg, s };
    }
    if (base.type === 'normal') { // then find the spread that gives the most honest win probabilities
      let b2 = null;
      for (let sd = 8; sd <= 18; sd += 0.5) { const c = { ...best.cfg, sdWin: sd }, s = score(train, sport, c); if (!b2 || s.ll < b2.s.ll) b2 = { cfg: c, s }; }
      best = b2;
    }
    const cfg = { ...best.cfg };
    if (cfg.type === 'normal') { cfg.sdTotal = +best.s.rmseTotal.toFixed(1); cfg.sdMargin = +best.s.rmseMargin.toFixed(1); } // spread of real totals around the model's
    const pick = c => (c.type === 'poisson' ? { prior: c.prior, recentWeight: c.recentWeight, homeF: c.homeF, awayF: c.awayF, rho: c.rho } : { prior: c.prior, recentWeight: c.recentWeight, hca: c.hca, sdWin: c.sdWin, sdMargin: c.sdMargin, sdTotal: c.sdTotal });
    tuned[sport] = pick(cfg);
    const f = s => `log loss ${s.ll.toFixed(4)}, right ${(s.acc * 100).toFixed(1)}%, calibration gap ${(s.gap * 100).toFixed(1)} pts`;
    console.log(`\n=== ${sport} ===`);
    console.log('old settings:', JSON.stringify(pick(base)));
    console.log('new settings:', JSON.stringify(tuned[sport]));
    console.log(`last season (${best.s.n} games, used for tuning):  old ${f(score(train, sport, base))}`);
    console.log(`                                              new ${f(best.s)}`);
    const o = score(test, sport, base), nw = score(test, sport, cfg);
    console.log(`this season (${nw.n} games, never seen by tuning): old ${f(o)}`);
    console.log(`                                              new ${f(nw)}`);
    for (const b of Object.keys(nw.cal).sort()) { const c = nw.cal[b], oc = o.cal[b]; console.log(`   new: said ~${(100 * c.p / c.n).toFixed(0)}% -> won ${(100 * c.hit / c.n).toFixed(0)}% (${c.n})`); }
  }
  fs.writeFileSync(path.join(__dirname, 'tuned.json'), JSON.stringify(tuned, null, 2));
})();
