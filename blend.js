// Does mixing the model with the bookmaker's prices do better than either alone?
// Mix: p ∝ model^w × bookmaker^(1−w), where "bookmaker" is the price with its margin taken out.
// w = 1 is the model alone, w = 0 is the bookmaker alone. w is chosen on last season (per sport
// and market) and then tested on this season, which the choice never saw.
// Run: node blend.js          (collects every game with prices, then reports)
//      node blend.js report   (reports again from the saved records)
const fs = require('fs');
const path = require('path');
const model = require('./model');
const lib = require('./lib');
const { LEAGUES, CUPS, TUNE } = require('./competitions');

const FILE = path.join(__dirname, '.cache', 'blend-records.json');
const EDGE = 0.05;
const W = Array.from({ length: 21 }, (_, i) => i / 20);

// One record per game: for each priced market, the model's chances, the prices and which outcome won.
async function collect() {
  const tuneKeys = new Set(Object.values(TUNE).flat());
  const jobs = [];
  for (const c of [...LEAGUES, ...CUPS]) { jobs.push([c, 'cur']); if (tuneKeys.has(c.key)) jobs.push([c, 'prev']); }
  const out = [];
  for (const [comp, which] of jobs) {
    const { key, sport } = comp, cfg = model.SPORTS[sport], keys = cfg.draw ? ['h', 'd', 'a'] : ['h', 'a'];
    let snaps;
    try { snaps = await lib.snapshots(comp, cfg, which, () => {}); } catch (e) { console.log(`${key} ${which}: failed (${e.message})`); continue; }
    let n = 0;
    for (const s of snaps) {
      const o = s.odds; if (!o) continue;
      const half = x => x != null && Number.isInteger(x * 2);
      const lines = {}; if (half(o.total)) lines.total = o.total; if (half(o.spread) && cfg.type === 'normal') lines.spread = o.spread;
      const m = model.run(sport, s.home, s.away, s.avg, { lines, neutral: s.neutral, avail: s.avail || undefined, counts: s.counts });
      const p = Object.fromEntries(m.markets.map(k => [k.key, k.prob]));
      const mk = [];
      const add = (type, ks) => {
        if (!ks.every(k => o[k] > 1 && p[k] > 0)) return;
        const won = ks.map(k => lib.settle(k, m, s, cfg)); if (won.some(x => x === null) || won.filter(Boolean).length !== 1) return;
        mk.push({ t: type, p: ks.map(k => p[k]), o: ks.map(k => o[k]), w: won.indexOf(true) });
      };
      add('result', keys);
      if (lines.total != null) add('total', ['ov', 'un']);
      if (lines.spread != null) add('spread', ['sp_h', 'sp_a']);
      if (mk.length) { out.push({ c: key, sport, cup: !!comp.from, which, d: s.g.date, mk }); n++; }
    }
    console.log(`${key} ${which}: ${n} games with prices (of ${snaps.length})`);
  }
  fs.writeFileSync(FILE, JSON.stringify(out));
  return out;
}

const mix = (p, o, w) => {
  const inv = o.map(x => 1 / x), s = inv.reduce((a, b) => a + b, 0);
  const q = p.map((x, i) => Math.pow(Math.max(x, 1e-6), w) * Math.pow(inv[i] / s, 1 - w)), t = q.reduce((a, b) => a + b, 0);
  return q.map(x => x / t);
};
function score(rows, w) {
  let ll = 0, n = 0, bets = 0, profit = 0;
  for (const r of rows) {
    const q = mix(r.p, r.o, w);
    ll -= Math.log(Math.max(q[r.w], 1e-9)); n++;
    q.forEach((x, i) => { if (x * r.o[i] - 1 >= EDGE) { bets++; profit += i === r.w ? r.o[i] - 1 : -1; } });
  }
  return { ll: n ? ll / n : NaN, n, bets, profit, roi: bets ? profit / bets : NaN, err: bets ? 2 * 1.2 / Math.sqrt(bets) : NaN };
}

function report(recs) {
  const group = r => (r.sport === 'soccer' ? 'soccer' : r.sport);
  const rows = (which, g, t, f = () => true) => recs.filter(r => r.which === which && group(r) === g && f(r)).flatMap(r => r.mk.filter(m => m.t === t));
  // Where last season has too few priced games (the feed kept no 2025 baseball prices), fit on the first
  // half of this season and test on the second half instead.
  const mid = g => { const ds = recs.filter(r => r.which === 'cur' && group(r) === g).map(r => r.d).sort(); return ds[Math.floor(ds.length / 2)]; };
  const pc = x => (isNaN(x) ? '  n/a' : `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}%`);
  const tot = { model: { bets: 0, profit: 0 }, blend: { bets: 0, profit: 0 } };
  console.log('Log loss: lower is better. ROI = betting every price with 5%+ edge, 1 unit each; ± = rough 95% noise band.\n');
  for (const g of ['soccer', 'basketball', 'football', 'hockey', 'baseball']) for (const t of ['result', 'total', 'spread']) {
    let tr = rows('prev', g, t), te = rows('cur', g, t), how = 'last season';
    if (tr.length < 200) { const m = mid(g); tr = rows('cur', g, t, r => r.d < m); te = rows('cur', g, t, r => r.d >= m); how = '1st half   '; }
    if (!te.length) continue;
    // Choose w on last season; with too little last-season data, keep the bookmaker (w = 0).
    let best = { w: 0, ll: Infinity };
    if (tr.length >= 100) for (const w of W) { const s = score(tr, w); if (s.ll < best.ll) best = { w, ll: s.ll }; }
    const sm = score(te, 1), sb = score(te, 0), sx = score(te, best.w);
    tot.model.bets += sm.bets; tot.model.profit += sm.profit; tot.blend.bets += sx.bets; tot.blend.profit += sx.profit;
    console.log(`${(g + ' ' + t).padEnd(18)} ${how} ${String(tr.length).padStart(5)} picks w=${best.w.toFixed(2)} | tested on ${String(te.length).padStart(5)}: log loss model ${sm.ll.toFixed(4)}  bookmaker ${sb.ll.toFixed(4)}  mix ${sx.ll.toFixed(4)}`);
    console.log(`${''.padEnd(18)}   bets: model ${String(sm.bets).padStart(5)} ROI ${pc(sm.roi)} ±${(100 * sm.err).toFixed(0)}%   |   mix ${String(sx.bets).padStart(5)} ROI ${pc(sx.roi)}${sx.bets ? ' ±' + (100 * sx.err).toFixed(0) + '%' : ''}`);
    // How the mixing weight behaves on this season, for reference (not used to choose anything)
    const curve = W.filter((_, i) => i % 4 === 0).map(w => `${w.toFixed(1)}:${score(te, w).ll.toFixed(4)}`).join(' ');
    console.log(`${''.padEnd(18)}   test games' log loss by w (for reference only): ${curve}`);
  }
  const f = b => `${b.bets} bets, ${b.profit >= 0 ? '+' : ''}${b.profit.toFixed(1)} units, ROI ${pc(b.bets ? b.profit / b.bets : NaN)} ±${b.bets ? (100 * 2 * 1.2 / Math.sqrt(b.bets)).toFixed(1) : '-'}%`;
  console.log(`\nEverything this season:  model alone ${f(tot.model)}  |  mix ${f(tot.blend)}`);
}

(async () => {
  const recs = process.argv[2] === 'report' ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : await collect();
  console.log(`\n${recs.length} games with prices (${recs.filter(r => r.which === 'prev').length} last season, ${recs.filter(r => r.which === 'cur').length} this season)\n`);
  report(recs);
})();
