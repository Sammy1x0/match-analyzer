// Measures how strong each soccer league is relative to the others, from games between
// teams of different leagues (European competitions and domestic cups). Cup ties use this
// to compare, say, a Premier League side with a League One side.
// Writes strength.json: "backtest" is fitted on last season only (so this season's cup
// backtest stays a fair test); "live" also uses this season's games and is what the site uses.
// Run: node strength.js
const fs = require('fs');
const path = require('path');
const lib = require('./lib');
const model = require('./model');
const { CUPS } = require('./competitions');

const cfg = model.SPORTS.soccer;
const FEEDERS = [...new Set(CUPS.flatMap(c => c.from))];
const PARENT = { 'eng.2': 'eng.1', 'eng.3': 'eng.2', 'eng.4': 'eng.3', 'esp.2': 'esp.1', 'ita.2': 'ita.1', 'ger.2': 'ger.1', 'fra.2': 'fra.1' };
const TIER_GAP = 0.35, RIDGE = 8; // starting guess for one division's gap, and how firmly to hold it without data

// Cross-league games of one season, each with both sides' expected goals before league strength.
async function observations(which) {
  const rec = new Map(), lgAvg = {};
  for (const lk of FEEDERS) {
    let games = []; try { games = await lib.loadGames(lk, 'soccer', which); } catch (e) { console.log('skip', lk, which, e.message); continue; }
    let goals = 0;
    for (const g of games) {
      for (const [id, gf, ga] of [[g.home, g.hs, g.as], [g.away, g.as, g.hs]]) { const r = rec.get(id) || { lk, gp: 0, pf: 0, pa: 0 }; r.gp++; r.pf += gf; r.pa += ga; r.lk = lk; rec.set(id, r); }
      goals += g.hs + g.as;
    }
    if (games.length) lgAvg[lk] = goals / (2 * games.length);
  }
  const obs = [];
  for (const c of CUPS) {
    let games = []; try { games = await lib.loadCupGames(c.key, which); } catch (e) { console.log('skip', c.key, which, e.message); continue; }
    for (const g of games) {
      const H = rec.get(g.home), A = rec.get(g.away);
      if (!H || !A || H.lk === A.lk || H.gp < 10 || A.gp < 10) continue;
      const r = (t, k) => (t[k] + cfg.prior * lgAvg[t.lk]) / (t.gp + cfg.prior) / lgAvg[t.lk];
      const base = (lgAvg[H.lk] + lgAvg[A.lk]) / 2;
      obs.push({ LH: H.lk, LA: A.lk, hs: g.hs, as: g.as, lh: base * r(H, 'pf') * r(A, 'pa') * (g.neutral ? 1 : cfg.homeF), la: base * r(A, 'pf') * r(H, 'pa') * (g.neutral ? 1 : cfg.awayF) });
    }
  }
  return obs;
}

function fit(obs) {
  const th = Object.fromEntries(FEEDERS.map(l => [l, 0])), n = Object.fromEntries(FEEDERS.map(l => [l, 0]));
  for (const o of obs) { n[o.LH]++; n[o.LA]++; }
  for (let it = 0; it < 400; it++) for (const L of FEEDERS) {
    let g = 0, h = 0;
    for (const o of obs) {
      if (o.LH !== L && o.LA !== L) continue;
      const d = th[o.LH] - th[o.LA], lh = o.lh * Math.exp(d), la = o.la * Math.exp(-d);
      g += (o.LH === L ? 1 : -1) * ((o.hs - lh) - (o.as - la)); h += lh + la;
    }
    const prior = PARENT[L] ? th[PARENT[L]] - TIER_GAP : 0;
    th[L] += 0.5 * (g - RIDGE * (th[L] - prior)) / (h + RIDGE);
  }
  return { k: Object.fromEntries(FEEDERS.map(l => [l, +Math.exp(th[l]).toFixed(3)])), n };
}

(async () => {
  const prev = await observations('prev'), cur = await observations('cur');
  const a = fit(prev), b = fit([...prev, ...cur]);
  console.log(`${prev.length} cross-league games last season, ${cur.length} this season`);
  console.log('league      last season only   both seasons   (games: last / both)');
  for (const l of FEEDERS) console.log(`${l.padEnd(10)}  ${String(a.k[l]).padStart(8)}  ${String(b.k[l]).padStart(16)}     ${a.n[l]} / ${b.n[l]}`);
  fs.writeFileSync(path.join(__dirname, 'strength.json'), JSON.stringify({ backtest: a.k, live: b.k, games: b.n }, null, 2));
  console.log('wrote strength.json');
})();
